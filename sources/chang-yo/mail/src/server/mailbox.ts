import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import {
  configureSchema,
  MAX_FILE_BYTES,
  type MailConfigureInput,
  type MailDraftInput,
  type MailMessageDetail,
  type MailResult,
  type MailSendInput,
  type MailState,
  type MailSyncStatus,
  type MailTrashItem,
} from '../shared/mail';
import { protectWindows } from './credentials';
import {
  accountKey,
  atomicJson,
  MailError,
  openStore,
  readJson,
  type MailStore,
  type StoredFolder,
  type StoredMessage,
} from './store';
import { connectionError, withImap, withSmtp } from './protocol';
import { collectAttachments, downloadMessageBody, makeSnippet, pickTextPart, toIso } from './parse';
import {
  cleanComposeHtml,
  fileInfo,
  releaseFiles,
  resolveFiles,
  sendHash,
  upload,
  type uploadSchema,
} from './compose';
import type { z } from 'zod';

export const SYNC_WINDOW = 300;
const freshSync = (): MailSyncStatus => ({
  phase: 'idle',
  folderPath: null,
  processed: 0,
  total: null,
  error: null,
  startedAt: null,
  finishedAt: null,
});
const now = () => new Date().toISOString();

export function reconcileFolder(
  store: MailStore,
  folder: StoredFolder,
  uidValidity: string,
  incoming: StoredMessage[],
) {
  const old = store.data.messages.filter((m) => m.folderId === folder.id);
  const sameEpoch = folder.uidValidity === uidValidity;
  const updated = incoming.map((message) => {
    const previous = sameEpoch ? old.find((m) => m.uid === message.uid) : undefined;
    return {
      ...message,
      id: previous?.id ?? store.data.nextId++,
      uidValidity,
      bodyText: null,
      bodyHtml: null,
      snippet: previous?.snippet ?? null,
      cached: previous?.cached ?? false,
      deletedAt: previous?.deletedAt ?? null,
      purged: previous?.purged ?? false,
    };
  });
  const retainedTrash = sameEpoch
    ? old.filter((m) => m.deletedAt && !updated.some((n) => n.uid === m.uid))
    : [];
  store.data.messages = [
    ...store.data.messages.filter((m) => m.folderId !== folder.id),
    ...updated,
    ...retainedTrash,
  ];
  const removed = old.filter((m) => !store.data.messages.some((n) => n.id === m.id));
  Object.assign(folder, {
    uidValidity,
    lastSyncedAt: now(),
    unread: updated.filter((m) => !m.seen && !m.deletedAt).length,
  });
  return removed;
}

export async function createMailbox(dataDir: string, signal: AbortSignal) {
  let credentials: MailConfigureInput | null = null;
  let store: MailStore | null = null;
  let sync = freshSync();
  let tail: Promise<unknown> = Promise.resolve();
  let activeSync: Promise<void> | null = null;
  const listeners = new Set<(value: MailState) => void>();
  const credentialPath = join(dataDir, 'credentials.dpapi');
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  try {
    if (process.platform === 'win32') {
      const saved = await readJson(credentialPath);
      if (saved !== null) {
        if (typeof saved !== 'string' || saved.length > 32000) throw new MailError('凭据格式异常');
        credentials = configureSchema.parse(
          JSON.parse(await protectWindows(saved, 'Unprotect', signal)),
        );
        store = await openStore(dataDir, accountKey(credentials));
      }
    }
  } catch {
    credentials = null;
    store = null;
    sync = {
      ...freshSync(),
      phase: 'error',
      error: '无法读取本机加密凭据或缓存，请重新连接邮箱；原数据保留',
    };
  }
  const state = (): MailState => ({
    account:
      credentials && store
        ? { address: credentials.address, lastSyncedAt: store.data.lastSyncedAt }
        : null,
    sync,
    credentialStorage: process.platform === 'win32' ? 'windows-encrypted' : 'memory-only',
  });
  const changed = () => {
    for (const listener of listeners) listener(state());
  };
  const updateSync = (patch: Partial<MailSyncStatus>) => {
    sync = { ...sync, ...patch };
    changed();
  };
  function run<T>(action: () => Promise<T>): Promise<T> {
    const result = tail.then(() => {
      signal.throwIfAborted();
      return action();
    });
    tail = result.catch(() => {});
    return result;
  }
  function connected() {
    if (!credentials || !store) throw new MailError('请先在邮箱 Mini App 中连接账号');
    return { config: credentials, box: store };
  }
  function findMessage(box: MailStore, id: number) {
    const message = box.data.messages.find((m) => m.id === id && !m.purged);
    if (!message) throw new MailError('邮件不在当前本地缓存中，请同步后重新选择');
    return message;
  }
  function updateUnread(box: MailStore) {
    for (const folder of box.data.folders)
      folder.unread = box.data.messages.filter(
        (m) => m.folderId === folder.id && !m.deletedAt && !m.seen,
      ).length;
  }
  async function inFolder<T>(
    config: MailConfigureInput,
    box: MailStore,
    message: StoredMessage,
    action: (client: ImapFlow) => Promise<T>,
  ) {
    const folder = box.data.folders.find((f) => f.id === message.folderId);
    if (!folder) throw new MailError('原邮件文件夹已不存在，请同步邮箱');
    return withImap(config, signal, async (client) => {
      const lock = await client.getMailboxLock(folder.path);
      try {
        if (!client.mailbox || String(client.mailbox.uidValidity) !== message.uidValidity)
          throw new MailError('服务器邮件编号已重置，请先重新同步邮箱');
        return await action(client);
      } finally {
        lock.release();
      }
    });
  }
  async function bodyFor(box: MailStore, message: StoredMessage, client: ImapFlow) {
    const remote = await client.fetchOne(
      message.uid,
      { uid: true, bodyStructure: true },
      { uid: true },
    );
    if (!remote) throw new MailError('邮件已从服务器移除，请重新同步');
    const part = pickTextPart(remote.bodyStructure);
    const body = part
      ? await downloadMessageBody(client, message.uid, part, remote.bodyStructure)
      : { text: '', html: null };
    await box.saveBody(message.id, body);
    message.snippet = makeSnippet(body.text);
    message.cached = true;
    return body;
  }
  async function detail(id: number): Promise<MailMessageDetail> {
    const { config, box } = connected();
    const message = findMessage(box, id);
    const cached = message.cached ? await box.body(id) : null;
    const body =
      cached ?? (await inFolder(config, box, message, (client) => bodyFor(box, message, client)));
    await box.commit();
    return { ...message, bodyText: body.text, bodyHtml: body.html };
  }
  async function syncMailbox() {
    const { config, box } = connected();
    updateSync({ ...freshSync(), phase: 'connecting', startedAt: now() });
    await withImap(config, signal, async (client) => {
      const listed = (await client.list()).filter((f) => !f.flags.has('\\Noselect'));
      if (listed.length > 200) throw new MailError('文件夹超过 200 个，当前版本请先精简文件夹');
      const available = new Set(listed.map((f) => f.path));
      const removedFolders = box.data.folders.filter((f) => !available.has(f.path));
      box.data.folders = box.data.folders.filter((f) => available.has(f.path));
      for (const m of box.data.messages.filter((m) =>
        removedFolders.some((f) => f.id === m.folderId),
      ))
        await box.removeBody(m.id);
      box.data.messages = box.data.messages.filter(
        (m) => !removedFolders.some((f) => f.id === m.folderId),
      );
      for (const entry of listed) {
        signal.throwIfAborted();
        let folder = box.data.folders.find((f) => f.path === entry.path);
        if (!folder) {
          folder = {
            id: box.data.nextId++,
            path: entry.path,
            name: entry.name,
            specialUse:
              entry.specialUse ?? (entry.path.toUpperCase() === 'INBOX' ? '\\Inbox' : null),
            total: null,
            unread: null,
            lastSyncedAt: null,
            uidValidity: '',
          };
          box.data.folders.push(folder);
        }
        const lock = await client.getMailboxLock(entry.path);
        try {
          if (!client.mailbox) continue;
          const total = client.mailbox.exists;
          const epoch = String(client.mailbox.uidValidity);
          updateSync({
            phase: 'syncing',
            folderPath: folder.path,
            total: Math.min(SYNC_WINDOW, total),
            processed: 0,
          });
          const headers = total
            ? await client.fetchAll(`${Math.max(1, total - SYNC_WINDOW + 1)}:*`, {
                uid: true,
                envelope: true,
                flags: true,
                internalDate: true,
                size: true,
                bodyStructure: true,
              })
            : [];
          const incoming: StoredMessage[] = headers.map((h) => {
            const attachments = collectAttachments(h.bodyStructure);
            const addresses = (list: Array<{ name?: string; address?: string }> | undefined) =>
              (list ?? []).map((a) => ({ name: a.name ?? null, address: a.address ?? null }));
            return {
              id: 0,
              folderId: folder!.id,
              uid: h.uid,
              uidValidity: epoch,
              subject: h.envelope?.subject ?? null,
              sender: addresses(h.envelope?.from)[0] ?? null,
              to: addresses(h.envelope?.to),
              cc: addresses(h.envelope?.cc),
              date: toIso(h.internalDate ?? h.envelope?.date),
              seen: h.flags?.has('\\Seen') ?? false,
              flagged: h.flags?.has('\\Flagged') ?? false,
              hasAttachments: attachments.length > 0,
              attachments,
              size: h.size ?? null,
              snippet: null,
              bodyText: null,
              bodyHtml: null,
              deletedAt: null,
            };
          });
          const removed = reconcileFolder(box, folder, epoch, incoming);
          for (const m of removed) await box.removeBody(m.id);
          folder.total = total;
          // Like Dela, preload recent previews, bounded to the inbox to keep large mailboxes responsive.
          if (folder.specialUse === '\\Inbox') {
            const recent = box.data.messages
              .filter((m) => m.folderId === folder!.id && !m.deletedAt && !m.cached)
              .sort((a, b) => b.uid - a.uid)
              .slice(0, 10);
            for (const message of recent) {
              try {
                await bodyFor(box, message, client);
              } catch {
                signal.throwIfAborted();
              }
            }
          }
          await box.commit();
          updateSync({ processed: headers.length });
        } finally {
          lock.release();
        }
      }
    });
    // Cap retained body files; metadata and drafts remain available.
    const cached = box.data.messages
      .filter((m) => m.cached && !m.deletedAt)
      .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
    for (const message of cached.slice(100)) {
      await box.removeBody(message.id);
      message.cached = false;
    }
    box.data.lastSyncedAt = now();
    await box.commit();
    updateSync({ phase: 'idle', error: null, folderPath: null, finishedAt: now() });
  }
  function beginSync() {
    connected();
    if (activeSync) return;
    updateSync({ phase: 'connecting', error: null, startedAt: now(), finishedAt: null });
    activeSync = run(syncMailbox)
      .catch((error: unknown) => {
        updateSync({
          phase: 'error',
          error: error instanceof MailError ? error.message : '同步失败，请重试；已有缓存保留',
          finishedAt: now(),
        });
      })
      .finally(() => {
        activeSync = null;
      });
  }
  async function saveDraft(input: MailDraftInput) {
    const { box, config } = connected();
    if (input.account !== config.address) throw new MailError('账号已变化，请重新打开草稿');
    resolveFiles(box, input);
    const existing = input.id ? box.data.drafts.find((d) => d.id === input.id) : undefined;
    if (input.id && !existing) throw new MailError('草稿已不存在，请重新打开');
    if (!existing && box.data.drafts.length >= 200)
      throw new MailError('本地草稿最多 200 份，请清理后再保存');
    const saved = {
      ...input,
      id: input.id ?? randomUUID(),
      html: cleanComposeHtml(input.html, input.inlineImageIds),
      updatedAt: now(),
    };
    box.data.drafts = [...box.data.drafts.filter((d) => d.id !== saved.id), saved];
    await box.commit();
    changed();
    return {
      id: saved.id,
      subject: saved.subject,
      recipientText: saved.recipientText,
      updatedAt: saved.updatedAt,
    };
  }
  async function send(input: MailSendInput): Promise<MailResult> {
    const { box, config } = connected();
    const hash = sendHash(input);
    const previous = box.data.receipts.find(
      (r) =>
        r.requestId === input.requestId ||
        (input.draftId && r.draftId === input.draftId) ||
        (r.hash === hash && Date.now() - Date.parse(r.at) < 600000),
    );
    if (previous) {
      if (previous.hash !== hash)
        throw new MailError('这次发送的内容已变化，请关闭写信窗口后重新核对');
      if (previous.status === 'sent') return { ok: true, warning: previous.warning };
      throw new MailError(
        '上次发送结果未确认。请先到邮箱服务商检查已发送邮件，勿直接重复发送；10 分钟后可重新打开写信窗口',
      );
    }
    const files = resolveFiles(box, {
      attachmentIds: [...input.attachmentIds],
      inlineImageIds: [...input.inlineImageIds],
    });
    const attachments = await Promise.all(
      files.map(async (f) => ({
        filename: f.name,
        content: await readFile(box.filePath(f.id)),
        contentType: f.mime,
        ...(f.kind === 'inline' ? { cid: `${f.id}@dela` } : {}),
      })),
    );
    const messageId = `<${input.requestId}@${config.address.split('@')[1]}>`;
    const composer = nodemailer.createTransport({ streamTransport: true, buffer: true });
    const built = await composer.sendMail({
      from: config.address,
      to: [...input.to],
      subject: input.subject,
      text: input.text,
      html: cleanComposeHtml(input.html, input.inlineImageIds),
      attachments,
      messageId,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    if (!Buffer.isBuffer(built.message)) throw new MailError('无法生成邮件内容');
    const raw = built.message;
    const receipt = {
      requestId: input.requestId,
      hash,
      at: now(),
      status: 'pending' as 'pending' | 'sent' | 'unknown',
      draftId: input.draftId,
      warning: undefined as string | undefined,
    };
    box.data.receipts.push(receipt);
    await box.commit(); // Durable before SMTP: a crash cannot silently resend.
    try {
      const result = await withSmtp(config, signal, (transport) =>
        transport.sendMail({ envelope: { from: config.address, to: [...input.to] }, raw }),
      );
      if (!result.accepted?.length) throw new MailError('服务器未接受收件人');
      receipt.status = 'sent';
      if (result.rejected?.length)
        receipt.warning = `部分收件人未被服务器接受：${result.rejected.map(String).join('、')}。其他收件人已接受，请勿整封重发。`;
      if (input.draftId) box.data.drafts = box.data.drafts.filter((d) => d.id !== input.draftId);
      await box.commit();
      changed();
    } catch {
      receipt.status = 'unknown';
      await box.commit();
      throw new MailError(
        '发送未获确认，邮件可能已经投递。请先检查服务商的已发送邮件和收件情况，避免重复发送',
      );
    }
    if (config.saveSentCopy) {
      try {
        await withImap(config, signal, async (client) => {
          const sent = (await client.list()).find((f) => f.specialUse === '\\Sent');
          if (!sent) throw new MailError('未找到已发送文件夹');
          const lock = await client.getMailboxLock(sent.path);
          try {
            const existing = await client.search(
              { header: { 'message-id': messageId } },
              { uid: true },
            );
            if (!existing || existing.length === 0) await client.append(sent.path, raw, ['\\Seen']);
          } finally {
            lock.release();
          }
        });
      } catch {
        receipt.warning = [receipt.warning, '邮件已投递，但已发送副本保存失败；请勿重新发送。']
          .filter(Boolean)
          .join(' ');
      }
    }
    await box.commit();
    return { ok: true, warning: receipt.warning };
  }
  const api = {
    state,
    subscribe(listener: (value: MailState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    configure: (input: MailConfigureInput) =>
      run(async (): Promise<MailResult> => {
        const config = configureSchema.parse(input);
        await withImap(config, signal, async (client) => {
          await client.list();
        });
        try {
          await withSmtp(config, signal, (transport) => transport.verify());
        } catch (error) {
          throw connectionError(error);
        }
        const next = await openStore(dataDir, accountKey(config));
        if (process.platform === 'win32')
          await atomicJson(
            credentialPath,
            await protectWindows(JSON.stringify(config), 'Protect', signal),
          );
        credentials = config;
        store = next;
        sync = freshSync();
        changed();
        // Schedule after configuration has completed; start() itself performs no mail requests.
        beginSync();
        return { ok: true };
      }),
    disconnect: () =>
      run(async (): Promise<MailResult> => {
        await rm(credentialPath, { force: true });
        credentials = null;
        store = null;
        sync = freshSync();
        changed();
        return { ok: true };
      }),
    sync: async () => {
      beginSync();
    },
    folders: () => connected().box.data.folders.map((f) => ({ ...f })),
    messages: ({ folderId, limit }: { folderId: number; limit: number }) =>
      connected()
        .box.data.messages.filter((m) => m.folderId === folderId && !m.deletedAt)
        .sort((a, b) => b.uid - a.uid)
        .slice(0, limit)
        .map(({ bodyText: _text, bodyHtml: _html, ...message }) => message),
    message: (id: number) => run(() => detail(id)),
    markSeen: (id: number) =>
      run(async (): Promise<MailResult> => {
        const { config, box } = connected();
        const message = findMessage(box, id);
        await inFolder(config, box, message, async (client) => {
          await client.messageFlagsAdd(message.uid, ['\\Seen'], { uid: true });
        });
        message.seen = true;
        const folder = box.data.folders.find((f) => f.id === message.folderId);
        if (folder)
          folder.unread = box.data.messages.filter(
            (m) => m.folderId === folder.id && !m.deletedAt && !m.seen,
          ).length;
        await box.commit();
        return { ok: true };
      }),
    deleteMessage: (id: number) =>
      run(async (): Promise<MailResult> => {
        const { box } = connected();
        findMessage(box, id).deletedAt = now();
        updateUnread(box);
        await box.commit();
        changed();
        return { ok: true };
      }),
    restoreMessage: (id: number) =>
      run(async (): Promise<MailResult> => {
        const { box } = connected();
        findMessage(box, id).deletedAt = null;
        updateUnread(box);
        await box.commit();
        changed();
        return { ok: true };
      }),
    purgeMessage: (id: number) =>
      run(async (): Promise<MailResult> => {
        const { box } = connected();
        const message = findMessage(box, id);
        if (!message.deletedAt) throw new MailError('只能清理本地回收站中的邮件');
        message.purged = true;
        message.cached = false;
        await box.removeBody(id);
        await box.commit();
        changed();
        return { ok: true };
      }),
    emptyTrash: () =>
      run(async (): Promise<MailResult> => {
        const { box } = connected();
        for (const m of box.data.messages.filter((m) => m.deletedAt)) {
          m.purged = true;
          m.cached = false;
          await box.removeBody(m.id);
        }
        await box.commit();
        changed();
        return { ok: true };
      }),
    trash: (): MailTrashItem[] => {
      const { box } = connected();
      return box.data.messages
        .filter((m) => m.deletedAt && !m.purged)
        .map((m) => ({
          ...m,
          deletedAt: m.deletedAt!,
          folderName: box.data.folders.find((f) => f.id === m.folderId)?.name ?? null,
        }));
    },
    drafts: (account: string) =>
      connected()
        .box.data.drafts.filter((d) => d.account === account)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(({ id, subject, recipientText, updatedAt }) => ({
          id,
          subject,
          recipientText,
          updatedAt,
        })),
    saveDraft: (input: MailDraftInput) => run(() => saveDraft(input)),
    openDraft: (id: string) =>
      run(async () => {
        const { box } = connected();
        const draft = box.data.drafts.find((d) => d.id === id);
        if (!draft) throw new MailError('草稿已不存在');
        return {
          ...draft,
          savedLocally: true,
          to: draft.recipientText.split(/[\s,;，；]+/).filter(Boolean),
          files: await Promise.all(resolveFiles(box, draft).map((f) => fileInfo(box, f))),
        };
      }),
    deleteDraft: (id: string) =>
      run(async () => {
        const { box } = connected();
        const draft = box.data.drafts.find((d) => d.id === id);
        box.data.drafts = box.data.drafts.filter((d) => d.id !== id);
        await box.commit();
        if (draft) await releaseFiles(box, [...draft.attachmentIds, ...draft.inlineImageIds]);
        changed();
      }),
    upload: (input: z.infer<typeof uploadSchema>) => run(() => upload(connected().box, input)),
    releaseComposeFiles: (ids: string[]) => run(() => releaseFiles(connected().box, ids)),
    downloadAttachment: ({ messageId, part }: { messageId: number; part: string }) =>
      run(async () => {
        const { box, config } = connected();
        const message = findMessage(box, messageId);
        const attachment = message.attachments.find((a) => a.part === part);
        if (!attachment) throw new MailError('邮件附件不存在');
        const bytes = await inFolder(config, box, message, async (client) => {
          const downloaded = await client.download(message.uid, part, {
            uid: true,
            maxBytes: MAX_FILE_BYTES + 1,
          });
          if (!downloaded.content) throw new MailError('邮件附件已不存在');
          const chunks: Buffer[] = [];
          let total = 0;
          for await (const chunk of downloaded.content) {
            const buffer = Buffer.from(chunk);
            total += buffer.length;
            if (total > MAX_FILE_BYTES) throw new MailError('附件超过 10 MB，请到邮箱服务商下载');
            chunks.push(buffer);
          }
          return Buffer.concat(chunks);
        });
        return { name: attachment.filename, bytes };
      }),
    send: (input: MailSendInput) => run(() => send(input)),
    async dispose() {
      await tail;
      listeners.clear();
      credentials = null;
    },
  };
  return api;
}
export type Mailbox = Awaited<ReturnType<typeof createMailbox>>;

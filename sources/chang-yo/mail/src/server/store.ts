import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { MailConfigureInput, MailDraftInput } from '../shared/mail';

export class MailError extends Error {}
export function accountKey(config: MailConfigureInput) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        config.address.toLowerCase(),
        config.username,
        config.server.imapHost.toLowerCase(),
        config.server.imapPort,
      ]),
    )
    .digest('hex');
}
export async function atomicJson(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(value));
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, path);
}
export async function readJson(path: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new MailError('本机邮箱缓存读取失败，请保留数据目录并反馈错误');
  }
}
const address = z.object({ name: z.string().nullable(), address: z.string().nullable() });
const folderSchema = z.object({
  id: z.number(),
  path: z.string(),
  name: z.string(),
  specialUse: z.string().nullable(),
  total: z.number().nullable(),
  unread: z.number().nullable(),
  lastSyncedAt: z.string().nullable(),
  uidValidity: z.string(),
});
const messageSchema = z.object({
  id: z.number(),
  folderId: z.number(),
  uid: z.number(),
  subject: z.string().nullable(),
  sender: address.nullable(),
  date: z.string().nullable(),
  seen: z.boolean(),
  flagged: z.boolean(),
  hasAttachments: z.boolean(),
  snippet: z.string().nullable(),
  size: z.number().nullable(),
  to: z.array(address),
  cc: z.array(address),
  bodyText: z.null(),
  bodyHtml: z.null(),
  attachments: z.array(
    z.object({ filename: z.string(), size: z.number().nullable(), part: z.string().nullable() }),
  ),
  uidValidity: z.string(),
  deletedAt: z.string().nullable(),
  purged: z.boolean().optional(),
  cached: z.boolean().optional(),
});
const draftStored = z.object({
  id: z.uuid(),
  account: z.string(),
  recipientText: z.string(),
  subject: z.string(),
  text: z.string(),
  html: z.string(),
  attachmentIds: z.array(z.uuid()),
  inlineImageIds: z.array(z.uuid()),
  updatedAt: z.string(),
});
const fileSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  size: z.number(),
  kind: z.enum(['attachment', 'inline']),
  mime: z.string(),
  createdAt: z.string(),
});
const receiptSchema = z.object({
  requestId: z.uuid(),
  hash: z.string(),
  at: z.string(),
  status: z.enum(['pending', 'sent', 'unknown']),
  draftId: z.uuid().optional(),
  warning: z.string().optional(),
});
const dataSchema = z.object({
  version: z.literal(1),
  nextId: z.number().int().positive(),
  lastSyncedAt: z.string().nullable(),
  folders: z.array(folderSchema),
  messages: z.array(messageSchema),
  drafts: z.array(draftStored),
  files: z.array(fileSchema),
  receipts: z.array(receiptSchema),
});
export type StoredFolder = z.infer<typeof folderSchema>;
export type StoredMessage = z.infer<typeof messageSchema>;
export type StoredDraft = MailDraftInput & { id: string; updatedAt: string };
export type StoredFile = z.infer<typeof fileSchema>;
export type MailData = z.infer<typeof dataSchema>;

export async function openStore(dataDir: string, key: string) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new MailError('邮箱缓存标识无效');
  const directory = join(dataDir, 'accounts', key);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'mail.json');
  const loaded = await readJson(path);
  const parsed = dataSchema.safeParse(
    loaded ?? {
      version: 1,
      nextId: 1,
      lastSyncedAt: null,
      folders: [],
      messages: [],
      drafts: [],
      files: [],
      receipts: [],
    },
  );
  if (!parsed.success) throw new MailError('本机邮箱缓存格式异常，请保留数据目录并反馈错误');
  const data = parsed.data;
  const filePath = (id: string) => join(directory, `${z.uuid().parse(id)}.bin`);
  const bodyPath = (id: number) =>
    join(directory, `body-${z.number().int().positive().parse(id)}.json`);
  return {
    data,
    commit: () => atomicJson(path, data),
    body: async (id: number) => {
      const body = await readJson(bodyPath(id));
      return body === null
        ? null
        : z.object({ text: z.string(), html: z.string().nullable() }).parse(body);
    },
    saveBody: (id: number, body: { text: string; html: string | null }) =>
      atomicJson(bodyPath(id), body),
    removeBody: (id: number) => rm(bodyPath(id), { force: true }),
    filePath,
  };
}
export type MailStore = Awaited<ReturnType<typeof openStore>>;

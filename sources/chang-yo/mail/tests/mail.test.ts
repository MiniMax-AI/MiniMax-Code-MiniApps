import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { mailFixture } from './fixture';
import { createMailbox, type Mailbox } from '../src/server/mailbox';
import { configureSchema } from '../src/shared/mail';
import { imapOptions, smtpOptions } from '../src/server/protocol';
import { cleanComposeHtml } from '../src/server/compose';

async function synced(mailbox: Mailbox) {
  const deadline = Date.now() + 12000;
  while (['connecting', 'syncing'].includes(mailbox.state().sync.phase)) {
    assert.ok(Date.now() < deadline, 'local fixture sync timed out');
    await setTimeout(25);
  }
  assert.equal(mailbox.state().sync.phase, 'idle', mailbox.state().sync.error ?? 'sync error');
}
test(
  'real local TLS IMAP/SMTP: configuration, cache, MIME, draft, send, replay protection and account isolation',
  { timeout: 60000 },
  async () => {
    const fixture = await mailFixture();
    const directory = await mkdtemp(join(tmpdir(), 'mail-test-'));
    const controller = new AbortController();
    const mailbox = await createMailbox(directory, controller.signal);
    try {
      assert.equal(mailbox.state().account, null);
      assert.equal(fixture.sent.length, 0);
      await mailbox.configure(fixture.config);
      await synced(mailbox);
      assert.equal(fixture.sent.length, 0, 'configuration only verifies SMTP');
      const inbox = mailbox.folders().find((f) => f.specialUse === '\\Inbox')!;
      assert.ok(inbox);
      const messages = mailbox.messages({ folderId: inbox.id, limit: 200 });
      assert.equal(messages.length, 1);
      const id = messages[0]!.id;
      const message = await mailbox.message(id);
      assert.match(message.bodyText!, /邮件正文/);
      assert.equal(message.seen, false);
      assert.equal(message.attachments[0]?.filename, 'hello.txt');
      const downloaded = await mailbox.downloadAttachment({ messageId: id, part: '2' });
      assert.deepEqual(downloaded.bytes, fixture.attachment);
      await mailbox.markSeen(id);
      assert.equal((await mailbox.message(id)).seen, true);
      await mailbox.deleteMessage(id);
      assert.equal(mailbox.trash().length, 1);
      assert.equal(mailbox.messages({ folderId: inbox.id, limit: 200 }).length, 0);
      await mailbox.sync();
      await synced(mailbox);
      assert.equal(mailbox.trash().length, 1);
      await mailbox.restoreMessage(id);
      assert.equal(mailbox.trash().length, 0);
      assert.ok(
        !fixture.commands.some((c) => ['EXPUNGE', 'DELETE', 'UID EXPUNGE'].includes(c)),
        'local delete never mutates remote mail',
      );
      const file = await mailbox.upload({
        name: 'notes.txt',
        kind: 'attachment',
        data: 'data:text/plain;base64,aGVsbG8=',
      });
      const draft = await mailbox.saveDraft({
        account: fixture.config.address,
        recipientText: 'friend@example.test',
        subject: '测试草稿',
        text: 'Hello',
        html: '<p>Hello<script>bad()</script></p>',
        attachmentIds: [file.id],
        inlineImageIds: [],
      });
      await mailbox.releaseComposeFiles([file.id]);
      assert.equal(
        (await mailbox.openDraft(draft.id)).files.length,
        1,
        'draft pins uploaded attachments',
      );
      assert.ok(!(await mailbox.openDraft(draft.id)).html?.includes('<script'));
      const send = {
        requestId: randomUUID(),
        draftId: draft.id,
        to: ['friend@example.test'],
        subject: '测试草稿',
        text: 'Hello',
        html: '<p>Hello</p>',
        attachmentIds: [file.id],
        inlineImageIds: [],
      };
      assert.equal((await mailbox.send(send)).ok, true);
      assert.equal(fixture.sent.length, 1);
      assert.equal(fixture.appended.length, 1, 'save a sent copy after SMTP success');
      assert.match(fixture.sent[0]!, /notes\.txt/);
      assert.equal(mailbox.drafts(fixture.config.address).length, 0);
      assert.equal((await mailbox.send(send)).ok, true);
      assert.equal(fixture.sent.length, 1, 'same request never sends twice');
      if (process.platform === 'win32') {
        const restarted = await createMailbox(directory, controller.signal);
        try {
          assert.equal(restarted.state().account?.address, fixture.config.address);
          assert.equal((await restarted.send(send)).ok, true);
          assert.equal(fixture.sent.length, 1, 'durable receipt prevents resend after restart');
        } finally {
          await restarted.dispose();
        }
      }
      fixture.loseNextAcknowledgement();
      const uncertain = {
        ...send,
        draftId: undefined,
        requestId: randomUUID(),
        subject: 'uncertain-send',
      };
      await assert.rejects(mailbox.send(uncertain), /未获确认/);
      assert.equal(fixture.sent.length, 2);
      await assert.rejects(mailbox.send(uncertain), /未确认/);
      assert.equal(fixture.sent.length, 2);
      fixture.rejectSomeRecipients();
      const partial = {
        ...send,
        draftId: undefined,
        requestId: randomUUID(),
        subject: 'partial-delivery',
        to: ['friend@example.test', 'reject@example.test'],
      };
      const partialResult = await mailbox.send(partial);
      assert.ok(partialResult.ok && partialResult.warning?.includes('reject@example.test'));
      assert.equal(fixture.sent.length, 3);
      await mailbox.send(partial);
      assert.equal(
        fixture.sent.length,
        3,
        'partial success must not resend to accepted recipients',
      );
      fixture.resetUid();
      await mailbox.sync();
      await synced(mailbox);
      assert.notEqual(
        mailbox.messages({ folderId: inbox.id, limit: 200 })[0]?.id,
        id,
        'UIDVALIDITY reset must not alias old message IDs',
      );
      await assert.rejects(mailbox.message(id), /不在当前本地缓存/);
      if (process.platform === 'win32') {
        const saved = await readFile(join(directory, 'credentials.dpapi'), 'utf8');
        assert.ok(!saved.includes(fixture.config.password));
        assert.ok(!saved.includes(fixture.config.address));
      }
      await mailbox.configure({
        ...fixture.config,
        address: 'second@example.test',
        username: 'second@example.test',
      });
      await synced(mailbox);
      assert.equal(mailbox.drafts('reader@example.test').length, 0);
      assert.equal(mailbox.state().account?.address, 'second@example.test');
      await mailbox.disconnect();
      assert.equal(mailbox.state().account, null);
      await assert.rejects(mailbox.message(id), /先.*连接/);
    } finally {
      controller.abort();
      await mailbox.dispose();
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test('connection options require validated encryption and input cannot add unsafe overrides', async () => {
  const fixture = await mailFixture();
  try {
    const config = {
      ...fixture.config,
      server: {
        ...fixture.config.server,
        imapSecurity: 'starttls' as const,
        smtpSecurity: 'starttls' as const,
      },
    };
    assert.equal(imapOptions(config).doSTARTTLS, true);
    assert.equal(imapOptions(config).secure, false);
    assert.equal(imapOptions(config).tls?.rejectUnauthorized, true);
    assert.equal(smtpOptions(config).requireTLS, true);
    assert.equal(smtpOptions(config).disableFileAccess, true);
    assert.throws(() => configureSchema.parse({ ...config, rejectUnauthorized: false }));
    assert.throws(() =>
      configureSchema.parse({ ...config, server: { ...config.server, smtpSecurity: 'none' } }),
    );
  } finally {
    await fixture.close();
  }
});

test('prepared HTML cannot read arbitrary files, fetch URLs, submit forms or run scripts', () => {
  const id = randomUUID();
  const html = cleanComposeHtml(
    `<p onclick="x()">Hello</p><script>bad()</script><iframe src="file:///secret"></iframe><img src="https://tracker.test/x"><img src="cid:${id}@dela"><a href="javascript:evil()">link</a><form action="https://bad.test">x</form>`,
    [id],
  );
  assert.match(html, new RegExp(`cid:${id}@dela`));
  for (const text of [
    'onclick',
    '<script',
    'file:',
    '<iframe',
    'https://tracker',
    'javascript:',
    '<form',
  ])
    assert.ok(!html.includes(text), text);
});

import { createHash, randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import sanitizeHtml from 'sanitize-html';
import { z } from 'zod';
import {
  MAX_COMPOSE_BYTES,
  MAX_FILE_BYTES,
  type MailComposeFile,
  type MailDraftInput,
  type MailSendInput,
} from '../shared/mail';
import { MailError, type MailStore, type StoredFile } from './store';

export function cleanComposeHtml(html: string, inlineIds: readonly string[]) {
  return sanitizeHtml(html, {
    allowedTags: ['div', 'p', 'br', 'strong', 'b', 'em', 'i', 'blockquote', 'a', 'img'],
    allowedAttributes: { a: ['href'], img: ['src', 'alt'] },
    allowedSchemes: ['https', 'http', 'mailto', 'cid'],
    allowProtocolRelative: false,
    exclusiveFilter: (frame) =>
      frame.tag === 'img' && !inlineIds.some((id) => frame.attribs.src === `cid:${id}@dela`),
  });
}
function imageMime(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP')
    return 'image/webp';
  return null;
}
export const uploadSchema = z
  .object({
    name: z.string().min(1).max(255),
    kind: z.enum(['attachment', 'inline']),
    data: z.string().max(Math.ceil((MAX_FILE_BYTES * 4) / 3) + 200),
  })
  .strict();
export async function fileInfo(store: MailStore, file: StoredFile): Promise<MailComposeFile> {
  return {
    id: file.id,
    name: file.name,
    size: file.size,
    kind: file.kind,
    previewUrl:
      file.kind === 'inline'
        ? `data:${file.mime};base64,${(await readFile(store.filePath(file.id))).toString('base64')}`
        : null,
  };
}
export async function upload(store: MailStore, input: z.infer<typeof uploadSchema>) {
  const match = /^data:([^;,]*)(?:;[^;,]*)?;base64,([A-Za-z0-9+/]*={0,2})$/.exec(input.data);
  if (!match) throw new MailError('文件编码无效');
  const content = Buffer.from(match[2]!, 'base64');
  if (!content.length || content.length > MAX_FILE_BYTES)
    throw new MailError('附件为空或超过 10 MB');
  if (store.data.files.reduce((sum, f) => sum + f.size, 0) + content.length > 200 * 1024 * 1024)
    throw new MailError('本地附件暂存已达 200 MB，请删除不需要的草稿');
  const mime = imageMime(content);
  if (input.kind === 'inline' && !mime)
    throw new MailError('正文图片仅支持 PNG、JPEG、GIF 和 WebP');
  const file: StoredFile = {
    id: randomUUID(),
    name: input.name.replace(/[\\/\r\n\0]/g, '_'),
    size: content.length,
    kind: input.kind,
    mime: mime ?? 'application/octet-stream',
    createdAt: new Date().toISOString(),
  };
  await writeFile(store.filePath(file.id), content, { mode: 0o600, flag: 'wx' });
  store.data.files.push(file);
  await store.commit();
  return fileInfo(store, file);
}
export function resolveFiles(
  store: MailStore,
  input: Pick<MailDraftInput, 'attachmentIds' | 'inlineImageIds'>,
) {
  const allIds = [...input.attachmentIds, ...input.inlineImageIds];
  if (new Set(allIds).size !== allIds.length) throw new MailError('附件重复');
  const files = allIds.map((id) => {
    const f = store.data.files.find((item) => item.id === id);
    const expected = input.inlineImageIds.includes(id) ? 'inline' : 'attachment';
    if (!f || f.kind !== expected) throw new MailError('附件已失效，请重新选择');
    return f;
  });
  if (files.reduce((sum, f) => sum + f.size, 0) > MAX_COMPOSE_BYTES)
    throw new MailError('单封邮件的附件合计最多 20 MB');
  return files;
}
export async function releaseFiles(store: MailStore, ids: readonly string[]) {
  for (const id of ids) {
    if (
      store.data.drafts.some((d) => d.attachmentIds.includes(id) || d.inlineImageIds.includes(id))
    )
      continue;
    const index = store.data.files.findIndex((f) => f.id === id);
    if (index < 0) continue;
    await rm(store.filePath(id), { force: true });
    store.data.files.splice(index, 1);
  }
  await store.commit();
}
export function sendHash(input: MailSendInput) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        to: input.to,
        subject: input.subject,
        text: input.text,
        html: cleanComposeHtml(input.html, input.inlineImageIds),
        attachmentIds: input.attachmentIds,
        inlineImageIds: input.inlineImageIds,
      }),
    )
    .digest('hex');
}

import { z } from 'zod';

export interface MailAddress {
  readonly name: string | null;
  readonly address: string | null;
}

export interface MailAttachmentInfo {
  readonly filename: string;
  readonly size: number | null;
  readonly part: string | null;
}

export interface MailFolderInfo {
  readonly id: number;
  readonly path: string;
  readonly name: string;
  readonly specialUse: string | null;
  readonly total: number | null;
  readonly unread: number | null;
  readonly lastSyncedAt: string | null;
}

export interface MailMessageSummary {
  readonly id: number;
  readonly uid: number;
  readonly subject: string | null;
  readonly sender: MailAddress | null;
  readonly date: string | null;
  readonly seen: boolean;
  readonly flagged: boolean;
  readonly hasAttachments: boolean;
  readonly snippet: string | null;
  readonly size: number | null;
}

export interface MailMessageDetail extends MailMessageSummary {
  readonly folderId?: number;
  readonly to: readonly MailAddress[];
  readonly cc: readonly MailAddress[];
  readonly bodyText: string | null;
  readonly bodyHtml: string | null;
  readonly attachments: readonly MailAttachmentInfo[];
}

export interface MailTrashItem extends MailMessageSummary {
  readonly folderName: string | null;
  readonly deletedAt: string;
}

/** 本地回收站保留天数；0 表示永久保留。 */
export type MailTrashRetention = 7 | 30 | 90 | 0;

export type MailSyncPhase = 'idle' | 'connecting' | 'syncing' | 'error';

export interface MailSyncStatus {
  readonly phase: MailSyncPhase;
  readonly folderPath: string | null;
  readonly processed: number;
  readonly total: number | null;
  readonly error: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export interface MailAccountInfo {
  readonly address: string;
  readonly lastSyncedAt: string | null;
}

export interface MailState {
  readonly account: MailAccountInfo | null;
  readonly sync: MailSyncStatus;
  readonly credentialStorage: 'windows-encrypted' | 'memory-only';
}

export type MailResult =
  | { readonly ok: true; readonly warning?: string }
  | { readonly ok: false; readonly error: string };

/** Both connection modes require encryption and a valid server certificate. */
export interface MailServerConfig {
  readonly imapHost: string;
  readonly imapPort: number;
  readonly smtpHost: string;
  readonly smtpPort: number;
  readonly imapSecurity: 'tls' | 'starttls';
  readonly smtpSecurity: 'tls' | 'starttls';
}

export interface MailConfigureInput {
  readonly address: string;
  readonly password: string;
  readonly username: string;
  readonly smtpUsername: string;
  readonly smtpPassword: string;
  readonly saveSentCopy: boolean;
  readonly server: MailServerConfig;
}

export type MailComposeFileKind = 'attachment' | 'inline';

export interface MailComposeFile {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly kind: MailComposeFileKind;
  readonly previewUrl: string | null;
}

export interface PreparedEmail {
  id: string;
  to: string[];
  subject: string;
  text: string;
  files: MailComposeFile[];
  html?: string;
  savedLocally?: boolean;
  recipientText?: string;
}

export interface MailDraftInput {
  id?: string;
  account: string;
  recipientText: string;
  subject: string;
  text: string;
  html: string;
  attachmentIds: string[];
  inlineImageIds: string[];
}

export interface MailDraftSummary {
  id: string;
  subject: string;
  recipientText: string;
  updatedAt: string;
}

export interface MailSendInput {
  readonly requestId: string;
  readonly draftId?: string;
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly attachmentIds: readonly string[];
  readonly inlineImageIds: readonly string[];
}

export const messageId = z.number().int().positive();
const port = z.number().int().min(1).max(65535);
const host = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[a-zA-Z0-9._:-]+$/, '请填写服务器主机名，不含协议或路径');
const login = z
  .string()
  .trim()
  .min(1)
  .max(320)
  .regex(/^[^\r\n\0]+$/);
const password = z.string().min(1).max(4096);
export const configureSchema = z
  .object({
    address: z.email().max(320),
    username: login,
    password,
    smtpUsername: login,
    smtpPassword: password,
    saveSentCopy: z.boolean(),
    server: z
      .object({
        imapHost: host,
        imapPort: port,
        smtpHost: host,
        smtpPort: port,
        imapSecurity: z.enum(['tls', 'starttls']),
        smtpSecurity: z.enum(['tls', 'starttls']),
      })
      .strict(),
  })
  .strict();
export const fileIds = z.array(z.uuid()).max(30);
export const draftSchema = z
  .object({
    id: z.uuid().optional(),
    account: z.email(),
    recipientText: z.string().max(16000),
    subject: z
      .string()
      .max(500)
      .regex(/^[^\r\n]*$/),
    text: z.string().max(500000),
    html: z.string().max(1000000),
    attachmentIds: fileIds,
    inlineImageIds: fileIds,
  })
  .strict();
export const sendSchema = draftSchema
  .omit({ id: true, account: true, recipientText: true })
  .extend({
    requestId: z.uuid(),
    draftId: z.uuid().optional(),
    to: z.array(z.email()).min(1).max(50),
  })
  .strict();
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_COMPOSE_BYTES = 20 * 1024 * 1024;

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请重试';
}

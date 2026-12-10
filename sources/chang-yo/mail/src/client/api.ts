import type {
  MailConfigureInput,
  MailComposeFile,
  MailMessageDetail,
  MailMessageSummary,
  MailFolderInfo,
  MailDraftInput,
  MailDraftSummary,
  MailSendInput,
  MailState,
  MailResult,
  MailTrashItem,
  PreparedEmail,
} from '../shared/mail';
export { errorMessage } from '../shared/mail';

async function request(method: string, input: unknown = null) {
  const response = await fetch(`/api/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Mail-Request': '1' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const error = (await response.json()) as { error?: string };
    throw new Error(error.error ?? '邮箱请求失败');
  }
  return response;
}
async function rpc<T>(method: string, input: unknown = null): Promise<T> {
  return (await request(method, input)).json() as Promise<T>;
}

export function subscribeSync(listener: (state: MailState) => void) {
  const source = new EventSource('/api/events');
  source.onmessage = (event) => listener(JSON.parse(event.data) as MailState);
  return () => source.close();
}

async function upload(file: File, kind: 'attachment' | 'inline') {
  if (file.size > 10 * 1024 * 1024) throw new Error('每个附件最多 10 MB');
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
  return rpc<MailComposeFile>('upload', { name: file.name, kind, data });
}

export const mailClient = {
  state: () => rpc<MailState>('state'),
  configure: (input: MailConfigureInput) => rpc<MailResult>('configure', input),
  disconnect: () => rpc<MailResult>('disconnect'),
  folders: () => rpc<MailFolderInfo[]>('folders'),
  messages: (input: { folderId: number; limit: number }) =>
    rpc<MailMessageSummary[]>('messages', input),
  message: (id: number) => rpc<MailMessageDetail>('message', id),
  markSeen: (id: number) => rpc<MailResult>('markSeen', id),
  sync: () => rpc<void>('sync'),
  deleteMessage: (id: number) => rpc<MailResult>('deleteMessage', id),
  restoreMessage: (id: number) => rpc<MailResult>('restoreMessage', id),
  purgeMessage: (id: number) => rpc<MailResult>('purgeMessage', id),
  emptyTrash: () => rpc<MailResult>('emptyTrash'),
  trash: () => rpc<MailTrashItem[]>('trash'),
  drafts: (account: string) => rpc<MailDraftSummary[]>('drafts', account),
  openDraft: (id: string) => rpc<PreparedEmail>('openDraft', id),
  saveDraft: (input: MailDraftInput) => rpc<MailDraftSummary>('saveDraft', input),
  deleteDraft: (id: string) => rpc<void>('deleteDraft', id),
  send: (input: MailSendInput) => rpc<MailResult>('send', input),
  releaseComposeFiles: (ids: readonly string[]) => rpc<void>('releaseComposeFiles', ids),
  addComposeImage: (data: string) =>
    rpc<MailComposeFile>('upload', { name: 'image', kind: 'inline', data }),
  pickComposeFiles: (kind: 'attachment' | 'inline') =>
    new Promise<MailComposeFile[]>((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      if (kind === 'inline') input.accept = 'image/png,image/jpeg,image/gif,image/webp';
      input.oncancel = () => resolve([]);
      input.onchange = () => {
        void Promise.all([...(input.files ?? [])].map((file) => upload(file, kind))).then(
          resolve,
          reject,
        );
      };
      input.click();
    }),
  downloadAttachment: async (input: { messageId: number; part: string }): Promise<MailResult> => {
    const response = await request('downloadAttachment', input);
    const name = response.headers.get('X-File-Name');
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = name ? decodeURIComponent(name) : 'attachment';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return { ok: true };
  },
  confirmDraftClose: async (): Promise<'save' | 'discard' | 'cancel'> => {
    if (window.confirm('保存当前草稿后离开？')) return 'save';
    return window.confirm('放弃本次未保存的更改？') ? 'discard' : 'cancel';
  },
};

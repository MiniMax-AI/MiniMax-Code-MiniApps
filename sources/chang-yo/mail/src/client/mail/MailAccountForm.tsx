import { useState, type ReactNode } from 'react';
import type { MailConfigureInput } from '../../shared/mail';
import { Input } from '../ui/input';
import { ErrorText } from '../ui/error-text';

export function MailAccountForm({
  error,
  onSubmit,
  submit,
}: {
  error: string | null;
  onSubmit: (input: MailConfigureInput) => void;
  submit: ReactNode;
}) {
  const [separateSmtp, setSeparateSmtp] = useState(false);
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const value = (key: string) => String(form.get(key) ?? '');
        const address = value('address').trim();
        const username = value('username').trim() || address;
        onSubmit({
          address,
          username,
          password: value('password'),
          saveSentCopy: form.has('saveSentCopy'),
          smtpUsername: separateSmtp ? value('smtpUsername').trim() || address : username,
          smtpPassword: separateSmtp ? value('smtpPassword') : value('password'),
          server: {
            imapHost: value('imapHost').trim(),
            imapPort: Number(value('imapPort')),
            smtpHost: value('smtpHost').trim(),
            smtpPort: Number(value('smtpPort')),
            imapSecurity: value('imapSecurity') as 'tls' | 'starttls',
            smtpSecurity: value('smtpSecurity') as 'tls' | 'starttls',
          },
        });
      }}
    >
      <Field label="邮箱地址">
        <Input
          name="address"
          type="email"
          placeholder="name@example.com"
          autoComplete="email"
          required
        />
      </Field>
      <Field label="登录用户名（留空使用邮箱地址）">
        <Input name="username" placeholder="name@example.com" autoComplete="username" />
      </Field>
      <Field label="密码或邮箱授权码">
        <Input name="password" type="password" autoComplete="current-password" required />
      </Field>
      <ServerRow protocol="imap" label="收信 · IMAP" port={993} />
      <ServerRow protocol="smtp" label="发信 · SMTP" port={465} />
      <label className="flex items-center gap-2 text-xs text-ink-2">
        <input
          type="checkbox"
          checked={separateSmtp}
          onChange={(event) => setSeparateSmtp(event.target.checked)}
        />
        SMTP 使用单独的登录信息
      </label>
      {separateSmtp && (
        <div className="grid gap-3">
          <Field label="SMTP 用户名">
            <Input name="smtpUsername" placeholder="留空使用邮箱地址" autoComplete="username" />
          </Field>
          <Field label="SMTP 密码或授权码">
            <Input name="smtpPassword" type="password" autoComplete="current-password" required />
          </Field>
        </div>
      )}
      <label className="flex items-start gap-2 text-xs text-ink-2">
        <input className="mt-0.5" type="checkbox" name="saveSentCopy" defaultChecked />
        发送后在服务器的已发送文件夹保存副本（服务商自动保存时可关闭）
      </label>
      <p className="text-xs leading-relaxed text-ink-3">
        请先在邮箱服务商处开启 IMAP / SMTP。支持密码或应用授权码；仅允许 OAuth
        登录的账号暂不支持。所有连接均启用加密并校验证书。
      </p>
      {error && <ErrorText size="sm">{error}</ErrorText>}
      {submit}
    </form>
  );
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-2">
      <span className="text-xs font-medium text-ink-3">{label}</span>
      {children}
    </label>
  );
}
function ServerRow({
  protocol,
  label,
  port,
}: {
  protocol: 'imap' | 'smtp';
  label: string;
  port: number;
}) {
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 text-xs font-medium text-ink-3">{label}</legend>
      <div className="flex gap-2">
        <Input
          name={`${protocol}Host`}
          aria-label={`${label}服务器`}
          className="min-w-0 flex-1"
          placeholder={`${protocol}.example.com`}
          required
        />
        <Input
          name={`${protocol}Port`}
          aria-label={`${label}端口`}
          className="w-20"
          type="number"
          min={1}
          max={65535}
          defaultValue={port}
          required
        />
      </div>
      <select
        name={`${protocol}Security`}
        aria-label={`${label}加密方式`}
        className="h-9 rounded-control border border-line bg-surface px-2 text-sm"
        defaultValue="tls"
      >
        <option value="tls">SSL / TLS（直接加密）</option>
        <option value="starttls">STARTTLS（必须升级加密）</option>
      </select>
    </fieldset>
  );
}

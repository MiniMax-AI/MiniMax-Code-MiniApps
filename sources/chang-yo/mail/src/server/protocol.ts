import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import nodemailer from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import type { MailConfigureInput } from '../shared/mail';
import { MailError } from './store';

export function imapOptions(config: MailConfigureInput): ImapFlowOptions {
  return {
    host: config.server.imapHost,
    port: config.server.imapPort,
    secure: config.server.imapSecurity === 'tls',
    doSTARTTLS: config.server.imapSecurity === 'starttls',
    auth: { user: config.username, pass: config.password },
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  };
}
export function smtpOptions(config: MailConfigureInput): SMTPTransport.Options {
  return {
    host: config.server.smtpHost,
    port: config.server.smtpPort,
    secure: config.server.smtpSecurity === 'tls',
    requireTLS: config.server.smtpSecurity === 'starttls',
    auth: { user: config.smtpUsername, pass: config.smtpPassword },
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    dnsTimeout: 15000,
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}
export function connectionError(error: unknown): MailError {
  const value = error as { code?: string; authenticationFailed?: boolean; tlsFailed?: boolean };
  if (value.authenticationFailed || value.code === 'EAUTH')
    return new MailError('邮箱登录失败，请检查用户名、密码或授权码，并确认已开启 IMAP / SMTP');
  if (value.tlsFailed || /CERT|TLS|SSL/.test(value.code ?? ''))
    return new MailError('无法建立可信的加密连接，请检查服务器地址、端口、加密方式和证书');
  return new MailError('邮箱服务器连接或请求失败，请检查网络、服务器设置和邮箱服务状态');
}
export async function withImap<T>(
  config: MailConfigureInput,
  signal: AbortSignal,
  action: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const client = new ImapFlow(imapOptions(config));
  client.on('error', () => {}); // The active command rejects; never log protocol responses or credentials.
  const abort = () => client.close();
  signal.addEventListener('abort', abort, { once: true });
  try {
    await client.connect();
    signal.throwIfAborted();
    return await action(client);
  } catch (error) {
    throw error instanceof MailError ? error : connectionError(error);
  } finally {
    signal.removeEventListener('abort', abort);
    client.close();
  }
}
export async function withSmtp<T>(
  config: MailConfigureInput,
  signal: AbortSignal,
  action: (transport: ReturnType<typeof nodemailer.createTransport>) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const transport = nodemailer.createTransport(smtpOptions(config));
  const abort = () => transport.close();
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await action(transport);
  } finally {
    signal.removeEventListener('abort', abort);
    transport.close();
  }
}

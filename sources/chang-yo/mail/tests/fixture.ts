import { createServer, type TLSSocket } from 'node:tls';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { MailConfigureInput } from '../src/shared/mail';

// A local protocol fixture, never a real mailbox. The key and CA are PUBLIC test data.
export async function mailFixture() {
  const key = await readFile('tests/localhost-key.pem');
  const cert = await readFile('tests/localhost-cert.pem');
  const sockets = new Set<TLSSocket>();
  const body = Buffer.from('Hello from the local fixture. 邮件正文。\n');
  const attachment = Buffer.from('fixture attachment');
  let uidValidity = 7;
  let uid = 101;
  let seen = false;
  let uncertain = false;
  let rejectRecipients = false;
  const sent: string[] = [];
  const appended: string[] = [];
  const commands: string[] = [];
  const accept = (socket: TLSSocket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  };
  const smtp = createServer({ key, cert }, (socket) => {
    accept(socket);
    socket.setEncoding('utf8');
    socket.write('220 localhost test SMTP\r\n');
    let buffer = '';
    let dataMode = false;
    let data = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      while (buffer.includes('\r\n')) {
        const at = buffer.indexOf('\r\n');
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        if (dataMode) {
          if (line !== '.') {
            data += line.replace(/^\.\./, '.') + '\r\n';
            continue;
          }
          dataMode = false;
          sent.push(data);
          data = '';
          if (uncertain) {
            uncertain = false;
            socket.destroy();
            return;
          }
          socket.write('250 2.0.0 accepted\r\n');
          continue;
        }
        const command = line.split(' ')[0]?.toUpperCase();
        if (command === 'EHLO' || command === 'HELO')
          socket.write('250-localhost\r\n250-AUTH PLAIN\r\n250 SIZE 40000000\r\n');
        else if (command === 'AUTH') socket.write('235 2.7.0 authenticated\r\n');
        else if (command === 'MAIL') socket.write('250 OK\r\n');
        else if (command === 'RCPT')
          socket.write(
            rejectRecipients && line.includes('reject@')
              ? '550 recipient rejected\r\n'
              : '250 OK\r\n',
          );
        else if (command === 'DATA') {
          dataMode = true;
          socket.write('354 send message\r\n');
        } else if (command === 'QUIT') socket.end('221 bye\r\n');
        else if (command === 'RSET' || command === 'NOOP') socket.write('250 OK\r\n');
        else socket.write('500 unsupported test command\r\n');
      }
    });
  });
  const imap = createServer({ key, cert }, (socket) => {
    accept(socket);
    socket.write('* OK localhost fixture\r\n');
    let buffer = Buffer.alloc(0);
    let authTag: string | null = null;
    let append: { tag: string; size: number } | null = null;
    let sentFolder = false;
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.includes('\r\n')) {
        if (append) {
          if (buffer.length < append.size + 2) break;
          appended.push(buffer.subarray(0, append.size).toString());
          buffer = buffer.subarray(append.size + 2);
          socket.write(`${append.tag} OK [APPENDUID 7 999] stored\r\n`);
          append = null;
          continue;
        }
        const at = buffer.indexOf('\r\n');
        const line = buffer.subarray(0, at).toString();
        buffer = buffer.subarray(at + 2);
        if (authTag) {
          socket.write(`${authTag} OK authenticated\r\n`);
          authTag = null;
          continue;
        }
        const [tag, rawCommand, ...args] = line.split(' ');
        const command = rawCommand?.toUpperCase();
        if (!tag || !command) continue;
        commands.push(command === 'UID' ? `UID ${args[0]?.toUpperCase()}` : command);
        const ok = () => socket.write(`${tag} OK completed\r\n`);
        if (command === 'CAPABILITY') {
          socket.write('* CAPABILITY IMAP4rev1 AUTH=PLAIN UIDPLUS SPECIAL-USE\r\n');
          ok();
        } else if (command === 'AUTHENTICATE') {
          authTag = tag;
          socket.write('+ \r\n');
        } else if (
          command === 'LOGIN' ||
          command === 'ID' ||
          command === 'NOOP' ||
          command === 'CLOSE'
        )
          ok();
        else if (command === 'LIST' || command === 'LSUB') {
          socket.write(
            `* ${command} (\\HasNoChildren \\Inbox) "/" "INBOX"\r\n* ${command} (\\HasNoChildren \\Sent) "/" "Sent"\r\n`,
          );
          ok();
        } else if (command === 'SELECT' || command === 'EXAMINE') {
          sentFolder = line.includes('Sent');
          socket.write(
            `* FLAGS (\\Seen)\r\n* ${sentFolder ? 0 : 1} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY ${uidValidity}] valid\r\n* OK [UIDNEXT ${uid + 1}] next\r\n* OK [PERMANENTFLAGS (\\Seen \\*)] flags\r\n${tag} OK [READ-WRITE] selected\r\n`,
          );
        } else if (
          command === 'FETCH' ||
          (command === 'UID' && args[0]?.toUpperCase() === 'FETCH')
        ) {
          const parts = [
            ...line.matchAll(/BODY(?:\.PEEK)?\[(\d*(?:\.MIME)?|HEADER)\](?:<(\d+)\.\d+>)?/gi),
          ];
          if (parts.length) {
            socket.write(`* 1 FETCH (UID ${uid}`);
            for (const part of parts) {
              const mime = part[1]?.endsWith('.MIME') || part[1] === 'HEADER';
              const second = part[1]?.startsWith('2');
              const source = mime
                ? Buffer.from(
                    second
                      ? 'Content-Type: application/octet-stream; name="hello.txt"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="hello.txt"\r\n\r\n'
                      : 'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n',
                  )
                : second
                  ? Buffer.from(attachment.toString('base64'))
                  : body;
              const payload = source.subarray(Number(part[2] ?? 0));
              socket.write(
                ` BODY[${part[1]}]${part[2] === undefined ? '' : `<${part[2]}>`} {${payload.length}}\r\n`,
              );
              socket.write(payload);
            }
            socket.write(')\r\n');
            ok();
          } else {
            const structure = `(("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "8BIT" ${body.length} 1 NIL NIL NIL NIL)("APPLICATION" "OCTET-STREAM" ("NAME" "hello.txt") NIL NIL "BASE64" ${Buffer.byteLength(attachment.toString('base64'))} NIL ("ATTACHMENT" ("FILENAME" "hello.txt")) NIL NIL) "MIXED" ("BOUNDARY" "test") NIL NIL NIL)`;
            socket.write(
              `* 1 FETCH (UID ${uid} FLAGS (${seen ? '\\Seen' : ''}) INTERNALDATE "10-Dec-2026 10:00:00 +0800" RFC822.SIZE 900 ENVELOPE ("Thu, 10 Dec 2026 10:00:00 +0800" "Fixture subject" (("Sender" NIL "sender" "example.test")) NIL NIL ((NIL NIL "reader" "example.test")) NIL NIL NIL "<fixture@example.test>") BODYSTRUCTURE ${structure})\r\n`,
            );
            ok();
          }
        } else if (command === 'UID' && args[0]?.toUpperCase() === 'STORE') {
          seen = true;
          socket.write(`* 1 FETCH (UID ${uid} FLAGS (\\Seen))\r\n`);
          ok();
        } else if (command === 'UID' && args[0]?.toUpperCase() === 'SEARCH') {
          socket.write('* SEARCH\r\n');
          ok();
        } else if (command === 'APPEND') {
          append = { tag, size: Number(/\{(\d+)\}$/.exec(line)?.[1]) };
          socket.write('+ send literal\r\n');
        } else if (command === 'LOGOUT') socket.end(`* BYE goodbye\r\n${tag} OK logout\r\n`);
        else socket.write(`${tag} BAD unsupported fixture command ${command}\r\n`);
      }
    });
  });
  smtp.listen(0, '127.0.0.1');
  imap.listen(0, '127.0.0.1');
  await Promise.all([once(smtp, 'listening'), once(imap, 'listening')]);
  const config: MailConfigureInput = {
    address: 'reader@example.test',
    username: 'reader@example.test',
    password: 'fixture-not-a-real-password',
    smtpUsername: 'reader@example.test',
    smtpPassword: 'fixture-not-a-real-password',
    saveSentCopy: true,
    server: {
      imapHost: '127.0.0.1',
      imapPort: (imap.address() as AddressInfo).port,
      imapSecurity: 'tls',
      smtpHost: '127.0.0.1',
      smtpPort: (smtp.address() as AddressInfo).port,
      smtpSecurity: 'tls',
    },
  };
  return {
    config,
    sent,
    appended,
    commands,
    attachment,
    resetUid: () => {
      uidValidity++;
      uid = 101;
    },
    loseNextAcknowledgement: () => {
      uncertain = true;
    },
    rejectSomeRecipients: () => {
      rejectRecipients = true;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await Promise.all([
        new Promise<void>((resolve) => smtp.close(() => resolve())),
        new Promise<void>((resolve) => imap.close(() => resolve())),
      ]);
    },
  };
}

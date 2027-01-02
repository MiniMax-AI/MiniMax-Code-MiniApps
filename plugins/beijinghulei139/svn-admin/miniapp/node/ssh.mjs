import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Client } = require('./vendor/ssh2');

const MAX_OUTPUT_BYTES = 6 * 1024 * 1024;
const activeClients = new Set();

export function closeActiveConnections() {
  for (const active of activeClients) {
    try {
      active.destroy();
    } catch {
      /* ignore */
    }
  }
  activeClients.clear();
}

export class SshError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'SshError';
    this.code = code;
    Object.assign(this, extra);
  }
}

function describeNetworkError(error) {
  const code = error?.code;
  if (code === 'ECONNREFUSED') return '连接被拒绝，请检查主机、端口和 sshd 服务';
  if (code === 'ETIMEDOUT' || code === 'READY_TIMEOUT') return '连接超时，请检查网络和端口';
  if (code === 'ENOTFOUND') return '主机名无法解析';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return '主机不可达';
  if (code === 'ECONNRESET') return '连接被重置';
  return 'SSH 连接失败';
}

/**
 * Open an SSH connection, run one command, close the connection.
 * Returns { code, stdout, stderr }. Never logs or returns credentials.
 */
export function runRemote(connection, password, command, options = {}) {
  const { timeoutMs = 30000, connectTimeoutMs = 20000 } = options;
  const expected = connection.hostKeyFingerprint || options.expectedFingerprint || null;

  return new Promise((resolve, reject) => {
    const client = new Client();
    activeClients.add(client);
    let settled = false;
    let presented = null;
    let stdout = '';
    let stderr = '';
    let outputBytes = 0;
    let timer = null;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      activeClients.delete(client);
      if (timer) clearTimeout(timer);
      try {
        client.end();
      } catch {
        /* ignore */
      }
      if (error) reject(error);
      else resolve(value);
    };

    const failConnect = (error) => {
      if (presented && (!expected || presented !== expected)) {
        finish(
          new SshError(
            expected ? 'HOST_KEY_MISMATCH' : 'HOST_KEY_UNKNOWN',
            expected ? '服务器主机指纹与已保存的不一致' : '首次连接需要确认服务器主机指纹',
            { fingerprint: presented },
          ),
        );
        return;
      }
      if (error?.level === 'client-authentication' || /authentication methods failed/i.test(error?.message || '')) {
        finish(new SshError('AUTH_FAILED', '用户名或密码错误'));
        return;
      }
      if (error?.level === 'client-timeout' || error?.code === 'ETIMEDOUT') {
        finish(new SshError('TIMEOUT', '连接超时，请检查网络和端口'));
        return;
      }
      finish(new SshError(error?.code ? 'NETWORK_ERROR' : 'SSH_ERROR', describeNetworkError(error)));
    };

    client.on('ready', () => {
      timer = setTimeout(() => {
        try {
          client.destroy();
        } catch {
          /* ignore */
        }
        finish(new SshError('COMMAND_TIMEOUT', '远程命令执行超时'));
      }, timeoutMs);

      client.exec(command, (error, stream) => {
        if (error) {
          finish(new SshError('SSH_ERROR', '远程命令无法执行'));
          return;
        }
        const append = (chunk, isErr) => {
          outputBytes += chunk.length;
          if (outputBytes > MAX_OUTPUT_BYTES) {
            try {
              stream.close();
            } catch {
              /* ignore */
            }
            finish(new SshError('OUTPUT_TOO_LARGE', '远程返回内容过大'));
            return;
          }
          if (isErr) stderr += chunk.toString('utf8');
          else stdout += chunk.toString('utf8');
        };
        stream.on('data', (chunk) => append(chunk, false));
        stream.stderr.on('data', (chunk) => append(chunk, true));
        stream.on('close', (code) => {
          finish(null, { code: typeof code === 'number' ? code : 0, stdout, stderr });
        });
        stream.on('error', () => {
          finish(new SshError('SSH_ERROR', '远程命令流中断'));
        });
      });
    });

    client.on('error', (error) => {
      if (!settled) failConnect(error);
    });

    client.on('close', () => {
      if (!settled) {
        if (presented && !expected) {
          finish(
            new SshError('HOST_KEY_UNKNOWN', '首次连接需要确认服务器主机指纹', { fingerprint: presented }),
          );
        } else {
          finish(new SshError('SSH_ERROR', 'SSH 连接已关闭'));
        }
      }
    });

    try {
      client.connect({
        host: connection.host,
        port: connection.port,
        username: connection.username,
        password,
        hostHash: 'sha256',
        hostVerifier: (hex) => {
          // Match `ssh-keygen -lf` output: SHA256:<base64 without padding>.
          presented = `SHA256:${Buffer.from(hex, 'hex').toString('base64').replace(/=+$/, '')}`;
          // Without a known fingerprint, refuse the handshake so the password is
          // never sent to an unverified host; the caller confirms and retries.
          if (!expected) return false;
          return presented === expected;
        },
        readyTimeout: connectTimeoutMs,
        keepaliveInterval: 0,
      });
    } catch {
      finish(new SshError('SSH_ERROR', 'SSH 连接初始化失败'));
    }
  });
}

export function mapSshError(error) {
  if (error instanceof SshError) {
    return { status: error.code === 'HOST_KEY_UNKNOWN' ? 200 : 502, body: { ok: false, code: error.code, message: error.message, fingerprint: error.fingerprint } };
  }
  return { status: 502, body: { ok: false, code: 'SSH_ERROR', message: 'SSH 操作失败' } };
}

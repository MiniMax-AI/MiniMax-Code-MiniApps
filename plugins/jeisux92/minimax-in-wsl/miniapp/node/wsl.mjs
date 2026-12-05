// @ts-check

/**
 * WSL process plumbing.
 *
 * Every script is delivered to `bash -s` over stdin, so script content is never
 * quoted by a Windows command line and never re-parsed by an intermediate shell.
 * User supplied text (prompts, working directories) travels base64 encoded and is
 * decoded inside the distro.
 */

import { spawn } from 'node:child_process';

const WSL_EXE = 'wsl.exe';

/**
 * wsl.exe frequently writes UTF-16LE, so detect and decode it.
 * @param {Buffer} buffer
 * @returns {string}
 */
export function decodeWslOutput(buffer) {
  if (buffer.length >= 2 && buffer.includes(0)) {
    return buffer.toString('utf16le').replace(/\0/g, '');
  }
  return buffer.toString('utf8');
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function toBase64(value) {
  return Buffer.from(String(value), 'utf8').toString('base64');
}

/**
 * @param {string} command
 * @returns {string}
 */
export function decodeBase64(command) {
  return Buffer.from(command, 'base64').toString('utf8');
}

export class WslRunner {
  /** @param {{ logger: { info: Function, warn: Function, error: Function } }} context */
  constructor(context) {
    this.context = context;
    /** @type {Set<import('node:child_process').ChildProcess>} */
    this.children = new Set();
    /** @type {Map<string, import('node:child_process').ChildProcess>} */
    this.tagged = new Map();
  }

  /**
   * @returns {Promise<string[]>}
   */
  listDistros() {
    return new Promise((resolve, reject) => {
      const child = spawn(WSL_EXE, ['-l', '-q'], { windowsHide: true });
      /** @type {Buffer[]} */
      const chunks = [];
      child.stdout.on('data', (chunk) => chunks.push(chunk));
      child.stderr.on('data', () => {});
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`wsl.exe -l -q exited with code ${code}`));
          return;
        }
        const text = decodeWslOutput(Buffer.concat(chunks));
        const names = text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0);
        resolve([...new Set(names)]);
      });
    });
  }

  /**
   * Run a script inside a distro.
   *
   * @param {string} distro
   * @param {string} script Script body, delivered on stdin.
   * @param {{
   *   args?: string[],
   *   tag?: string,
   *   onStdout?: (chunk: string) => void,
   *   onStderr?: (chunk: string) => void,
   *   onClose?: (code: number | null, signal: NodeJS.Signals | null) => void,
   *   timeoutMs?: number,
   * }} [options]
   */
  runScript(distro, script, options = {}) {
    const { args = [], tag = '', onStdout, onStderr, onClose, timeoutMs = 0 } = options;

    const child = spawn(WSL_EXE, ['-d', distro, '--', 'bash', '-s', '--', ...args], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.children.add(child);
    if (tag) this.tagged.set(tag, child);

    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* the child may already be gone */
        }
      }, timeoutMs);
      timer.unref?.();
    }

    const settle = (code, signal) => {
      if (timer) clearTimeout(timer);
      this.children.delete(child);
      if (tag && this.tagged.get(tag) === child) this.tagged.delete(tag);
      onClose?.(code, signal);
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => onStdout?.(String(chunk)));
    child.stderr.on('data', (chunk) => onStderr?.(String(chunk)));
    child.on('error', (error) => {
      this.context.logger.error('wsl.spawn.failed', { message: error.message });
      settle(null, null);
    });
    child.on('close', (code, signal) => settle(code, signal));

    child.stdin.on('error', () => {
      /* the distro may close stdin early; the close handler reports the real result */
    });
    child.stdin.end(script, 'utf8');

    return child;
  }

  /**
   * Kill a running script and the CLI process it started inside the distro.
   *
   * The CLI runs in its own process group, so the group is signalled first and
   * the process itself second. Without this, a tool the CLI started would keep
   * the output pipe open and the run would never settle.
   *
   * @param {string} distro
   * @param {string} token
   */
  cancel(distro, token) {
    const safeToken = String(token).replace(/[^A-Za-z0-9]/g, '');
    if (!safeToken) return;
    const script = [
      'for f in "/tmp/mcode-run-$1.pid" "/tmp/mcode-login-$1.pid" "/tmp/mcode-install-$1.pid"; do',
      '  if [ -f "$f" ]; then',
      '    p="$(cat "$f" 2>/dev/null)"',
      '    case "$p" in',
      "      ''|*[!0-9]*) ;;",
      '      *)',
      '        pkill -TERM -P "$p" 2>/dev/null',
      '        kill -TERM -"$p" 2>/dev/null',
      '        kill -TERM "$p" 2>/dev/null',
      '        ;;',
      '    esac',
      '    rm -f "$f"',
      '  fi',
      'done',
      'exit 0',
    ].join('\n');
    this.runScript(distro, script, { args: [safeToken] });
  }

  /**
   * Close the Windows side of a run so its output pipe cannot keep the request
   * open. The distro side is stopped by {@link cancel}.
   *
   * @param {string} token
   */
  closeLocal(token) {
    const child = this.tagged.get(token);
    if (!child) return;
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }

  /**
   * @returns {Promise<void>}
   */
  async dispose() {
    for (const child of this.children) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
    this.children.clear();
  }
}

// @ts-check

/**
 * MiniMax Code CLI orchestration inside WSL.
 *
 * The CLI is the real product surface: every run is a genuine `mcode exec` inside
 * the distro. Scripts are delivered over stdin (see wsl.mjs), so user supplied
 * text never reaches a command line unencoded.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toBase64 } from './wsl.mjs';

const INSTALL_URL = 'https://filecdn.minimax.chat/public/install.sh';
const RUN_TIMEOUT_MS = 60 * 60 * 1000;
const CLI_TIMEOUT_ARG = '60m';

/** Auth states that mean "the user still has to sign in". */
const PENDING_AUTH_STATES = new Set([
  '',
  'anonymous',
  'authorizing',
  'expired',
  'logged_out',
  'pending',
  'signed_out',
  'unauthorized',
]);

/**
 * Resolves the CLI inside the distro. A non-interactive shell never sources
 * ~/.bashrc, so `mcode` is normally absent from PATH: check the installer's own
 * location first, then the usual PATH entries.
 */
const CLI_RESOLVE = `
_cli=""
for _c in "$HOME/.minimax-code/bin/mcode" "$HOME/.local/bin/mcode" "/usr/local/bin/mcode" "/usr/bin/mcode"; do
  if [ -x "$_c" ]; then _cli="$_c"; break; fi
done
if [ -z "$_cli" ]; then _cli="$(command -v mcode 2>/dev/null || true)"; fi
`;

const STATUS_SCRIPT = `set +e
export LC_ALL=C.UTF-8 LANG=C.UTF-8
${CLI_RESOLVE}
_ver=""
if [ -n "$_cli" ]; then _ver="$("$_cli" --version 2>/dev/null | tail -n 1 | tr -d '\\r')"; fi
_auth=""
for _r in en cn; do
  _f="$HOME/.minimax/auth/prod/$_r/mcode-public/auth-state.json"
  if [ -f "$_f" ]; then
    _s="$(grep -o '"status"[[:space:]]*:[[:space:]]*"[^"]*"' "$_f" 2>/dev/null | head -n 1 | sed 's/.*:[[:space:]]*"\\(.*\\)"$/\\1/')"
    if [ -n "$_s" ]; then _auth="$_r:$_s"; break; fi
  fi
done
_model="$(grep -m 1 'defaultModel' "$HOME/.minimax/config.yaml" 2>/dev/null | sed 's/^[[:space:]]*defaultModel:[[:space:]]*//')"
printf 'cli_path\\t%s\\n' "$_cli"
printf 'cli_version\\t%s\\n' "$_ver"
printf 'auth_state\\t%s\\n' "$_auth"
printf 'default_model\\t%s\\n' "$_model"
printf 'home\\t%s\\n' "$HOME"
printf 'user\\t%s\\n' "$(id -un 2>/dev/null)"
printf 'node_version\\t%s\\n' "$(node --version 2>/dev/null)"
`;

const WORKSPACES_SCRIPT = `set +e
export LC_ALL=C.UTF-8 LANG=C.UTF-8
printf 'home\\t%s\\n' "$HOME"
find "$HOME" -maxdepth 2 -mindepth 1 -type d \\( -name .git -o -name package.json -o -name pyproject.toml -o -name Cargo.toml -o -name go.mod -o -name AGENTS.md \\) -printf 'dir\\t%h\\n' 2>/dev/null | sort -u | head -n 40
for _u in /mnt/c/Users/*; do
  [ -d "$_u" ] || continue
  find "$_u" -maxdepth 2 -mindepth 1 -type d \\( -name .git -o -name package.json -o -name pyproject.toml -o -name AGENTS.md \\) -printf 'dir\\t%h\\n' 2>/dev/null | sort -u | head -n 25
done
`;

const NPM_PROBE_SCRIPT = `set +e
export LC_ALL=C.UTF-8 LANG=C.UTF-8
command -v npm >/dev/null 2>&1 || exit 1
timeout 30 npm view @minimax-ai/code version --json --fetch-timeout 20000 2>/dev/null
`;

const INSTALL_SCRIPT = `set +e
export LC_ALL=C.UTF-8 LANG=C.UTF-8
_token="$1"
_mode="$2"
_tmp="/tmp/mcode-install-$_token.sh"
echo "Downloading the official MiniMax Code installer..."
if ! curl -fsSL "${INSTALL_URL}" -o "$_tmp"; then
  echo "Could not download the installer."
  exit 1
fi
if [ "$_mode" = "isolated" ]; then
  echo "The system npm cannot reach the registry, so an isolated Node.js runtime will be installed."
  PATH=/usr/bin:/bin:/usr/sbin:/sbin bash "$_tmp"
else
  bash "$_tmp"
fi
_code=$?
echo "Installer finished with exit code $_code."
exit $_code
`;

const LOGIN_SCRIPT = `set +e
export LC_ALL=C.UTF-8 LANG=C.UTF-8
_token="$1"
_region="$2"
_pidfile="/tmp/mcode-login-$_token.pid"
${CLI_RESOLVE}
if [ -z "$_cli" ]; then
  echo "The MiniMax Code CLI was not found in this distro."
  exit 127
fi
# setsid gives the CLI its own process group so a cancel can stop it cleanly.
if command -v setsid >/dev/null 2>&1; then
  setsid bash -c 'echo $$ > "$1"; shift; exec "$@"' _ "$_pidfile" "$_cli" login --region "$_region" --no-browser &
else
  bash -c 'echo $$ > "$1"; shift; exec "$@"' _ "$_pidfile" "$_cli" login --region "$_region" --no-browser &
fi
_child=$!
wait "$_child"
_code=$?
rm -f "$_pidfile"
exit $_code
`;

/**
 * @param {{ cwdB64: string, promptB64: string, permission: string, sessionId: string, model: string }} parts
 */
function buildExecScript(parts) {
  const { cwdB64, promptB64, permission, sessionId, model } = parts;
  return `set +e
export LC_ALL=C.UTF-8 LANG=C.UTF-8
_token="$1"
_pidfile="/tmp/mcode-run-$_token.pid"
_cwd="$(printf '%s' '${cwdB64}' | base64 -d 2>/dev/null)"
_session="${sessionId}"
_model="${model}"
${CLI_RESOLVE}
if [ -z "$_cli" ]; then
  echo '{"type":"error","message":"The MiniMax Code CLI was not found in this distro."}'
  exit 127
fi
if [ ! -d "$_cwd" ]; then
  echo '{"type":"error","message":"The selected workspace directory does not exist in this distro."}'
  exit 66
fi
_prompt="$(mktemp /tmp/mcode-prompt-XXXXXX)" || exit 70
# A cancelled run cannot clean up after itself, so drop stale prompt files.
find /tmp -maxdepth 1 -name 'mcode-prompt-*' -mmin +60 -delete 2>/dev/null
printf '%s' '${promptB64}' | base64 -d > "$_prompt"
_cmd=(exec --output-format stream-json --input - --timeout ${CLI_TIMEOUT_ARG} --cwd "$_cwd" --permission ${permission})
if [ -n "$_session" ]; then _cmd+=(--session "$_session"); fi
if [ -n "$_model" ]; then _cmd+=(--model "$_model"); fi
# setsid puts the CLI in its own process group. The inner shell records its own
# PID, which the exec keeps, so cancelling can stop the CLI and every tool it
# started instead of leaving orphans that keep the output pipe open.
if command -v setsid >/dev/null 2>&1; then
  setsid bash -c 'echo $$ > "$1"; shift; exec "$@"' _ "$_pidfile" "$_cli" "\${_cmd[@]}" < "$_prompt" &
else
  bash -c 'echo $$ > "$1"; shift; exec "$@"' _ "$_pidfile" "$_cli" "\${_cmd[@]}" < "$_prompt" &
fi
_child=$!
wait "$_child"
_code=$?
rm -f "$_prompt" "$_pidfile"
exit $_code
`;
}

/** @param {unknown} value */
function isAbsolutePath(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1024 &&
    value.startsWith('/') &&
    !/[\0\r\n]/.test(value)
  );
}

/** @param {unknown} value */
function isSafeToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value);
}

/** @param {unknown} value */
function isSafeModel(value) {
  return typeof value === 'string' && value.length > 0 && /^[A-Za-z0-9._/#-]{1,128}$/.test(value);
}

export class MCodeService {
  /**
   * @param {{ dataDir: string, logger: { info: Function, warn: Function, error: Function } }} context
   * @param {import('./wsl.mjs').WslRunner} runner
   */
  constructor(context, runner) {
    this.context = context;
    this.runner = runner;
    this.stateFile = join(context.dataDir, 'conversation.json');
  }

  /** @returns {string} */
  newToken() {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }

  /**
   * Run a script and collect its output.
   *
   * @param {string} distro
   * @param {string} script
   * @param {{ args?: string[], timeoutMs?: number }} [options]
   */
  runCapture(distro, script, options = {}) {
    const { args = [], timeoutMs = 30000 } = options;
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      this.runner.runScript(distro, script, {
        args,
        timeoutMs,
        onStdout: (chunk) => {
          stdout += chunk;
          if (stdout.length > 400_000) stdout = stdout.slice(-200_000);
        },
        onStderr: (chunk) => {
          stderr += chunk;
          if (stderr.length > 100_000) stderr = stderr.slice(-50_000);
        },
        onClose: (code) => resolve({ code: code ?? -1, stdout, stderr }),
      });
    });
  }

  /**
   * @param {string} distro
   * @returns {Promise<{
   *   ok: boolean,
   *   distro: string,
   *   cliPath: string,
   *   cliVersion: string,
   *   authRegion: string,
   *   authState: string,
   *   signedIn: boolean,
   *   defaultModel: string,
   *   home: string,
   *   user: string,
   *   nodeVersion: string,
   *   error?: string,
   * }>}
   */
  async getStatus(distro) {
    const result = await this.runCapture(distro, STATUS_SCRIPT, { timeoutMs: 30000 });
    /** @type {Record<string, string>} */
    const fields = {};
    for (const line of result.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const index = line.indexOf('\t');
      if (index === -1) continue;
      fields[line.slice(0, index).trim()] = line.slice(index + 1).trim();
    }

    const authState = fields.auth_state ?? '';
    const separator = authState.indexOf(':');
    const authRegion = separator === -1 ? '' : authState.slice(0, separator);
    const rawState = separator === -1 ? authState : authState.slice(separator + 1);

    return {
      ok: result.code === 0,
      distro,
      cliPath: fields.cli_path ?? '',
      cliVersion: fields.cli_version ?? '',
      authRegion,
      authState: rawState,
      signedIn: authRegion !== '' && !PENDING_AUTH_STATES.has(rawState),
      defaultModel: fields.default_model ?? '',
      home: fields.home ?? '',
      user: fields.user ?? '',
      nodeVersion: fields.node_version ?? '',
      error: result.code === 0 ? undefined : 'Could not read the WSL status.',
    };
  }

  /**
   * @param {string} distro
   * @returns {Promise<{ home: string, directories: string[] }>}
   */
  async listWorkspaces(distro) {
    const result = await this.runCapture(distro, WORKSPACES_SCRIPT, { timeoutMs: 60000 });
    /** @type {string[]} */
    const directories = [];
    let home = '';
    for (const line of result.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const index = line.indexOf('\t');
      if (index === -1) continue;
      const key = line.slice(0, index).trim();
      const value = line.slice(index + 1).trim();
      if (key === 'home') home = value;
      else if (key === 'dir' && value) directories.push(value);
    }
    const unique = [...new Set(directories)].filter((dir) => isAbsolutePath(dir));
    if (home && isAbsolutePath(home)) unique.unshift(home);
    return { home, directories: unique.slice(0, 60) };
  }

  /**
   * @param {string} distro
   * @returns {Promise<boolean>} whether the system npm can reach the registry.
   */
  async checkNpm(distro) {
    const result = await this.runCapture(distro, NPM_PROBE_SCRIPT, { timeoutMs: 45000 });
    const text = result.stdout.trim();
    return /"?\d+\.\d+\.\d+"?/.test(text);
  }

  /**
   * Install the MiniMax Code CLI into the distro with the official installer.
   *
   * @param {string} distro
   * @param {string} token
   * @param {{ onLog: (line: string) => void }} handlers
   * @returns {Promise<number>}
   */
  async install(distro, token, handlers) {
    const npmUsable = await this.checkNpm(distro);
    const mode = npmUsable ? 'system' : 'isolated';
    handlers.onLog(
      npmUsable
        ? 'Using the Node.js and npm already present in the distro.'
        : 'The system npm cannot reach the npm registry, so an isolated Node.js runtime will be installed.',
    );
    return this.runStreaming(distro, INSTALL_SCRIPT, { args: [token, mode], handlers });
  }

  /**
   * Start the interactive sign-in flow. The CLI prints an authorization URL and
   * a user code, then waits for the browser approval.
   *
   * @param {string} distro
   * @param {string} token
   * @param {string} region
   * @param {{ onLog: (line: string) => void }} handlers
   * @returns {Promise<number>}
   */
  async login(distro, token, region, handlers) {
    return this.runStreaming(distro, LOGIN_SCRIPT, { args: [token, region], handlers });
  }

  /**
   * Run one agent turn and forward every stream-json event.
   *
   * @param {{
   *   distro: string,
   *   prompt: string,
   *   cwd: string,
   *   permission: string,
   *   sessionId: string,
   *   model: string,
   *   token: string,
   * }} options
   * @param {{
   *   onEvent: (event: Record<string, unknown>) => void,
   *   onLog: (line: string) => void,
   * }} handlers
   * @returns {Promise<number>}
   */
  async runExec(options, handlers) {
    const { distro, prompt, cwd, permission, sessionId, model, token } = options;
    if (!isAbsolutePath(cwd)) throw new Error('The workspace directory is not valid.');
    if (sessionId && !isSafeToken(sessionId)) throw new Error('The session id is not valid.');
    if (model && !isSafeModel(model)) throw new Error('The model id is not valid.');
    if (!['smart', 'full', 'off'].includes(permission)) throw new Error('The permission mode is not valid.');

    const script = buildExecScript({
      cwdB64: toBase64(cwd),
      promptB64: toBase64(prompt),
      permission,
      sessionId,
      model,
    });

    return this.runStreaming(distro, script, { args: [token], tag: token, handlers, stream: true });
  }

  /**
   * @param {string} distro
   * @param {string} script
   * @param {{
   *   args?: string[],
   *   tag?: string,
   *   handlers: { onLog: (line: string) => void, onEvent?: (event: Record<string, unknown>) => void },
   *   stream?: boolean,
   * }} options
   * @returns {Promise<number>}
   */
  runStreaming(distro, script, options) {
    const { args = [], tag = '', handlers, stream = false } = options;
    return new Promise((resolve) => {
      let buffer = '';
      this.runner.runScript(distro, script, {
        args,
        tag,
        timeoutMs: RUN_TIMEOUT_MS,
        onStdout: (chunk) => {
          buffer += chunk;
          let index = buffer.indexOf('\n');
          while (index !== -1) {
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (line) this.handleLine(line, handlers, stream);
            index = buffer.indexOf('\n');
          }
        },
        onStderr: (chunk) => {
          for (const line of chunk.split(/\r?\n/)) {
            if (line.trim()) handlers.onLog(line.trim());
          }
        },
        onClose: (code) => resolve(code ?? -1),
      });
    });
  }

  /**
   * @param {string} line
   * @param {{ onLog: (line: string) => void, onEvent?: (event: Record<string, unknown>) => void }} handlers
   * @param {boolean} stream
   */
  handleLine(line, handlers, stream) {
    if (!stream) {
      handlers.onLog(line);
      return;
    }
    /** @type {unknown} */
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      handlers.onLog(line);
      return;
    }
    if (parsed && typeof parsed === 'object' && typeof (/** @type {any} */ (parsed).type) === 'string') {
      handlers.onEvent?.(/** @type {Record<string, unknown>} */ (parsed));
      return;
    }
    handlers.onLog(line);
  }

  /** @returns {Promise<Record<string, unknown>>} */
  async loadConversation() {
    try {
      const raw = await readFile(this.stateFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && Array.isArray(/** @type {any} */ (parsed).turns)) {
        return parsed;
      }
    } catch {
      /* no conversation yet */
    }
    return { id: 'current', cwd: '', sessionId: '', turns: [], updatedAt: 0 };
  }

  /**
   * @param {Record<string, unknown>} conversation
   * @returns {Promise<void>}
   */
  async saveConversation(conversation) {
    await mkdir(this.context.dataDir, { recursive: true });
    const temporary = `${this.stateFile}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(conversation), 'utf8');
    await rename(temporary, this.stateFile);
  }
}

// @ts-check

import { createServer } from 'node:http';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { readFile, mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import crypto from 'node:crypto';
import fs from 'node:fs';

const CACHE_ROOT = join(homedir(), 'Library', 'Caches', 'mcode-skydive-cu');
const SERVER_DIR = join(CACHE_ROOT, 'servers');
const CURSOR_FILE = join(CACHE_ROOT, 'agent-cursor.json');
const TARGET_FILE = join(CACHE_ROOT, 'agent-target.json');
const CHAT_PID_FILE = join(CACHE_ROOT, 'chat.pid');
const VOICE_APP = join(CACHE_ROOT, 'SkydiveVoice.app');
const VOICE_BUNDLE_ID = 'com.awsl.skydive-cu.voice';
const VOICE_EVENTS = join(CACHE_ROOT, 'miniapp-voice-events.jsonl');
const HALO_PID_FILE = join(CACHE_ROOT, 'halo.pid');
const ACTIVITY_FILE = join(CACHE_ROOT, 'ai-activity.json');
const LEASE_FILE = join(SERVER_DIR, String(process.pid));
const MAX_BODY = 8192;
const MAX_CHAT_BODY = 4000000;

function readJsonSync(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeJsonAtomicSync(file, obj) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// @ts-ignore - Host-injected context (see miniapp-creator runtime-api)
export async function start(context) {
  const pluginRoot = context.pluginRoot;
  const clientEntry = await readFile(join(pluginRoot, 'miniapp/client/index.html'));
  const nativeSource = join(pluginRoot, 'miniapp/node/native/cu.swift');
  const octopusSource = join(pluginRoot, 'miniapp/node/assets/octopus-sprite.webp');

  // Registering this Node runtime as a live plugin server keeps the floating capsule (and the AI cursor
  // overlay it draws) alive while the Mini App runs, even when no MCP server process holds a lease.
  try { fs.mkdirSync(SERVER_DIR, { recursive: true }); fs.writeFileSync(LEASE_FILE, String(Date.now())); } catch {}
  process.once('exit', () => { try { fs.unlinkSync(LEASE_FILE); } catch {} });

  let helperPath = '';
  /** @type {Promise<string> | null} */
  let helperCompiling = null;

  function ensureAssets() {
    try {
      const dst = join(CACHE_ROOT, 'octopus-sprite.webp');
      let need = true;
      try {
        const a = fs.statSync(octopusSource);
        const b = fs.statSync(dst);
        need = a.size !== b.size;
      } catch {}
      if (need) { fs.mkdirSync(CACHE_ROOT, { recursive: true }); fs.copyFileSync(octopusSource, dst); }
    } catch {}
  }

  /** @returns {Promise<string>} */
  function ensureHelper() {
    if (helperPath) return Promise.resolve(helperPath);
    if (helperCompiling) return helperCompiling;
    const pending = (async () => {
      if (process.platform !== 'darwin') throw new Error('skydive-cu supports macOS only');
      const src = await readFile(nativeSource, 'utf8');
      const hash = crypto.createHash('sha256').update(src).update(process.arch).digest('hex').slice(0, 12);
      const bin = join(CACHE_ROOT, `cu-${hash}`);
      if (fs.existsSync(bin)) { helperPath = bin; ensureAssets(); return bin; }
      await mkdir(CACHE_ROOT, { recursive: true });
      const tmp = `${bin}.${process.pid}.tmp`;
      await new Promise((resolve, reject) => {
        execFile('swiftc', ['-O', nativeSource, '-o', tmp], { timeout: 240000, maxBuffer: 8 * 1024 * 1024 }, (err) => {
          if (err) reject(new Error('failed to compile the native helper (Xcode Command Line Tools required)'));
          else resolve(undefined);
        });
      });
      try { fs.chmodSync(tmp, 0o755); } catch {}
      fs.renameSync(tmp, bin);
      helperPath = bin;
      ensureAssets();
      return bin;
    })();
    helperCompiling = pending;
    pending.then(() => { helperCompiling = null; }, () => { helperCompiling = null; });
    return pending;
  }

  function readPidFile(file) {
    try {
      const pid = Number(fs.readFileSync(file, 'utf8').trim());
      if (!Number.isInteger(pid) || pid <= 0) return 0;
      try { process.kill(pid, 0); return pid; } catch { return 0; }
    } catch { return 0; }
  }

  async function startHaloDaemon(bin) {
    try {
      const old = readPidFile(HALO_PID_FILE);
      if (old && old !== process.pid) {
        try { process.kill(old, 'SIGTERM'); } catch {}
        // Wait for the previous daemon to release halo.pid before spawning the new one.
        for (let i = 0; i < 15; i++) {
          await sleep(80);
          try { process.kill(old, 0); } catch { break; }
          if (i === 14) { try { process.kill(old, 'SIGKILL'); await sleep(80); } catch {} }
        }
      }
    } catch {}
    try {
      const child = spawn(bin, ['halo', '--daemon', '--owner', String(process.pid)], { detached: true, stdio: 'ignore', env: process.env });
      child.on('error', () => {});
      child.unref();
    } catch {}
  }

  try { fs.mkdirSync(CACHE_ROOT, { recursive: true }); fs.rmSync(VOICE_EVENTS, { force: true }); fs.rmSync(ACTIVITY_FILE, { force: true }); } catch {}

  // Warm up the cached helper in the background so the first page request stays fast.
  // The notch halo layer is part of this Mini App runtime only; the companion plugin is untouched.
  if (process.platform === 'darwin') ensureHelper().then((bin) => startHaloDaemon(bin)).catch(() => undefined);

  /**
   * @param {string} cmd
   * @param {string[]} [args]
   * @param {number} [timeout]
   */
  async function runHelper(cmd, args = [], timeout = 20000) {
    const bin = await ensureHelper();
    return new Promise((resolve, reject) => {
      execFile(bin, [cmd, ...args], { timeout, maxBuffer: 4 * 1024 * 1024, env: process.env }, (err, stdout, stderr) => {
        if (err) {
          const msg = String(stderr || '').trim().slice(0, 300) || (err.killed ? 'helper timed out' : 'helper failed');
          reject(new Error(msg));
          return;
        }
        const text = String(stdout || '').trim();
        if (!text) { resolve({ ok: true }); return; }
        try {
          const lines = text.split('\n').filter(Boolean);
          resolve(JSON.parse(lines[lines.length - 1]));
        } catch {
          reject(new Error('helper returned unreadable output'));
        }
      });
    });
  }

  async function chatStatus() {
    try {
      const r = await runHelper('chat', ['--status'], 8000);
      return { running: !!r.running, collapsed: !!r.collapsed, pid: Number(r.pid) || 0 };
    } catch {
      return { running: false, collapsed: false, pid: 0 };
    }
  }

  function daemonPid() {
    try {
      const pid = Number(fs.readFileSync(CHAT_PID_FILE, 'utf8').trim());
      if (!Number.isInteger(pid) || pid <= 0) return 0;
      try { process.kill(pid, 0); return pid; } catch { return 0; }
    } catch { return 0; }
  }

  async function ensureDaemon() {
    const st = await chatStatus();
    if (st.running) return st;
    const bin = await ensureHelper();
    const child = spawn(bin, ['chat', '--daemon'], { detached: true, stdio: 'ignore', env: process.env });
    child.unref();
    for (let i = 0; i < 30; i++) {
      await sleep(120);
      const s2 = await chatStatus();
      if (s2.running) return s2;
    }
    throw new Error('floating capsule did not start');
  }

  // Durable action log in the Host-provided dataDir.
  const actionsFile = join(context.dataDir, 'actions.json');
  await mkdir(context.dataDir, { recursive: true }).catch(() => undefined);
  /** @type {Array<{ts:number,action:string,label:string,ok:boolean,detail:string}>} */
  let actionLog = [];
  try {
    const j = JSON.parse(await readFile(actionsFile, 'utf8'));
    if (Array.isArray(j)) actionLog = j.slice(0, 20);
  } catch {}
  let writeChain = Promise.resolve();
  function logAction(action, label, ok, detail) {
    const entry = { ts: Date.now(), action, label: String(label), ok: !!ok, detail: String(detail || '').slice(0, 160) };
    actionLog = [entry, ...actionLog].slice(0, 20);
    writeChain = writeChain.then(async () => {
      const tmp = `${actionsFile}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(actionLog));
      await rename(tmp, actionsFile);
    }).catch(() => undefined);
    return writeChain;
  }

  // Saved projects and their AI chat transcripts in the Host-provided dataDir (projects.json).
  const legacyChatFile = join(context.dataDir, 'chat.json');
  const projectsFile = join(context.dataDir, 'projects.json');
  const MAX_CHAT_MESSAGES = 80;
  const MAX_CHAT_TEXT = 20000;
  const MAX_PROJECTS = 20;
  const MAX_PROJECT_TITLE = 80;
  const MAX_STORED_CHARS = 3000000;
  /** @type {{ activeId: string, projects: Array<any> }} */
  let projectsState = { activeId: '', projects: [] };

  function sanitizeProjectId(value) {
    return typeof value === 'string' ? value.trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) : '';
  }

  function sanitizeSessionId(value) {
    return typeof value === 'string' ? value.trim().replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 128) : '';
  }

  /** @param {unknown} value */
  function sanitizeModel(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = /** @type {Record<string, unknown>} */ (value);
    const providerId = typeof raw.providerId === 'string' ? raw.providerId.trim().slice(0, 120) : '';
    const modelId = typeof raw.modelId === 'string' ? raw.modelId.trim().slice(0, 120) : '';
    if (!providerId || !modelId) return null;
    /** @type {Record<string, unknown>} */
    const out = { providerId, modelId };
    if (typeof raw.variant === 'string') out.variant = raw.variant.slice(0, 40);
    const thinking = raw.thinking;
    if (thinking && typeof thinking === 'object' && !Array.isArray(thinking)) {
      const effort = /** @type {Record<string, unknown>} */ (thinking).effort;
      if (typeof effort === 'string' && effort.trim()) out.thinking = { effort: effort.trim().slice(0, 40) };
    }
    return out;
  }

  /** @param {unknown} input */
  function sanitizeChatMessages(input) {
    if (!Array.isArray(input)) return [];
    /** @type {Array<Record<string, unknown>>} */
    const out = [];
    for (const raw of input) {
      if (!raw || typeof raw !== 'object') continue;
      const item = /** @type {Record<string, unknown>} */ (raw);
      const role = item.role;
      if (role === 'user' || role === 'assistant') {
        if (typeof item.text !== 'string') continue;
        const text = item.text.slice(0, MAX_CHAT_TEXT);
        if (!text.trim()) continue;
        if (role === 'user') { out.push({ role: 'user', text }); continue; }
        let status = typeof item.status === 'string' ? item.status : 'done';
        if (status === 'streaming') status = 'interrupted';
        if (status !== 'error' && status !== 'aborted' && status !== 'interrupted' && status !== 'done') status = 'done';
        out.push({ role: 'assistant', text, status });
      } else if (role === 'tools') {
        if (!Array.isArray(item.names)) continue;
        /** @type {string[]} */
        const names = [];
        for (const n of item.names) {
          if (typeof n !== 'string') continue;
          const name = n.trim().slice(0, 80);
          if (name && !names.includes(name)) names.push(name);
          if (names.length >= 20) break;
        }
        if (names.length) out.push({ role: 'tools', names });
      }
    }
    return out.length > MAX_CHAT_MESSAGES ? out.slice(out.length - MAX_CHAT_MESSAGES) : out;
  }

  /**
   * @param {unknown} raw
   * @param {number} fallbackNow
   */
  function sanitizeProject(raw, fallbackNow) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const item = /** @type {Record<string, unknown>} */ (raw);
    const id = sanitizeProjectId(item.id);
    if (!id) return null;
    let title = typeof item.title === 'string' ? item.title.replace(/\s+/g, ' ').trim().slice(0, MAX_PROJECT_TITLE) : '';
    if (!title) title = '未命名项目';
    const created = Number(item.createdAt);
    const updated = Number(item.updatedAt);
    const createdAt = Number.isFinite(created) && created > 0 ? created : fallbackNow;
    const updatedAt = Number.isFinite(updated) && updated > 0 ? updated : createdAt;
    return {
      id,
      title,
      sessionId: sanitizeSessionId(item.sessionId),
      model: sanitizeModel(item.model),
      createdAt,
      updatedAt,
      messages: sanitizeChatMessages(item.messages),
    };
  }

  /** @param {unknown} input */
  function sanitizeProjectsState(input) {
    const now = Date.now();
    const src = input && typeof input === 'object' && !Array.isArray(input) ? /** @type {Record<string, unknown>} */ (input) : {};
    const seen = new Set();
    /** @type {Array<any>} */
    let list = [];
    if (Array.isArray(src.projects)) {
      for (const raw of src.projects) {
        const project = sanitizeProject(raw, now);
        if (!project || seen.has(project.id)) continue;
        seen.add(project.id);
        list.push(project);
      }
    }
    let activeId = sanitizeProjectId(src.activeId);
    if (list.length > MAX_PROJECTS) {
      const active = list.find((p) => p.id === activeId);
      const others = list
        .filter((p) => p !== active)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_PROJECTS - (active ? 1 : 0));
      const keep = new Set(others.map((p) => p.id));
      if (active) keep.add(active.id);
      list = list.filter((p) => keep.has(p.id));
    }
    if (!list.some((p) => p.id === activeId)) activeId = list.length ? list[0].id : '';
    // Keep the stored document bounded: trim the oldest messages first, then the oldest inactive projects.
    let guard = 0;
    while (JSON.stringify({ activeId, projects: list }).length > MAX_STORED_CHARS && guard < 20000) {
      guard += 1;
      let target = null;
      for (const p of list) {
        if (!p.messages.length) continue;
        if (!target || p.updatedAt < target.updatedAt) target = p;
      }
      if (target) { target.messages.shift(); continue; }
      const inactive = list.filter((p) => p.id !== activeId).sort((a, b) => a.updatedAt - b.updatedAt)[0];
      if (inactive) { list = list.filter((p) => p !== inactive); continue; }
      break;
    }
    return { activeId, projects: list };
  }

  let chatChain = Promise.resolve();
  /** @param {{ activeId: string, projects: Array<any> }} next */
  function saveProjects(next) {
    projectsState = next;
    const snapshot = JSON.stringify(projectsState);
    chatChain = chatChain.then(async () => {
      const tmp = `${projectsFile}.${process.pid}.tmp`;
      await writeFile(tmp, snapshot);
      await rename(tmp, projectsFile);
    }).catch(() => undefined);
    return chatChain;
  }

  let needMigration = false;
  try {
    const saved = JSON.parse(await readFile(projectsFile, 'utf8'));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      projectsState = sanitizeProjectsState(saved);
    } else {
      needMigration = true;
    }
  } catch {
    needMigration = true;
  }
  if (needMigration) {
    // First run after 2.3.x: import the old single-chat file once if it holds a conversation.
    try {
      const legacy = JSON.parse(await readFile(legacyChatFile, 'utf8'));
      if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
        const sessionId = sanitizeSessionId(legacy.sessionId);
        const messages = sanitizeChatMessages(legacy.messages);
        if (sessionId || messages.length) {
          const stamp = Date.now();
          const id = 'p_' + stamp.toString(36);
          const firstUser = messages.find((m) => m.role === 'user');
          const title = firstUser ? String(firstUser.text).replace(/\s+/g, ' ').trim().slice(0, 24) || '项目' : '项目';
          const project = sanitizeProject({ id, title, sessionId, model: null, createdAt: stamp, updatedAt: stamp, messages }, stamp);
          if (project) {
            projectsState = sanitizeProjectsState({ activeId: id, projects: [project] });
            await saveProjects(projectsState);
          }
        }
      }
    } catch {}
  }

  async function collectState() {
    const [doc, chat] = await Promise.all([
      runHelper('doctor', [], 12000).catch(() => null),
      runHelper('chat', ['--status'], 8000).catch(() => null),
    ]);
    const cursor = readJsonSync(CURSOR_FILE);
    const target = readJsonSync(TARGET_FILE);
    const now = Date.now();
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    return {
      ok: true,
      engine: doc ? {
        version: String(doc.version || ''),
        accessibility: !!doc.accessibility,
        screenRecording: !!doc.screen_recording,
        locked: !!doc.locked,
        screens: Array.isArray(doc.screens)
          ? doc.screens.map((s) => ({ index: num(s.index), x: num(s.x), y: num(s.y), width: num(s.width), height: num(s.height), main: !!s.main }))
          : [],
      } : null,
      frontmost: doc && doc.frontmost ? { name: String(doc.frontmost.name || ''), pid: num(doc.frontmost.pid) } : null,
      capsule: { running: !!(chat && chat.running), collapsed: !!(chat && chat.collapsed), pid: num(chat && chat.pid) },
      cursor: cursor && Number.isFinite(Number(cursor.ts))
        ? { x: num(cursor.x), y: num(cursor.y), kind: String(cursor.kind || 'move'), ts: num(cursor.ts), pid: num(cursor.pid), ageMs: Math.max(0, now - num(cursor.ts) * 1000) }
        : null,
      target: target && Number.isFinite(Number(target.ts)) ? { pid: num(target.pid), ts: num(target.ts), ageMs: Math.max(0, now - num(target.ts) * 1000) } : null,
      actions: actionLog,
      hotkey: '⌥⌘S',
    };
  }

  /** @type {any} */
  let stateCache = null;
  let stateAt = 0;
  async function getState(force) {
    const now = Date.now();
    if (!force && stateCache && now - stateAt < 400) return stateCache;
    stateCache = await collectState();
    stateAt = Date.now();
    return stateCache;
  }

  const LABELS = { expand: '展开小窗', collapse: '收起小窗', restart: '重启浮窗' };

  async function doCapsule(action) {
    if (action === 'expand') {
      const st = await ensureDaemon();
      if (st.collapsed) await runHelper('chat', ['--expand'], 8000).catch(() => undefined);
      return { ok: true, message: '小窗已展开' };
    }
    if (action === 'collapse') {
      const st = await chatStatus();
      if (!st.running) return { ok: true, message: '小窗尚未运行，无需收起' };
      await runHelper('chat', ['--close'], 8000);
      return { ok: true, message: '小窗已收起为顶部小圆球，进程继续运行' };
    }
    if (action === 'restart') {
      const pid = daemonPid();
      if (pid) {
        try { process.kill(pid, 'SIGTERM'); } catch {}
        for (let i = 0; i < 25; i++) {
          await sleep(100);
          try { process.kill(pid, 0); } catch { break; }
        }
      }
      await ensureDaemon();
      await runHelper('chat', ['--expand'], 8000).catch(() => undefined);
      return { ok: true, message: '浮窗已重启并展开' };
    }
    throw new Error('invalid action');
  }

  async function demoCursor() {
    const st = await ensureDaemon();
    if (st.collapsed) await runHelper('chat', ['--expand'], 8000).catch(() => undefined);
    const doc = await runHelper('doctor', [], 10000).catch(() => null);
    const screens = doc && Array.isArray(doc.screens) ? doc.screens : [];
    const s = screens.find((x) => x && x.main) || screens[0];
    const x = s ? Number(s.x) + Number(s.width) / 2 : 735;
    const y = s ? Number(s.y) + Number(s.height) / 2 : 478;
    await mkdir(CACHE_ROOT, { recursive: true });
    writeJsonAtomicSync(CURSOR_FILE, { x, y, kind: 'click', ts: Date.now() / 1000, pid: 0 });
    return { ok: true, message: `已在屏幕 (${Math.round(x)}, ${Math.round(y)}) 闪现 AI 光标` };
  }

  // ---------- instant voice input (Mini App page only; never auto-started, plugin chats never use it) ----------
  let voice = { active: false, listening: false, stage: '', text: '', final: false, cancelled: false, error: '', authWhat: '', startedAt: 0, lastPollAt: 0 };
  let voiceWatchTimer = 0;

  function voiceState() {
    return {
      ok: true,
      active: voice.active,
      listening: voice.listening,
      stage: voice.stage,
      authWhat: voice.authWhat,
      text: voice.text,
      final: voice.final,
      cancelled: voice.cancelled,
      error: voice.error,
    };
  }

  function voiceReset() {
    if (voiceWatchTimer) { clearInterval(voiceWatchTimer); voiceWatchTimer = 0; }
    voice = { active: false, listening: false, stage: '', text: '', final: false, cancelled: false, error: '', authWhat: '', startedAt: 0, lastPollAt: 0 };
  }

  function buildVoiceApp(bin) {
    try {
      const contents = join(VOICE_APP, 'Contents');
      const exeDst = join(contents, 'MacOS', 'SkydiveVoice');
      const plistPath = join(contents, 'Info.plist');
      if (!fs.existsSync(exeDst)) {
        fs.mkdirSync(join(contents, 'MacOS'), { recursive: true });
        fs.copyFileSync(bin, exeDst);
        try { fs.chmodSync(exeDst, 0o755); } catch {}
      }
      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>CFBundleExecutable</key><string>SkydiveVoice</string>
  <key>CFBundleIdentifier</key><string>${VOICE_BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Skydive 语音</string>
  <key>CFBundleDisplayName</key><string>Skydive 语音</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>2.7.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>用于在轻应用里即时语音输入，把你说的话转成文字填入输入框。</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>用于把你说的话识别成文字填入轻应用的对话框。</string>
</dict>
</plist>
`;
      let oldPlist = '';
      try { oldPlist = fs.readFileSync(plistPath, 'utf8'); } catch {}
      const changed = oldPlist !== plist;
      if (changed) fs.writeFileSync(plistPath, plist);
      try { if (!fs.existsSync(join(contents, 'PkgInfo'))) fs.writeFileSync(join(contents, 'PkgInfo'), 'APPL????'); } catch {}
      // Ad-hoc signatures must bind the final Info.plist (usage descriptions) or macOS refuses TCC prompts.
      let valid = false;
      try { execFileSync('/usr/bin/codesign', ['--verify', '--strict', VOICE_APP], { stdio: 'ignore', timeout: 10000 }); valid = true; } catch {}
      if (!valid || changed) {
        execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', VOICE_BUNDLE_ID, VOICE_APP], { stdio: 'ignore', timeout: 20000 });
      }
      return fs.existsSync(exeDst);
    } catch {
      return false;
    }
  }

  function voicePids() {
    try {
      const out = execFileSync('/usr/bin/pgrep', ['-f', VOICE_EVENTS], { encoding: 'utf8', timeout: 3000 });
      return out.split(/\s+/).map((s) => parseInt(s, 10)).filter((n) => Number.isInteger(n) && n > 0);
    } catch {
      return [];
    }
  }

  function killVoice() {
    for (const pid of voicePids()) { try { process.kill(pid, 'SIGTERM'); } catch {} }
    try { fs.rmSync(VOICE_EVENTS, { force: true }); } catch {}
  }

  function readVoiceEvents() {
    let raw = '';
    try { raw = fs.readFileSync(VOICE_EVENTS, 'utf8'); } catch { return; }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let ev = null;
      try { ev = JSON.parse(line); } catch { continue; }
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'authorizing') {
        voice.stage = 'authorizing';
        voice.authWhat = typeof ev.what === 'string' ? ev.what : '';
      } else if (ev.type === 'listening') {
        voice.listening = true;
        voice.stage = 'listening';
      } else if (ev.type === 'partial') {
        voice.text = typeof ev.text === 'string' ? ev.text : '';
      } else if (ev.type === 'final') {
        voice.text = typeof ev.text === 'string' ? ev.text : voice.text;
        voice.final = true;
        voice.active = false;
        voice.listening = false;
        voice.stage = 'final';
      } else if (ev.type === 'error') {
        voice.error = typeof ev.message === 'string' && ev.message ? ev.message : '语音识别失败';
        voice.active = false;
        voice.listening = false;
        voice.stage = 'error';
      } else if (ev.type === 'cancelled') {
        voice.cancelled = true;
        voice.active = false;
        voice.listening = false;
        voice.stage = 'cancelled';
      }
    }
  }

  function refreshVoice() {
    if (!voice.startedAt) return;
    readVoiceEvents();
    if (voice.active && Date.now() - voice.startedAt > 90000) {
      killVoice();
      voice.active = false;
      voice.listening = false;
      voice.stage = 'error';
      voice.error = '语音输入超时，请重试';
    }
  }

  async function startVoiceSession() {
    voiceReset();
    killVoice();
    const bin = await ensureHelper();
    if (!buildVoiceApp(bin)) return { ok: false, message: '语音组件不可用，请确认已安装 Xcode 命令行工具' };
    try { fs.rmSync(VOICE_EVENTS, { force: true }); } catch {}
    voice = { active: true, listening: false, stage: 'starting', text: '', final: false, cancelled: false, error: '', authWhat: '', startedAt: Date.now(), lastPollAt: Date.now() };
    try {
      const child = spawn('/usr/bin/open', ['-n', VOICE_APP, '--args', 'voice', '--out', VOICE_EVENTS, '--lang', 'zh-CN', '--max', '25'], { stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } catch {
      voice.active = false;
      voice.error = '无法启动语音组件';
    }
    if (voiceWatchTimer) clearInterval(voiceWatchTimer);
    voiceWatchTimer = setInterval(() => {
      if (!voice.active) return;
      refreshVoice();
      if (voice.active && Date.now() - voice.lastPollAt > 8000) {
        killVoice();
        voice.active = false;
        voice.listening = false;
        voice.stage = 'cancelled';
        voice.cancelled = true;
      }
    }, 1000);
    return { ok: true };
  }

  function cancelVoiceSession() {
    killVoice();
    if (voice.active) {
      voice.active = false;
      voice.listening = false;
      voice.stage = 'cancelled';
      voice.cancelled = true;
    }
    if (voiceWatchTimer) { clearInterval(voiceWatchTimer); voiceWatchTimer = 0; }
    return { ok: true };
  }

  function sendJson(res, code, obj) {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(obj));
  }

  function readBody(req, limit = MAX_BODY) {
    return new Promise((resolve, reject) => {
      let size = 0;
      let tooLarge = false;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) { tooLarge = true; chunks.length = 0; return; }
        if (!tooLarge) chunks.push(c);
      });
      req.on('end', () => {
        if (tooLarge) { reject(new Error('body too large')); return; }
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve(text ? JSON.parse(text) : {});
        } catch {
          reject(new Error('bad json'));
        }
      });
      req.on('error', reject);
    });
  }

  const sockets = new Set();
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://miniapp.local');
      if (req.method === 'GET' && (url.pathname === '/console' || url.pathname === '/')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(clientEntry);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        const force = url.searchParams.get('refresh') === '1';
        sendJson(res, 200, await getState(force));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/capsule') {
        let body = {};
        try { body = await readBody(req); } catch { sendJson(res, 400, { ok: false, error: 'bad_request' }); return; }
        const action = body && typeof body.action === 'string' ? body.action : '';
        if (!(action in LABELS)) { sendJson(res, 400, { ok: false, error: 'invalid_action' }); return; }
        try {
          const r = await doCapsule(action);
          await logAction(action, LABELS[action], true, r.message);
          stateAt = 0;
          sendJson(res, 200, r);
        } catch (e) {
          const msg = e && e.message ? String(e.message).slice(0, 120) : '操作失败';
          await logAction(action, LABELS[action], false, msg);
          sendJson(res, 200, { ok: false, error: 'action_failed', message: '操作失败，请稍后重试' });
        }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/cursor-test') {
        try {
          const r = await demoCursor();
          await logAction('cursor-test', '测试 AI 光标', true, r.message);
          sendJson(res, 200, r);
        } catch (e) {
          await logAction('cursor-test', '测试 AI 光标', false, '操作失败');
          sendJson(res, 200, { ok: false, error: 'action_failed', message: '测试失败：请确认原生引擎可用' });
        }
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/chat') {
        sendJson(res, 200, { ok: true, activeId: projectsState.activeId, projects: projectsState.projects });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/chat') {
        let body = null;
        try { body = await readBody(req, MAX_CHAT_BODY); } catch { sendJson(res, 400, { ok: false, error: 'bad_request' }); return; }
        if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.projects)) {
          sendJson(res, 400, { ok: false, error: 'bad_request' });
          return;
        }
        const next = sanitizeProjectsState(body);
        await saveProjects(next);
        sendJson(res, 200, { ok: true, activeId: next.activeId, saved: next.projects.length });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/voice') {
        if (voice.active) voice.lastPollAt = Date.now();
        refreshVoice();
        sendJson(res, 200, voiceState());
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/voice') {
        let body = {};
        try { body = await readBody(req); } catch { sendJson(res, 400, { ok: false, error: 'bad_request' }); return; }
        const action = body && typeof body.action === 'string' ? body.action : '';
        if (action === 'start') {
          try {
            const r = await startVoiceSession();
            if (!r.ok) { sendJson(res, 200, r); return; }
            sendJson(res, 200, Object.assign({ ok: true }, voiceState()));
          } catch {
            sendJson(res, 200, { ok: false, message: '语音服务启动失败，请稍后重试' });
          }
          return;
        }
        if (action === 'cancel') {
          cancelVoiceSession();
          sendJson(res, 200, Object.assign({ ok: true }, voiceState()));
          return;
        }
        sendJson(res, 400, { ok: false, error: 'invalid_action' });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/activity') {
        let body = {};
        try { body = await readBody(req); } catch { sendJson(res, 400, { ok: false, error: 'bad_request' }); return; }
        const hold = Math.max(0.8, Math.min(15, Number(body && body.hold) || 4));
        try {
          fs.mkdirSync(CACHE_ROOT, { recursive: true });
          writeJsonAtomicSync(ACTIVITY_FILE, { ts: Date.now() / 1000, hold });
        } catch {}
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch {
      sendJson(res, 500, { ok: false, error: 'internal_error' });
    }
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

  await new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
  context.logger?.info?.('skydive-cu.console.listening');

  let disposal = null;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = (async () => {
      try { fs.unlinkSync(LEASE_FILE); } catch {}
      try { cancelVoiceSession(); voiceReset(); } catch {}
      try { fs.rmSync(VOICE_EVENTS, { force: true }); fs.rmSync(ACTIVITY_FILE, { force: true }); } catch {}
      for (const s of sockets) { try { s.destroy(); } catch {} }
      sockets.clear();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    })();
    return disposal;
  };
  const onAbort = () => { void dispose().catch(() => undefined); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

import { readFile, writeFile, rename, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, dirname, resolve, extname, basename, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { inflateRawSync as zlibInflateRawSync } from 'node:zlib';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.css': 'text/css; charset=utf-8', '.br': 'application/brotli', '.woff2': 'font/woff2', '.ttc': 'font/collection', '.ttf': 'font/ttf',
};

export async function start(context) {
  const { dataDir, pluginRoot, logger } = context;
  const clientRoot = join(pluginRoot, 'miniapp/client');
  const docsDir = join(dataDir, 'docs');
  const versionsDir = join(dataDir, 'versions');
  const stateFile = join(dataDir, 'state.json');
  await mkdir(docsDir, { recursive: true });
  await mkdir(versionsDir, { recursive: true });

  // ---------- durable state (atomic writes) ----------
  async function writeJson(file, value) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    await writeFile(tmp, JSON.stringify(value));
    await rename(tmp, file);
  }
  async function readJson(file, fallback) {
    try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
  }
  const state = await readJson(stateFile, { path: null, name: null, saveDir: null });

  // ---------- versions (keep newest 20) ----------
  const MAX_VERSIONS = 20;
  async function listVersions() {
    const files = (await readdir(versionsDir)).filter((f) => f.endsWith('.json'));
    const out = [];
    for (const f of files) {
      try { out.push(JSON.parse(await readFile(join(versionsDir, f), 'utf8'))); } catch {}
    }
    out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return out;
  }
  async function pruneVersions() {
    const all = await listVersions();
    for (const v of all.slice(MAX_VERSIONS)) {
      await unlink(join(versionsDir, v.id + '.json')).catch(() => {});
      await unlink(join(versionsDir, v.id + '.docx')).catch(() => {});
    }
  }
  async function saveVersion(bytes, label) {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    await writeFile(join(versionsDir, id + '.docx'), bytes);
    await writeJson(join(versionsDir, id + '.json'), { id, label, createdAt, size: bytes.length });
    await pruneVersions();
    return { id, label, createdAt };
  }

  // ---------- helpers ----------
  function send(res, code, body, type = 'application/json; charset=utf-8') {
    res.writeHead(code, { 'content-type': type });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  }
  async function readBody(req) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    return raw ? JSON.parse(raw) : {};
  }
  const toBytes = (arr) => Uint8Array.from(arr ?? []);
  const safeName = (name) => basename(String(name ?? '')).replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '') || 'document.docx';

  // ---------- DOCX text preview ----------
  // A small, dependency-free reader: locate word/document.xml in the zip, inflate it, and keep only paragraph text.
  async function docxTextPreview(buf) {
    try {
      // Central directory scan
      let eocd = -1;
      for (let i = buf.length - 22; i >= 0; i--) { if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } }
      if (eocd < 0) return '';
      const count = buf.readUInt16LE(eocd + 10);
      let off = buf.readUInt32LE(eocd + 16);
      for (let n = 0; n < count; n++) {
        if (buf.readUInt32LE(off) !== 0x02014b50) break;
        const method = buf.readUInt16LE(off + 10);
        const csize = buf.readUInt32LE(off + 20);
        const nlen = buf.readUInt16LE(off + 28), elen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
        const lho = buf.readUInt32LE(off + 42);
        const name = buf.toString('utf8', off + 46, off + 46 + nlen);
        if (name === 'word/document.xml') {
          const nl = buf.readUInt16LE(lho + 26), el = buf.readUInt16LE(lho + 28);
          const start = lho + 30 + nl + el;
          const data = buf.subarray(start, start + csize);
          const xml = method === 0 ? data.toString('utf8') : zlibInflate(data);
          return xmlToText(xml);
        }
        off += 46 + nlen + elen + clen;
      }
    } catch {}
    return '';
  }
  function zlibInflate(data) {
    return zlibInflateRawSync(data);
  }
  function xmlToText(xml) {
    const out = [];
    // Walk the body in order: paragraphs outside tables, and tables rendered row by row.
    const body = (/<w:body>([\s\S]*)<\/w:body>/.exec(xml) || [])[1] || xml;
    const tokenRe = /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[\s>][\s\S]*?<\/w:p>|<w:p\/>/g;
    let m;
    while ((m = tokenRe.exec(body))) {
      if (m[0].startsWith('<w:tbl>')) {
        const rows = [];
        const trRe = /<w:tr[\s>][\s\S]*?<\/w:tr>/g;
        let tr;
        while ((tr = trRe.exec(m[0]))) {
          const cells = [];
          const tcRe = /<w:tc>[\s\S]*?<\/w:tc>/g;
          let tc;
          while ((tc = tcRe.exec(tr[0]))) {
            const cellParas = [];
            const pRe = /<w:p[\s>][\s\S]*?<\/w:p>|<w:p\/>/g;
            let p;
            while ((p = pRe.exec(tc[0]))) { const t = paraToText(p[0]); if (t) cellParas.push(t); }
            cells.push(cellParas.join(' / '));
          }
          rows.push('| ' + cells.join(' | ') + ' |');
        }
        out.push('[表格]'); out.push(...rows);
      } else {
        const line = paraToText(m[0]);
        if (line) out.push(line);
      }
    }
    return out.join('\n');
  }
  // One paragraph -> text with light formatting marks, so a bold/size/colour change is visible in a version diff.
  function paraToText(pXml) {
    const style = (/<w:pStyle\s+w:val="([^"]+)"/.exec(pXml) || [])[1] || '';
    const styleMark = /^Heading(\d)$/i.exec(style) ? '#'.repeat(Number(RegExp.$1)) + ' ' : /^Title$/i.exec(style) ? '# ' : /^ListParagraph$/i.exec(style) ? '- ' : '';
    // Collect runs as { text, marks } and merge neighbours that carry the same marks.
    const runs = [];
    if (/<w:drawing|<w:pict/.test(pXml)) runs.push({ text: '[图片]', key: '' });
    const runRe = /<w:r[\s>][\s\S]*?<\/w:r>|<w:tab\/>|<w:br\/>/g;
    let r;
    while ((r = runRe.exec(pXml))) {
      const chunk = r[0];
      if (chunk.startsWith('<w:tab')) { runs.push({ text: '\t', marks: '' }); continue; }
      if (chunk.startsWith('<w:br')) { runs.push({ text: '\n', marks: '' }); continue; }
      const texts = [];
      const tr = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
      let t;
      while ((t = tr.exec(chunk))) texts.push(t[1]);
      const text = texts.join('').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
      if (!text) continue;
      const rpr = (/<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(chunk) || [])[1] || '';
      const marks = [];
      if (/<w:b\b(?![^>]*w:val="(0|false)")/.test(rpr)) marks.push('B');
      if (/<w:i\b(?![^>]*w:val="(0|false)")/.test(rpr)) marks.push('I');
      if (/<w:u\b/.test(rpr)) marks.push('U');
      if (/<w:strike\b|<w:dstrike\b/.test(rpr)) marks.push('S');
      const sz = /<w:sz\s+w:val="(\d+)"/.exec(rpr);
      if (sz) marks.push('size:' + (Number(sz[1]) / 2));
      const col = /<w:color\s+w:val="([0-9A-Fa-f]{6})"/.exec(rpr);
      if (col && col[1].toUpperCase() !== 'AUTO') marks.push('color:' + col[1].toUpperCase());
      const hl = /<w:highlight\s+w:val="([a-zA-Z]+)"/.exec(rpr);
      if (hl && hl[1] !== 'none') marks.push('hl:' + hl[1]);
      const key = marks.join('|');
      const last = runs[runs.length - 1];
      if (last && last.key === key) last.text += text; else runs.push({ text, key });
    }
    // Render each merged run with readable marks.
    const out = runs.map((run) => {
      const m = run.key ? run.key.split('|') : [];
      let t = run.text;
      const tags = [];
      if (m.includes('B')) tags.push('加粗');
      if (m.includes('I')) tags.push('斜体');
      if (m.includes('U')) tags.push('下划线');
      if (m.includes('S')) tags.push('删除线');
      const size = m.find((x) => x.startsWith('size:'));
      if (size) tags.push(size.slice(5) + '磅');
      const color = m.find((x) => x.startsWith('color:'));
      if (color) tags.push('颜色' + color.slice(6));
      const hl = m.find((x) => x.startsWith('hl:'));
      if (hl) tags.push('高亮' + hl.slice(3));
      return tags.length ? '〔' + tags.join('·') + '〕' + t : t;
    });
    return (styleMark + out.join('')).trim();
  }



  // ---------- AI ----------
  // The Agent returns a structured edit plan. We never let it touch the file directly:
  // the plan is validated against the selection scope, then applied with tracked changes.
  const PLAN_SCHEMA_KEYS = ['anchorId', 'find', 'replace'];
  function validatePlan(plan, { anchorId, selectedText }) {
    if (!plan || typeof plan !== 'object') throw new Error('AI 返回的修改计划为空');
    const op = plan.op || 'replace';
    if (plan.anchorId !== anchorId) throw new Error('AI 试图修改选区之外的段落，已拒绝');
    const norm = (x) => String(x ?? '').replace(/\s+/g, '');
    const sel = norm(selectedText);
    const needFind = () => { if (typeof plan.find !== 'string' || !sel.includes(norm(plan.find))) throw new Error('AI 要修改的文字不在选中内容中，已拒绝'); };
    if (op === 'replace') { needFind(); if (typeof plan.replace !== 'string') throw new Error('AI 返回的修改计划缺少字段：replace'); }
    else if (['bold', 'italic', 'underline', 'strike'].includes(op)) { needFind(); }
    else if (op === 'fontSize') { needFind(); const n = Number(plan.fontSizePts); if (!(n >= 6 && n <= 96)) throw new Error('AI 返回的字号不合法'); }
    else if (op === 'color') { needFind(); if (!/^#[0-9a-fA-F]{6}$/.test(String(plan.color || ''))) throw new Error('AI 返回的颜色不合法'); }
    else if (op === 'highlight') { needFind(); if (!/^[a-zA-Z]{3,20}$/.test(String(plan.color || ''))) throw new Error('AI 返回的高亮颜色不合法'); }
    else if (op === 'style') { if (!/^[A-Za-z][A-Za-z0-9 ]{0,40}$/.test(String(plan.styleId || ''))) throw new Error('AI 返回的样式名不合法'); }
    else if (op === 'list') { if (!['bullet', 'decimal', 'none'].includes(plan.listKind)) throw new Error('AI 返回的列表类型不合法'); }
    else throw new Error('不支持的修改类型：' + op);
    return plan;
  }

  // Chat mode: the AI picks the paragraph itself; it must be one of the paragraphs the page listed,
  // and the text it replaces must exist verbatim in that paragraph.
  function validatePlanAgainstOutline(plan, outline) {
    if (!plan || typeof plan !== 'object') throw new Error('AI 返回的修改计划为空');
    const op = plan.op || 'replace';
    const target = outline.find((it) => it && it.anchorId === plan.anchorId);
    const norm = (x) => String(x ?? '').replace(/\s+/g, '');
    const needTarget = () => { if (!target) throw new Error('AI 试图修改文档中不存在的段落，已拒绝'); };
    const needFind = (text) => { if (typeof plan.find !== 'string' || !norm(text).includes(norm(plan.find))) throw new Error('AI 要修改的文字不在目标段落中，已拒绝'); };
    // A cell plan must name a cell the page listed.
    const needCell = () => { if (typeof plan.cellAnchorId !== 'string' || !plan.cellAnchorId) throw new Error('AI 返回的修改计划缺少字段：cellAnchorId'); if (!outline.some((it) => it && it.cellAnchor === plan.cellAnchorId)) throw new Error('AI 试图修改文档中不存在的单元格，已拒绝'); };
    if (op === 'replace') { needTarget(); needFind(target.text); if (typeof plan.replace !== 'string') throw new Error('AI 返回的修改计划缺少字段：replace'); }
    else if (op === 'insert_after' || op === 'insert_before') { needTarget(); if (typeof plan.text !== 'string' || !plan.text.trim()) throw new Error('AI 返回的修改计划缺少字段：text'); }
    else if (op === 'delete') { needTarget(); }
    else if (op === 'move') { needTarget(); if (!outline.find((it) => it && it.anchorId === plan.targetAnchorId)) throw new Error('AI 试图把段落移到不存在的位置，已拒绝'); if (!['before', 'after'].includes(plan.position)) throw new Error('AI 返回的移动位置不合法'); }
    else if (op === 'merge') { const a = outline.find((it) => it && it.anchorId === plan.firstAnchorId), b = outline.find((it) => it && it.anchorId === plan.secondAnchorId); if (!a || !b) throw new Error('AI 试图合并不存在的段落，已拒绝'); }
    else if (op === 'style') { needTarget(); if (!/^[A-Za-z][A-Za-z0-9 ]{0,40}$/.test(String(plan.styleId || ''))) throw new Error('AI 返回的样式名不合法'); }
    else if (op === 'list') { needTarget(); if (!['bullet', 'decimal', 'none'].includes(plan.listKind)) throw new Error('AI 返回的列表类型不合法'); }
    else if (['bold', 'italic', 'underline', 'strike', 'fontSize', 'color', 'highlight'].includes(op)) {
      // The target is a paragraph (anchorId) or a table cell (cellAnchorId).
      if (plan.cellAnchorId) {
        // The outline lists one entry per paragraph inside a cell; check the plan against the paragraph it names.
        const para = outline.find((it) => it && it.cellAnchor === plan.cellAnchorId && it.anchorId === plan.anchorId);
        if (!para) throw new Error('AI 试图修改文档中不存在的单元格，已拒绝');
        plan.anchorId = para.anchorId;
        if (typeof plan.find !== 'string' || !norm(para.text).includes(norm(plan.find))) throw new Error('AI 要修改的文字不在目标单元格中，已拒绝');
      }
      else { needTarget(); needFind(target.text); }
    }
    else if (op === 'cell') { needCell(); if (typeof plan.text !== 'string') throw new Error('AI 返回的修改计划缺少字段：text'); }
    else if (['row_insert', 'row_delete', 'col_insert', 'col_delete'].includes(op)) { needCell(); if (plan.position && !['above', 'below', 'left', 'right'].includes(plan.position)) throw new Error('AI 返回的位置不合法'); if (op === 'row_insert' && plan.cells !== undefined && (!Array.isArray(plan.cells) || plan.cells.some((c) => typeof c !== 'string'))) throw new Error('AI 返回的单元格内容不合法'); }
    else if (op === 'header' || op === 'footer') { if (typeof plan.text !== 'string') throw new Error('AI 返回的修改计划缺少字段：text'); }
    else throw new Error('不支持的修改类型：' + op);
    return plan;
  }



  // Progress of the current Agent call, readable by the page while a request is running.
  let progress = { run: 0, stage: 'idle', detail: '', updatedAt: Date.now() };
  function setStage(stage, detail) { progress = { run: progress.run, stage, detail: detail || '', updatedAt: Date.now() }; }
  async function callAgent(text) {
    if (!context.agent?.run) throw new Error('当前宿主不支持 Agent 调用');
    setStage('thinking', 'AI 正在阅读文档并思考');
    const started = Date.now();
    // Report elapsed time while the Agent works, so the page always shows activity.
    const tick = setInterval(() => { setStage('thinking', 'AI 正在阅读文档并思考 · ' + Math.round((Date.now() - started) / 1000) + ' 秒'); }, 1000);
    try {
      const result = await context.agent.run({ text, onEvent: (ev) => {
        if (ev && typeof ev === 'object') {
          if (ev.type === 'text.delta' && typeof ev.text === 'string') setStage('working', 'AI：' + ev.text.slice(-80));
          else if (ev.type && String(ev.type).startsWith('tool.')) setStage('working', 'AI 正在使用工具：' + String(ev.type).slice(5));
        }
      } });
      if (result.status !== 'finished') throw new Error('Agent 未完成：' + (result.error?.message || result.status));
      setStage('done', '');
      return result.text || '';
    } finally { clearInterval(tick); }
  }
  function extractJson(text) {
    const t = String(text || '');
    // Try the whole text first, then the first balanced {...} or [...] block, then a sequence of {...} blocks.
    const candidates = [];
    const trimmed = t.trim().replace(/^```(?:json)?\s*/i, '').replace(/\```\s*$/, '').trim();
    candidates.push(trimmed);
    const blocks = [];
    let depth = 0, start = -1;
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (c === '{' || c === '[') { if (depth === 0) start = i; depth++; }
      else if (c === '}' || c === ']') { if (depth > 0) { depth--; if (depth === 0 && start >= 0) { blocks.push(t.slice(start, i + 1)); start = -1; } } }
    }
    candidates.push(...blocks);
    if (blocks.length > 1) candidates.push('[' + blocks.join(',') + ']');
    for (const c of candidates) {
      try { return JSON.parse(c); } catch {}
    }
    throw new Error('Agent 未返回有效的 JSON');
  }

  // ---------- routes ----------
  async function handleApi(req, res, url) {
    const body = await readBody(req);
    switch (url.pathname) {
      case '/api/progress': return send(res, 200, progress);
      case '/api/chat/get': return send(res, 200, { log: await readJson(join(dataDir, 'chat.json'), []) });
      case '/api/chat/set': {
        const log = Array.isArray(body.log) ? body.log.slice(-200) : [];
        await writeJson(join(dataDir, 'chat.json'), log);
        return send(res, 200, { ok: true });
      }
      case '/api/save-dir/get': return send(res, 200, { dir: state.saveDir || null });
      case '/api/save-dir/set': {
        const dir = String(body.dir || '');
        if (!dir) { state.saveDir = null; await writeJson(stateFile, state); return send(res, 200, { dir: null }); }
        const abs = resolve(dir);
        let ok = false;
        try { await mkdir(abs, { recursive: true }); ok = true; } catch {}
        if (!ok) return send(res, 400, { error: '无法使用这个目录' });
        state.saveDir = abs; await writeJson(stateFile, state);
        return send(res, 200, { dir: abs });
      }
      case '/api/state/get': return send(res, 200, state);
      case '/api/state/set': {
        state.path = body.path || null; state.name = body.name || null;
        await writeJson(stateFile, state); return send(res, 200, { ok: true });
      }
      case '/api/doc/open': {
        const p = resolve(String(body.path || ''));
        if (!existsSync(p)) return send(res, 404, { error: '文件不存在' });
        return send(res, 200, await readFile(p), 'application/octet-stream');
      }
      case '/api/doc/save': {
        const bytes = Buffer.from(toBytes(body.bytes));
        let target = body.path ? resolve(String(body.path)) : join(state.saveDir || docsDir, safeName(body.name));
        // Only write inside the user-chosen folder or the app's own docs folder.
        const root = state.saveDir || docsDir;
        if (!target.startsWith(root + sep) && target !== root) return send(res, 403, { error: '只能保存到选定的目录' });
        // Never replace an existing file silently: "save as" must be confirmed by the user first.
        if (existsSync(target) && !body.overwrite) return send(res, 409, { error: '同名文件已存在', code: 'exists', path: target });
        await mkdir(dirname(target), { recursive: true });
        const tmp = target + '.' + randomUUID() + '.tmp';
        await writeFile(tmp, bytes); await rename(tmp, target);
        return send(res, 200, { path: target, name: basename(target) });
      }
      case '/api/doc/open-with': {
        const p = resolve(String(body.path || ''));
        if (!existsSync(p)) return send(res, 404, { error: '文件不存在' });
        // Only files this app saved may be opened this way: the app's own folder or the user-chosen save folder.
        const allowedRoots = [docsDir, state.saveDir].filter(Boolean);
        if (!allowedRoots.some((root) => p.startsWith(root + sep) || p === root)) return send(res, 403, { error: '只能打开本应用保存的文档' });
        const platform = process.platform;
        const cmd = platform === 'darwin' ? 'open' : platform === 'win32' ? 'explorer' : 'xdg-open';
        const child = spawn(cmd, [p], { detached: true, stdio: 'ignore' });
        child.on('error', (e) => { logger?.error?.('docx_studio_open_failed', { message: String(e?.message || e) }); });
        child.unref();
        return send(res, 200, { ok: true });
      }
      case '/api/ai/summary': {
        const { documentName, outline } = body;
        const items = Array.isArray(outline) ? outline.slice(0, 400) : [];
        if (!items.length) return send(res, 200, { sections: [] });
        const prompt = [
          '你是一个文档摘要助手。下面是 Word 文档《' + documentName + '》的正文段落列表（按顺序，kind 为 h 表示标题）。',
          '请按标题划分章节，为每个章节写一段 2 到 3 句话的中文摘要。',
          '只输出一个 JSON 对象，不要输出任何其他内容：',
          '{"sections": [{"title": "<章节标题>", "summary": "<摘要>"}]}',
          '',
          ...items.map((it) => JSON.stringify({ kind: it.kind, text: it.text })),
        ].join('\n');
        const text = await callAgent(prompt);
        const parsed = extractJson(text);
        const sections = Array.isArray(parsed && parsed.sections) ? parsed.sections : [];
        return send(res, 200, { sections: sections.filter((x) => x && typeof x.summary === 'string').map((x) => ({ title: String(x.title || ''), summary: String(x.summary) })) });
      }
      case '/api/versions/clear': {
        for (const f of await readdir(versionsDir)) await unlink(join(versionsDir, f)).catch(() => {});
        return send(res, 200, { ok: true });
      }
      case '/api/versions/list': return send(res, 200, { versions: await listVersions() });
      case '/api/versions/save': {
        const v = await saveVersion(Buffer.from(toBytes(body.bytes)), String(body.label || '版本'));
        return send(res, 200, v);
      }
      case '/api/versions/preview': {
        const id = String(body.id || '');
        if (!/^[0-9a-f-]{36}$/.test(id)) return send(res, 400, { error: '无效的版本 ID' });
        const file = join(versionsDir, id + '.docx');
        if (!existsSync(file)) return send(res, 404, { error: '版本不存在' });
        const text = await docxTextPreview(await readFile(file));
        return send(res, 200, { text });
      }
      case '/api/versions/get': {
        const id = String(body.id || '');
        if (!/^[0-9a-f-]{36}$/.test(id)) return send(res, 400, { error: '无效的版本 ID' });
        const file = join(versionsDir, id + '.docx');
        if (!existsSync(file)) return send(res, 404, { error: '版本不存在' });
        return send(res, 200, await readFile(file), 'application/octet-stream');
      }
      case '/api/ai/prompt': {
        // Build the instruction for the Agent. The page runs the Agent (so it can stream progress) and posts the reply back for validation.
        const { selection, instruction, documentName, outline } = body;
        const scoped = !!(selection && selection.anchorId && selection.text);
        let prompt;
        if (scoped) {
          prompt = [
            '你是一个文档编辑助手。用户在 Word 文档《' + documentName + '》中选中了一段文字，并给出了修改要求。',
            '你只需要输出一个 JSON 对象，不要输出任何其他内容。',
            '',
            '选中内容：',
            selection.text,
            '',
            '选中内容之前的内容：',
            selection.before || '（无）',
            '',
            '选中内容之后的内容：',
            selection.after || '（无）',
            '',
            '修改要求：' + instruction,
            '',
            '可用的修改类型（op），anchorId 固定为 "' + selection.anchorId + '"：',
            '- replace：改写选中文字。{"op":"replace","anchorId":"...","find":"<选中内容中的原文>","replace":"<新文字>"}',
            '- bold / italic / underline / strike：设置或取消文字格式。{"op":"bold","anchorId":"...","find":"<选中内容中的原文>","value":true}',
            '- fontSize：设置字号（磅）。{"op":"fontSize","anchorId":"...","find":"<选中内容中的原文>","fontSizePts":16}',
            '- color：设置文字颜色（十六进制）。{"op":"color","anchorId":"...","find":"<选中内容中的原文>","color":"#C00000"}',
            '- highlight：设置高亮颜色。{"op":"highlight","anchorId":"...","find":"<选中内容中的原文>","color":"yellow"}',
            '- style：设置所在段落的样式（styleId 用 Heading1/Heading2/Heading3/Normal/Title）。{"op":"style","anchorId":"...","styleId":"Heading2"}',
            '- list：设置所在段落的列表类型（bullet/decimal/none）。{"op":"list","anchorId":"...","listKind":"bullet"}',
            '规则：find 必须是选中内容中连续出现的一段原文，一字不差；一次只输出一个操作；如果要求无法用这些操作完成，输出 {"error":"<原因>"}。',
          ].join('\n');
        } else {
          const items = Array.isArray(outline) ? outline.slice(0, 400) : [];
          prompt = [
            '你是 Docx Studio 里的文档助手，运行在 Word 文档《' + documentName + '》旁边。用户没有选中文字，直接给出了要求。',
            '下面是文档正文的段落列表（按顺序）。kind 为 h 表示标题，p 表示段落，li 表示列表项，tbl 表示表格（text 是按行展开的内容，cellAnchor 是表格里第一个单元格的 anchorId）。',
            '',
            ...items.map((it) => JSON.stringify({ anchorId: it.anchorId, kind: it.kind, text: it.text, ...(it.cellAnchor ? { cellAnchor: it.cellAnchor } : {}) })),
            '',
            '用户要求：' + instruction,
            '',
            '先判断这是哪一类要求：',
            'A. 需要修改文档：只输出一个 JSON 对象（或一个 JSON 数组，按顺序执行多个操作），不要输出任何其他内容。',
            'B. 只是提问、查找或总结，不需要修改文档：输出 {"answer": "<用中文回答>"}。回答要具体，引用文档里的原文；查找类问题要指出内容在哪一段。',
            '',
            '可用的修改操作（op）：',
            '- replace：替换段落中的一段文字。{"op":"replace","anchorId":"...","find":"<原文>","replace":"<新文字>"}',
            '- insert_after / insert_before：在这段之后/之前插入新段落。{"op":"insert_after","anchorId":"...","text":"<新段落>"}',
            '- delete：删除这一段。{"op":"delete","anchorId":"..."}',
            '- move：把一段移到另一段之前/之后。{"op":"move","anchorId":"<要移动的段>","targetAnchorId":"<目标段>","position":"after"}',
            '- merge：把两段合并为一段。{"op":"merge","firstAnchorId":"...","secondAnchorId":"..."}',
            '- style：设置段落样式（Heading1/Heading2/Heading3/Normal/Title）。{"op":"style","anchorId":"...","styleId":"Heading2"}',
            '- list：设置列表类型（bullet/decimal/none）。{"op":"list","anchorId":"...","listKind":"bullet"}',
            '- bold / italic / underline / strike：设置文字格式。{"op":"bold","anchorId":"...","find":"<原文>"}',
            '- fontSize / color / highlight：设置字号（磅）、颜色（#RRGGBB）、高亮颜色。{"op":"fontSize","anchorId":"...","find":"<原文>","fontSizePts":16}',
            '- cell：修改表格单元格的文字。{"op":"cell","cellAnchorId":"<单元格 anchorId>","text":"<新内容>"}',
            '- row_insert / row_delete / col_insert / col_delete：在表格里插入/删除行或列（cellAnchorId 是参考单元格）。插入行时用 cells 按顺序给出新行每个单元格的文字。{"op":"row_insert","cellAnchorId":"...","position":"below","cells":["版本回退模块","孙八","12-20","—","未开始"]}',
            '- header / footer：设置页眉或页脚文字。{"op":"header","text":"<页眉文字>"}',
            '整篇文档的统一修改（例如“把全文的甲方改成客户”“所有正文段落设为标题 2”“全文加粗”）不要逐段输出操作，只输出一条规则：',
            '{"rule":{"op":"replace_all","find":"<原文>","replace":"<新文字>"}}',
            '{"rule":{"op":"style_all","styleId":"Heading2"}}',
            '{"rule":{"op":"format_all","format":"bold"}} 或 {"rule":{"op":"format_all","format":"fontSize","value":14}}',
            '规则：find 必须是该段落中连续出现的一段原文，一字不差；一次可以输出多个操作；如果要求无法完成，输出 {"answer": "<说明原因>"}。',
          ].join('\n');
        }
        return send(res, 200, { prompt, scoped });
      }
      case '/api/ai/expand': {
        // Expand a whole-document rule into concrete plans over the current outline.
        const { rule, outline } = body;
        const items = Array.isArray(outline) ? outline : [];
        const kind = String(rule && rule.op || '');
        const plans = [];
        if (kind === 'replace_all') {
          const find = String(rule.find || ''), replace = String(rule.replace || '');
          if (!find) return send(res, 400, { error: '缺少要替换的文字' });
          for (const it of items) {
            if (!['p', 'h', 'li', 'cell'].includes(it.kind)) continue;
            if (!it.text.includes(find)) continue;
            // One plan per paragraph: the editor replaces every occurrence of `find` in it. A cell is addressed by the
            // paragraph inside it, so only the matching range changes and the rest of a long or multi-paragraph cell stays.
            plans.push(it.kind === 'cell' ? { op: 'replace', cellAnchorId: it.cellAnchor, anchorId: it.anchorId, find, replace, all: true } : { op: 'replace', anchorId: it.anchorId, find, replace, all: true });
          }
        } else if (kind === 'style_all') {
          const styleId = String(rule.styleId || '');
          if (!/^[A-Za-z][A-Za-z0-9 ]{0,40}$/.test(styleId)) return send(res, 400, { error: '样式名不合法' });
          for (const it of items) if (it.kind === 'p' && /\S/.test(it.text)) plans.push({ op: 'style', anchorId: it.anchorId, styleId });
        } else if (kind === 'format_all') {
          const fmt = String(rule.format || ''), value = rule.value;
          if (!['bold', 'italic', 'underline', 'strike', 'fontSize', 'color', 'highlight'].includes(fmt)) return send(res, 400, { error: '不支持的格式' });
          for (const it of items) {
            if (!/\S/.test(it.text)) continue;
            if (it.kind === 'cell') plans.push({ op: fmt, cellAnchorId: it.cellAnchor, anchorId: it.anchorId, find: it.text, ...(value !== undefined ? { fontSizePts: value, color: value, highlight: value } : {}) });
            else if (['p', 'h', 'li'].includes(it.kind)) plans.push({ op: fmt, anchorId: it.anchorId, find: it.text, ...(value !== undefined ? { fontSizePts: value, color: value, highlight: value } : {}) });
          }
        } else return send(res, 400, { error: '不支持的整篇操作' });
        return send(res, 200, { plans });
      }
      case '/api/ai/validate': {
        const { selection, instruction, outline, reply } = body;
        const scoped = !!(selection && selection.anchorId && selection.text);
        const parsed = extractJson(String(reply || ''));
        if (parsed && typeof parsed.error === 'string') return send(res, 200, { plan: null, reason: parsed.error });
        if (parsed && typeof parsed.answer === 'string') return send(res, 200, { plan: null, answer: parsed.answer });
        if (parsed && parsed.rule && typeof parsed.rule === 'object') {
          // A whole-document rule changes text outside the selection, so it is rejected when the user selected text.
          if (scoped) return send(res, 200, { plan: null, reason: '选中文字时不支持整篇文档的修改，请取消选中后再试' });
          return send(res, 200, { plan: null, rule: parsed.rule });
        }
        const validateOne = (p) => scoped ? validatePlan(p, { anchorId: selection.anchorId, selectedText: selection.text }) : validatePlanAgainstOutline(p, Array.isArray(outline) ? outline : []);
        const plan = Array.isArray(parsed) ? parsed.map(validateOne) : validateOne(parsed);
        return send(res, 200, { plan });
      }
      case '/api/ai/validate-summary': {
        const parsed = extractJson(String(body.reply || ''));
        const sections = Array.isArray(parsed && parsed.sections) ? parsed.sections : [];
        return send(res, 200, { sections: sections.filter((x) => x && typeof x.summary === 'string').map((x) => ({ title: String(x.title || ''), summary: String(x.summary) })) });
      }
      case '/api/ai/summary-prompt': {
        const { documentName, outline } = body;
        const items = Array.isArray(outline) ? outline.slice(0, 400) : [];
        if (!items.length) return send(res, 200, { prompt: '' });
        const prompt = [
          '你是一个文档摘要助手。下面是 Word 文档《' + documentName + '》的正文段落列表（按顺序，kind 为 h 表示标题）。',
          '请按标题划分章节，为每个章节写一段 2 到 3 句话的中文摘要。',
          '只输出一个 JSON 对象，不要输出任何其他内容：',
          '{"sections": [{"title": "<章节标题>", "summary": "<摘要>"}]}',
          '',
          ...items.map((it) => JSON.stringify({ kind: it.kind, text: it.text })),
        ].join('\n');
        return send(res, 200, { prompt });
      }
      case '/api/ai/summary': {
        const { documentName, outline } = body;
        const items = Array.isArray(outline) ? outline.slice(0, 400) : [];
        if (!items.length) return send(res, 200, { sections: [] });
        const prompt = [
          '你是一个文档摘要助手。下面是 Word 文档《' + documentName + '》的正文段落列表（按顺序，kind 为 h 表示标题）。',
          '请按标题划分章节，为每个章节写一段 2 到 3 句话的中文摘要。',
          '只输出一个 JSON 对象，不要输出任何其他内容：',
          '{"sections": [{"title": "<章节标题>", "summary": "<摘要>"}]}',
          '',
          ...items.map((it) => JSON.stringify({ kind: it.kind, text: it.text })),
        ].join('\n');
        const text = await callAgent(prompt);
        const parsed = extractJson(text);
        const sections = Array.isArray(parsed && parsed.sections) ? parsed.sections : [];
        return send(res, 200, { sections: sections.filter((x) => x && typeof x.summary === 'string').map((x) => ({ title: String(x.title || ''), summary: String(x.summary) })) });
      }
      case '/api/versions/list': return send(res, 200, { versions: await listVersions() });
      case '/api/versions/save': {
        const v = await saveVersion(Buffer.from(toBytes(body.bytes)), String(body.label || '版本'));
        return send(res, 200, v);
      }
      case '/api/versions/get': {
        const id = String(body.id || '');
        if (!/^[0-9a-f-]{36}$/.test(id)) return send(res, 400, { error: '无效的版本 ID' });
        const file = join(versionsDir, id + '.docx');
        if (!existsSync(file)) return send(res, 404, { error: '版本不存在' });
        return send(res, 200, await readFile(file), 'application/octet-stream');
      }
      case '/api/ai/edit': {
        const { selection, instruction, documentName, outline } = body;
        const scoped = !!(selection && selection.anchorId && selection.text);
        let prompt;
        if (scoped) {
          prompt = [
            '你是一个文档编辑助手。用户在 Word 文档《' + documentName + '》中选中了一段文字，并给出了修改要求。',
            '你只需要输出一个 JSON 对象，不要输出任何其他内容。',
            '',
            '选中内容：',
            selection.text,
            '',
            '选中内容之前的内容：',
            selection.before || '（无）',
            '',
            '选中内容之后的内容：',
            selection.after || '（无）',
            '',
            '修改要求：' + instruction,
            '',
            '可用的修改类型（op），anchorId 固定为 "' + selection.anchorId + '"：',
            '- replace：改写选中文字。{"op":"replace","anchorId":"...","find":"<选中内容中的原文>","replace":"<新文字>"}',
            '- bold / italic / underline / strike：设置或取消文字格式。{"op":"bold","anchorId":"...","find":"<选中内容中的原文>","value":true}',
            '- fontSize：设置字号（磅）。{"op":"fontSize","anchorId":"...","find":"<选中内容中的原文>","fontSizePts":16}',
            '- color：设置文字颜色（十六进制）。{"op":"color","anchorId":"...","find":"<选中内容中的原文>","color":"#C00000"}',
            '- highlight：设置高亮颜色。{"op":"highlight","anchorId":"...","find":"<选中内容中的原文>","color":"yellow"}',
            '- style：设置所在段落的样式（styleId 用 Heading1/Heading2/Heading3/Normal/Title）。{"op":"style","anchorId":"...","styleId":"Heading2"}',
            '- list：设置所在段落的列表类型（bullet/decimal/none）。{"op":"list","anchorId":"...","listKind":"bullet"}',
            '规则：find 必须是选中内容中连续出现的一段原文，一字不差；一次只输出一个操作；如果要求无法用这些操作完成，输出 {"error":"<原因>"}。',
          ].join('\n');
        } else {
          const items = Array.isArray(outline) ? outline.slice(0, 400) : [];
          prompt = [
            '你是一个文档编辑助手。用户正在 Word 文档《' + documentName + '》中工作，没有选中任何文字，直接给出了修改要求。',
            '下面是文档正文的段落列表，每一段有一个 anchorId。',
            '',
            ...items.map((it) => JSON.stringify({ anchorId: it.anchorId, kind: it.kind, text: it.text })),
            '',
            '修改要求：' + instruction,
            '',
            '请从段落列表中找出需要修改的那一段，然后只输出一个 JSON 对象，不要输出任何其他内容。',
            '可用的修改类型（op）：',
            '- replace：替换段落中的一段文字。{"op":"replace","anchorId":"...","find":"<原文>","replace":"<新文字>","where":"<位置说明>"}',
            '- insert_after / insert_before：在这段之后/之前插入一个新段落。{"op":"insert_after","anchorId":"...","text":"<新段落文字>","where":"..."}',
            '- delete：删除这一段。{"op":"delete","anchorId":"...","where":"..."}',
            '- style：设置段落样式（styleId 用 Heading1/Heading2/Heading3/Normal/Title 等）。{"op":"style","anchorId":"...","styleId":"Heading2","where":"..."}',
            '- list：设置列表类型（listKind 用 bullet/decimal/none）。{"op":"list","anchorId":"...","listKind":"bullet","where":"..."}',
            '- bold：加粗段落中的某段文字。{"op":"bold","anchorId":"...","find":"<要加粗的原文>","where":"..."}',
            '规则：replace 和 bold 的 find 必须是该段落中连续出现的一段原文，一字不差；一次只输出一个操作；如果没有任何段落符合要求，输出 {"error": "<原因>"}。',
          ].join('\n');
        }
        const text = await callAgent(prompt);
        const parsed = extractJson(text);
        if (parsed && typeof parsed.error === 'string') return send(res, 200, { plan: null, reason: parsed.error });
        const plan = scoped
          ? validatePlan(parsed, { anchorId: selection.anchorId, selectedText: selection.text })
          : validatePlanAgainstOutline(parsed, Array.isArray(outline) ? outline : []);
        return send(res, 200, { plan });
      }
      default: return send(res, 404, { error: 'not_found' });
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://miniapp.local');
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      // static files under miniapp/client
      const rel = url.pathname === '/' || url.pathname === '/dashboard' ? 'index.html' : decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      const file = resolve(join(clientRoot, rel));
      if (!file.startsWith(clientRoot)) return send(res, 403, { error: 'forbidden' });
      if (!existsSync(file) || !(await stat(file)).isFile()) return send(res, 404, { error: 'not_found' });
      return send(res, 200, await readFile(file), MIME[extname(file)] || 'application/octet-stream');
    } catch (e) {
      logger?.error?.('docx_studio_request_failed', { message: String(e?.message || e) });
      return send(res, 500, { error: String(e?.message || e) });
    }
  });

  await new Promise((resolveListen, reject) => {
    const onError = (e) => reject(e);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => { server.off('error', onError); resolveListen(); });
  });

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((r, j) => server.close((e) => (e ? j(e) : r())));
    return disposal;
  };
  const onAbort = () => { void dispose().catch(() => {}); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();
  return { dispose };
}

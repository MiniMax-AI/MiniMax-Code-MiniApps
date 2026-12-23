import { CHAPTERS, QUIZ, ANCHORS } from './guide-content.mjs';

const CHAPTER_BY_ID = new Map(CHAPTERS.map((c) => [c.id, c]));
const QUIZ_BY_ID = new Map(QUIZ.map((q) => [q.id, q]));
const PREFS_KEY = 'infra-guide.prefs.v1';

const app = document.getElementById('app');
const toastEl = document.getElementById('toast');

let state = null;
let mode = 'loading';
let view = 'home';
let chapterId = null;
let bootScrollY = 0;
let revealed = new Set();
let busy = false;
let toastTimer = 0;

const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function normalizeState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const chapters = {};
  if (s.chapters && typeof s.chapters === 'object') {
    for (const [id, v] of Object.entries(s.chapters)) {
      if (CHAPTER_BY_ID.has(id) && v && v.status === 'read') chapters[id] = { status: 'read', updatedAt: v.updatedAt || null };
    }
  }
  const quiz = {};
  if (s.quiz && typeof s.quiz === 'object') {
    for (const [id, v] of Object.entries(s.quiz)) {
      if (!QUIZ_BY_ID.has(id) || !v || typeof v !== 'object') continue;
      const out = {};
      if (v.result === 'correct' || v.result === 'review') out.result = v.result;
      if (typeof v.note === 'string') out.note = v.note;
      if (typeof v.updatedAt === 'string') out.updatedAt = v.updatedAt;
      if (Object.keys(out).length) quiz[id] = out;
    }
  }
  return {
    version: 1,
    chapters,
    quiz,
    lastChapter: typeof s.lastChapter === 'string' && CHAPTER_BY_ID.has(s.lastChapter) ? s.lastChapter : null,
    lastVisitAt: typeof s.lastVisitAt === 'string' ? s.lastVisitAt : null,
    updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : null
  };
}

const hasRead = (id) => Boolean(state && state.chapters && state.chapters[id] && state.chapters[id].status === 'read');
const quizResult = (id) => (state && state.quiz && state.quiz[id] && state.quiz[id].result) || null;
const quizNote = (id) => (state && state.quiz && state.quiz[id] && typeof state.quiz[id].note === 'string' ? state.quiz[id].note : '');

function toast(message, kind = 'info') {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.toggle('error', kind === 'error');
  toastEl.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  toastEl.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2600);
}

async function api(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  if (!res.ok || !data || data.ok !== true) {
    throw new Error((data && data.error) || ('http_' + res.status));
  }
  return data;
}

function loadPrefs() {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) { return null; }
}

function savePrefs() {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({
      view,
      chapterId: chapterId || null,
      scrollY: view === 'read' ? Math.round(window.scrollY) : 0
    }));
  } catch (_) { /* view prefs are optional */ }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
}

function initTheme() {
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let hostTheme = null;
  applyTheme(media && media.matches ? 'dark' : 'light');
  if (media && media.addEventListener) {
    media.addEventListener('change', (event) => { if (!hostTheme) applyTheme(event.matches ? 'dark' : 'light'); });
  }
  try {
    const host = window.miniapp && window.miniapp.host;
    const sub = host && host.ui && host.ui.subscribe && host.ui.subscribe((snap) => {
      if (snap && (snap.theme === 'light' || snap.theme === 'dark')) { hostTheme = snap.theme; applyTheme(hostTheme); }
    }, { onError: () => {} });
    if (sub && sub.dispose) window.addEventListener('pagehide', () => { try { sub.dispose(); } catch (_) {} }, { once: true });
  } catch (_) { /* older Host or standalone: keep system theme */ }
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(d);
  } catch (_) { return ''; }
}

function pct(n, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, Math.round((n / total) * 100)));
}

const BRAND_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2.8 7.8 12 12.6l9.2-4.8L12 3Z"/><path d="m2.8 12 9.2 4.8 9.2-4.8"/><path d="m2.8 16.2 9.2 4.8 9.2-4.8"/></svg>';

function renderBoot() {
  if (mode === 'error') {
    app.innerHTML = '<div class="boot-wrap"><div class="error-card" role="alert"><h1>加载学习进度失败</h1><p>本地服务暂时不可用，已读章节和自测记录没有丢失。请重试。</p><button type="button" class="btn primary" data-retry>重试</button></div></div>';
    return;
  }
  app.innerHTML = '<div class="boot-wrap"><div class="loading-card" role="status"><span class="spinner" aria-hidden="true"></span><p>正在加载《AI Infra 系统架构导读》…</p></div></div>';
}

function renderTopbar(readCount) {
  const tabs = [
    ['home', '全景地图'],
    ['read', '章节阅读'],
    ['quiz', '闭卷自测'],
    ['progress', '学习进度']
  ];
  const active = view === 'read' ? 'read' : view;
  return '<header class="topbar"><div class="topbar-inner">' +
    '<div class="brand"><span class="brand-mark" aria-hidden="true">' + BRAND_SVG + '</span><span class="brand-text"><strong>AI Infra 架构导读</strong><small>官方文档 · 系统架构</small></span></div>' +
    '<nav class="tabs" aria-label="主导航">' +
    tabs.map(([id, label]) => '<button type="button" class="tab' + (active === id ? ' active' : '') + '" data-nav="' + id + '"' + (active === id ? ' aria-current="page"' : '') + '>' + label + '</button>').join('') +
    '</nav>' +
    '<div class="topbar-progress" aria-label="阅读进度">已读 <b>' + readCount + '</b>/' + CHAPTERS.length + '</div>' +
    '</div></header>';
}

function renderHome(readCount) {
  const quizCorrect = QUIZ.filter((q) => quizResult(q.id) === 'correct').length;
  const lastChapter = state.lastChapter && CHAPTER_BY_ID.get(state.lastChapter);
  const firstUnread = CHAPTERS.find((c) => !hasRead(c.id));
  const resumeId = lastChapter ? lastChapter.id : (firstUnread ? firstUnread.id : CHAPTERS[0].id);
  const resumeKicker = (CHAPTER_BY_ID.get(resumeId) || CHAPTERS[0]).kicker;
  const started = readCount > 0 || Boolean(state.lastChapter) || Boolean(state.lastVisitAt);
  const resumeLabel = (started ? '继续阅读 · ' : '开始阅读 · ') + resumeKicker;
  const totalMinutes = CHAPTERS.reduce((sum, c) => sum + c.minutes, 0);
  const figureCount = CHAPTERS.reduce((n, c) => n + (c.html.match(/<figure\b/g) || []).length, 0);
  const cards = CHAPTERS.map((c) => {
    const read = hasRead(c.id);
    return '<button type="button" class="chapter-card" data-open-chapter="' + c.id + '" aria-label="第 ' + c.num + ' 章 ' + esc(c.kicker) + '，' + (read ? '已读' : '未读') + '">' +
      '<span class="chapter-num">' + c.num + '</span>' +
      '<span class="chapter-body">' +
      '<span class="chapter-title">' + c.title + '</span>' +
      '<span class="chapter-desc">' + c.desc + '</span>' +
      '<span class="chapter-meta"><span class="status-pill ' + (read ? 'read' : 'todo') + '">' + (read ? '✓ 已读' : '○ 未读') + '</span><span>约 ' + c.minutes + ' 分钟</span></span>' +
      '</span></button>';
  }).join('');
  return '<section class="hero-card" aria-labelledby="home-title">' +
    '<p class="eyebrow">AI INFRA · 系统架构 · 官方文档导读</p>' +
    '<h1 id="home-title">从 Mooncake、NIXL 到 NCCL</h1>' +
    '<p class="hero-sub">读懂推理系统的数据平面与通信层</p>' +
    '<p class="lede">基于官方文档与公开工程资料整理：把 Mooncake（KV 存储与传输）、NIXL（点对点传输抽象）、NCCL（集合通信）放回同一张架构图，建立推理系统的数据平面与通信层认知。</p>' +
    '<div class="hero-stats">' +
    '<span class="stat-chip"><b>' + readCount + '/' + CHAPTERS.length + '</b> 章已读</span>' +
    '<span class="stat-chip"><b>' + quizCorrect + '/' + QUIZ.length + '</b> 题答对</span>' +
    '<span class="stat-chip"><b>' + figureCount + '</b> 张架构图</span>' +
    '<span class="stat-chip">约 <b>' + totalMinutes + '</b> 分钟</span>' +
    '<span class="stat-chip">核对 <b>2026-12-23</b></span>' +
    '</div>' +
    '<div class="hero-actions">' +
    '<button type="button" class="btn primary" data-open-chapter="' + resumeId + '">' + resumeLabel + '</button>' +
    '<button type="button" class="btn" data-nav="quiz">去闭卷自测</button>' +
    '</div>' +
    '</section>' +
    '<div class="section-head"><h2>' + CHAPTERS.length + ' 个章节</h2><span>先建坐标系，再读三份官方文档，最后做对比与自测</span></div>' +
    '<div class="chapter-grid">' + cards + '</div>';
}

function renderRead() {
  const ch = CHAPTER_BY_ID.get(chapterId) || CHAPTERS[0];
  const idx = CHAPTERS.indexOf(ch);
  const prev = CHAPTERS[idx - 1];
  const next = CHAPTERS[idx + 1];
  const read = hasRead(ch.id);
  const nav = CHAPTERS.map((c) => {
    const active = c.id === ch.id;
    return '<button type="button" class="nav-item' + (active ? ' active' : '') + '" data-open-chapter="' + c.id + '"' + (active ? ' aria-current="page"' : '') + '>' +
      '<span class="nav-num">' + c.num + '</span><span>' + esc(c.kicker) + '</span>' + (hasRead(c.id) ? '<span class="nav-check" aria-label="已读">✓</span>' : '') + '</button>';
  }).join('');
  const footer = '<footer class="chapter-footer">' +
    '<div class="chapter-actions">' +
    (prev ? '<button type="button" class="btn" data-open-chapter="' + prev.id + '">← 上一章：' + esc(prev.kicker) + '</button>' : '<span></span>') +
    '<button type="button" class="btn' + (read ? '' : ' primary') + '" data-mark-read="' + (read ? 'unread' : 'read') + '">' + (read ? '✓ 已读 · 点击取消' : '标记本章已读') + '</button>' +
    (next ? '<button type="button" class="btn primary" data-open-chapter="' + next.id + '">下一章：' + esc(next.kicker) + ' →</button>' : '<button type="button" class="btn primary" data-nav="quiz">去闭卷自测 →</button>') +
    '</div>' +
    '<p class="finish-note">' + (read ? '已记录为已读，可在“学习进度”里查看。' : '读完本章后点击“标记本章已读”，进度会保存下来。') + '</p>' +
    '</footer>';
  return '<nav class="chapter-nav" aria-label="章节目录">' + nav + '</nav>' +
    '<article class="reader" aria-labelledby="chapter-title">' +
    '<header class="chapter-head">' +
    '<p class="chapter-kicker">第 ' + (idx + 1) + ' 章 · ' + esc(ch.kicker) + ' · 约 ' + ch.minutes + ' 分钟</p>' +
    '<h1 id="chapter-title" class="page-title">' + ch.title + '</h1>' +
    '<p class="chapter-sub"><span class="status-pill ' + (read ? 'read' : 'todo') + '">' + (read ? '✓ 已读' : '○ 未读') + '</span><span>内容来自《系统架构导读》</span></p>' +
    '</header>' +
    '<div class="content">' + ch.html + '</div>' +
    footer +
    '</article>';
}

function resultLabel(res) {
  if (res === 'correct') return '已判定：我答对了';
  if (res === 'review') return '已判定：还需要复习';
  return '尚未判定';
}

function renderQuiz() {
  const judged = QUIZ.filter((q) => quizResult(q.id));
  const correct = QUIZ.filter((q) => quizResult(q.id) === 'correct').length;
  const cards = QUIZ.map((q) => {
    const res = quizResult(q.id);
    const show = revealed.has(q.id);
    const note = quizNote(q.id);
    const answer = show ? '<div class="quiz-answer" id="answer-' + q.id + '"><div>' + q.answer + '</div>' +
      '<div class="result-row"><span>对照参考答案后：</span>' +
      '<button type="button" class="choice-btn" data-quiz-result="correct" data-id="' + q.id + '" aria-pressed="' + (res === 'correct' ? 'true' : 'false') + '">我答对了</button>' +
      '<button type="button" class="choice-btn" data-quiz-result="review" data-id="' + q.id + '" aria-pressed="' + (res === 'review' ? 'true' : 'false') + '">还需要复习</button>' +
      '<span class="result-now" role="status">' + resultLabel(res) + '</span></div></div>' : '';
    return '<section class="quiz-card" id="quiz-' + q.id + '" aria-labelledby="q-title-' + q.id + '">' +
      '<div class="q-head"><span class="qnum" aria-hidden="true">' + q.n + '</span><h2 class="q-title" id="q-title-' + q.id + '">' + q.question + '</h2></div>' +
      '<label class="skip-link" for="note-' + q.id + '">第 ' + q.n + ' 题笔记</label>' +
      '<textarea class="note-input" id="note-' + q.id + '" data-quiz-note="' + q.id + '" rows="2" placeholder="先写下你的答案要点（可选，失焦时自动保存）" maxlength="4000">' + esc(note) + '</textarea>' +
      '<div class="q-actions"><button type="button" class="btn" data-quiz-reveal="' + q.id + '" aria-expanded="' + (show ? 'true' : 'false') + '" aria-controls="answer-' + q.id + '">' + (show ? '收起参考答案' : '查看参考答案') + '</button><span class="q-save" data-note-status="' + q.id + '" aria-live="polite"></span></div>' +
      answer + '</section>';
  }).join('');
  return '<header class="quiz-head"><p class="chapter-kicker">闭卷自测</p><h1 id="quiz-title" class="page-title">8 道题：能用自己的话讲清，才算真的读懂</h1>' +
    '<p>先自己作答（可只写要点），再点“查看参考答案”对照；写下判定后会保存到学习进度里。</p></header>' +
    '<div class="quiz-summary" role="status"><span>已判定 <b>' + judged.length + '/' + QUIZ.length + '</b></span><span>答对 <b>' + correct + '</b></span><span>需复习 <b>' + QUIZ.filter((q) => quizResult(q.id) === 'review').length + '</b></span><span class="bar" aria-hidden="true"><span style="width:' + pct(correct, QUIZ.length) + '%"></span></span></div>' +
    cards;
}

function renderResetDialog() {
  return '<dialog id="reset-dialog" aria-labelledby="reset-title" aria-describedby="reset-desc">' +
    '<h2 id="reset-title">重置全部学习进度？</h2>' +
    '<p id="reset-desc">这会清空已读章节、自测判定与笔记，且无法撤销。</p>' +
    '<div class="dialog-actions"><button type="button" class="btn" data-dialog-cancel>取消</button><button type="button" class="btn danger-solid" data-reset-confirm>确认重置</button></div>' +
    '</dialog>';
}

function renderProgress() {
  const readCount = CHAPTERS.filter((c) => hasRead(c.id)).length;
  const quizCorrect = QUIZ.filter((q) => quizResult(q.id) === 'correct').length;
  const quizReview = QUIZ.filter((q) => quizResult(q.id) === 'review').length;
  const notesCount = QUIZ.filter((q) => quizNote(q.id).trim().length > 0).length;
  const lastChapter = state.lastChapter && CHAPTER_BY_ID.get(state.lastChapter);
  const lastTime = fmtTime(state.lastVisitAt);
  const chapterRows = CHAPTERS.map((c) => {
    const read = hasRead(c.id);
    return '<li class="progress-row"><span class="chapter-num">' + c.num + '</span><span class="pr-main"><span class="pr-title">' + esc(c.kicker) + '</span><div class="pr-meta">' + c.title + '</div></span>' +
      '<span class="status-pill ' + (read ? 'read' : 'todo') + '">' + (read ? '✓ 已读' : '○ 未读') + '</span>' +
      '<button type="button" class="link-btn" data-open-chapter="' + c.id + '">' + (read ? '重读' : '去读') + '</button></li>';
  }).join('');
  const quizRows = QUIZ.map((q) => {
    const res = quizResult(q.id);
    const label = res === 'correct' ? '✓ 答对' : (res === 'review' ? '↻ 需复习' : '○ 未判定');
    const cls = res === 'correct' ? 'read' : 'todo';
    return '<li class="progress-row"><span class="chapter-num">' + q.n + '</span><span class="pr-main"><span class="pr-title">' + q.question.replace(/<[^>]*>/g, '').slice(0, 46) + '…</span></span>' +
      '<span class="status-pill ' + cls + '">' + label + '</span>' +
      '<button type="button" class="link-btn" data-goto-quiz="' + q.id + '">去作答</button></li>';
  }).join('');
  return '<header class="chapter-head"><p class="chapter-kicker">学习进度</p><h1 class="page-title">进度与记录</h1>' +
    '<p class="chapter-sub">进度保存在本地运行时的数据目录中，重新打开会保留。</p></header>' +
    '<div class="stat-grid">' +
    '<div class="stat-card"><span class="stat-num">' + readCount + '<small>/' + CHAPTERS.length + '</small></span><span class="stat-label">已读章节</span><div class="bar" aria-hidden="true"><span style="width:' + pct(readCount, CHAPTERS.length) + '%"></span></div></div>' +
    '<div class="stat-card"><span class="stat-num">' + quizCorrect + '<small>/' + QUIZ.length + '</small></span><span class="stat-label">自测答对 · 需复习 ' + quizReview + ' 题</span><div class="bar" aria-hidden="true"><span style="width:' + pct(quizCorrect, QUIZ.length) + '%"></span></div></div>' +
    '<div class="stat-card"><span class="stat-num">' + notesCount + '<small> 条笔记</small></span><span class="stat-label">最近阅读：' + (lastChapter ? esc(lastChapter.kicker) + (lastTime ? ' · ' + lastTime : '') : '还没有开始') + '</span></div>' +
    '</div>' +
    '<section class="panel"><h2>章节进度</h2><ul class="progress-list">' + chapterRows + '</ul></section>' +
    '<section class="panel"><h2>自测记录</h2><ul class="progress-list">' + quizRows + '</ul></section>' +
    '<section class="panel danger-panel"><h2>重置学习进度</h2><p>清空已读章节、自测判定与笔记，恢复为初始状态。</p><button type="button" class="btn danger" data-reset-open>重置学习进度</button></section>';
}

function render(opts = {}) {
  if (mode !== 'ready') { renderBoot(); return; }
  if (view === 'read' && !CHAPTER_BY_ID.has(chapterId)) view = 'home';
  const keepY = opts.preserveScroll ? window.scrollY : null;
  const readCount = CHAPTERS.filter((c) => hasRead(c.id)).length;
  let body = '';
  if (view === 'home') body = renderHome(readCount);
  else if (view === 'read') body = renderRead();
  else if (view === 'quiz') body = renderQuiz();
  else if (view === 'progress') body = renderProgress();
  else body = renderHome(readCount);
  app.innerHTML = renderTopbar(readCount) + '<main id="app-main" tabindex="-1">' + body + '</main>' + (view === 'progress' ? renderResetDialog() : '');
  if (opts.anchor) {
    const el = document.getElementById(opts.anchor);
    if (el) el.scrollIntoView({ block: 'start' });
    else if (keepY != null) window.scrollTo(0, keepY);
    else if (typeof opts.scrollToY === 'number') window.scrollTo(0, opts.scrollToY);
  } else if (typeof opts.scrollToY === 'number') {
    window.scrollTo(0, opts.scrollToY);
  } else if (keepY != null) {
    window.scrollTo(0, keepY);
  }
  if (opts.focusSelector) {
    const el = app.querySelector(opts.focusSelector);
    if (el && typeof el.focus === 'function') el.focus({ preventScroll: true });
  } else if (opts.focusMain) {
    const main = document.getElementById('app-main');
    if (main) main.focus({ preventScroll: true });
  }
}

function go(nextView, opts = {}) {
  if (!['home', 'read', 'quiz', 'progress'].includes(nextView)) nextView = 'home';
  view = nextView;
  if (nextView === 'read') {
    const id = opts.chapterId && CHAPTER_BY_ID.has(opts.chapterId) ? opts.chapterId : (chapterId || CHAPTERS[0].id);
    chapterId = id;
    savePrefs();
    render({ scrollToY: opts.anchor ? undefined : 0, anchor: opts.anchor || undefined, focusMain: true });
    visitChapter(id);
  } else {
    savePrefs();
    render({ scrollToY: 0, focusMain: true });
  }
}

function openChapter(id, anchor) {
  if (!CHAPTER_BY_ID.has(id)) return;
  const same = view === 'read' && chapterId === id;
  view = 'read';
  chapterId = id;
  savePrefs();
  if (anchor) render({ anchor, focusMain: false });
  else if (!same) render({ scrollToY: 0, focusMain: true });
  else render({ preserveScroll: true });
  visitChapter(id);
}

async function visitChapter(id) {
  try {
    const data = await api('/api/visit', { id });
    if (data && data.state) {
      state.lastChapter = data.state.lastChapter;
      state.lastVisitAt = data.state.lastVisitAt;
    }
  } catch (_) { /* non-critical */ }
}

async function setChapterStatus(status) {
  if (!chapterId || busy) return;
  busy = true;
  try {
    const data = await api('/api/chapter', { id: chapterId, status });
    state = normalizeState(data.state);
    toast(status === 'read' ? '已标记为已读' : '已取消已读标记');
    render({ preserveScroll: true });
  } catch (_) {
    toast('保存失败，请重试', 'error');
  } finally { busy = false; }
}

function toggleReveal(id) {
  if (revealed.has(id)) revealed.delete(id); else revealed.add(id);
  render({ preserveScroll: true, focusSelector: '[data-quiz-reveal="' + id + '"]' });
}

async function saveResult(id, result) {
  if (busy) return;
  const noteEl = app.querySelector('textarea[data-quiz-note="' + id + '"]');
  const note = noteEl ? noteEl.value.slice(0, 4000) : undefined;
  busy = true;
  try {
    const payload = { id, result };
    if (note !== undefined) payload.note = note;
    const data = await api('/api/quiz', payload);
    state = normalizeState(data.state);
    toast(result === 'correct' ? '已记录：我答对了' : '已记录：还需要复习');
    render({ preserveScroll: true, focusSelector: '[data-quiz-result="' + result + '"][data-id="' + id + '"]' });
  } catch (_) {
    toast('保存失败，请重试', 'error');
  } finally { busy = false; }
}

function setNoteStatus(id, text) {
  const el = app.querySelector('[data-note-status="' + id + '"]');
  if (el) el.textContent = text;
}

async function saveNote(id, value) {
  if (!QUIZ_BY_ID.has(id)) return;
  const note = String(value || '').slice(0, 4000);
  if (quizNote(id) === note) { setNoteStatus(id, '笔记已保存'); return; }
  try {
    const data = await api('/api/quiz', { id, note });
    state.quiz[id] = Object.assign({}, state.quiz[id] || {}, { note: (data.state && data.state.quiz && data.state.quiz[id] && data.state.quiz[id].note) || note });
    setNoteStatus(id, '笔记已保存');
  } catch (_) {
    setNoteStatus(id, '保存失败，请重试');
    toast('笔记保存失败，请重试', 'error');
  }
}

async function doReset() {
  if (busy) return;
  busy = true;
  try {
    const data = await api('/api/reset', {});
    state = normalizeState(data.state);
    revealed.clear();
    const dlg = document.getElementById('reset-dialog');
    if (dlg && typeof dlg.close === 'function') dlg.close();
    toast('已重置学习进度');
    render({ scrollToY: 0 });
  } catch (_) {
    toast('重置失败，请重试', 'error');
  } finally { busy = false; }
}

function handleAnchor(anchor) {
  if (!anchor || anchor === 'top') { window.scrollTo(0, 0); return; }
  if (anchor === 'quiz') { go('quiz'); return; }
  if (CHAPTER_BY_ID.has(anchor)) { openChapter(anchor); return; }
  const parent = ANCHORS[anchor];
  if (parent && parent !== 'quiz' && CHAPTER_BY_ID.has(parent)) { openChapter(parent, anchor); return; }
  const el = document.getElementById(anchor);
  if (el) { el.scrollIntoView({ block: 'start' }); return; }
  toast('没有找到对应的位置', 'error');
}

async function boot() {
  mode = 'loading';
  renderBoot();
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.ok !== true || !data.state) throw new Error('bad_state');
    state = normalizeState(data.state);
    const prefs = loadPrefs();
    bootScrollY = 0;
    if (prefs) {
      if (typeof prefs.chapterId === 'string' && CHAPTER_BY_ID.has(prefs.chapterId)) chapterId = prefs.chapterId;
      if (prefs.view === 'read' && chapterId) view = 'read';
      else if (prefs.view === 'quiz' || prefs.view === 'progress' || prefs.view === 'home') view = prefs.view;
      if (view === 'read' && typeof prefs.scrollY === 'number' && Number.isFinite(prefs.scrollY)) {
        bootScrollY = Math.max(0, Math.round(prefs.scrollY));
      }
    }
    mode = 'ready';
    render({ scrollToY: view === 'read' ? bootScrollY : 0 });
    if (view === 'read' && chapterId) visitChapter(chapterId);
  } catch (_) {
    mode = 'error';
    renderBoot();
  }
}

app.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target.closest('button, a') : null;
  if (!target) return;
  if (target.tagName === 'A') {
    const href = target.getAttribute('href') || '';
    if (href.startsWith('#')) { event.preventDefault(); handleAnchor(href.slice(1)); }
    return;
  }
  if (target.matches('[data-retry]')) { void boot(); return; }
  if (target.matches('[data-nav]')) { event.preventDefault(); go(target.dataset.nav); return; }
  if (target.matches('[data-open-chapter]')) { event.preventDefault(); openChapter(target.dataset.openChapter); return; }
  if (target.matches('[data-mark-read]')) { event.preventDefault(); void setChapterStatus(target.dataset.markRead); return; }
  if (target.matches('[data-quiz-reveal]')) { event.preventDefault(); toggleReveal(target.dataset.quizReveal); return; }
  if (target.matches('[data-quiz-result]')) { event.preventDefault(); void saveResult(target.dataset.id, target.dataset.quizResult); return; }
  if (target.matches('[data-goto-quiz]')) { event.preventDefault(); go('quiz'); const el = document.getElementById('quiz-' + target.dataset.gotoQuiz); if (el) el.scrollIntoView({ block: 'start' }); return; }
  if (target.matches('[data-reset-open]')) { event.preventDefault(); const dlg = document.getElementById('reset-dialog'); if (dlg && typeof dlg.showModal === 'function') dlg.showModal(); return; }
  if (target.matches('[data-dialog-cancel]')) { event.preventDefault(); const dlg = document.getElementById('reset-dialog'); if (dlg && typeof dlg.close === 'function') dlg.close(); return; }
  if (target.matches('[data-reset-confirm]')) { event.preventDefault(); void doReset(); return; }
});

app.addEventListener('focusout', (event) => {
  const el = event.target instanceof Element ? event.target.closest('textarea[data-quiz-note]') : null;
  if (el && el.dataset.quizNote) void saveNote(el.dataset.quizNote, el.value);
});

app.addEventListener('click', (event) => {
  const dlg = event.target instanceof Element ? event.target.closest('dialog') : null;
  if (dlg && event.target === dlg) dlg.close();
});

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') savePrefs(); });
window.addEventListener('pagehide', savePrefs);

initTheme();
void boot();

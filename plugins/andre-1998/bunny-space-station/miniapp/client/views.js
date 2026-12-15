// 视图层：只负责把服务端给的数据画成 HTML，所有交互通过 data-act 交给 app.js。
// 一切来自 Bunny 的文本都过 esc()，不直接拼进 DOM。

const TONE = {
  running: 'live',
  queued: 'wait',
  waiting: 'ask',
  reviewing: 'review',
  paused: 'hold',
  done: 'done',
  stalled: 'bad',
  taken_over: 'hold',
};

const WEEK = '日一二三四五六';
const KEY_SECTIONS = new Set(['最新进展', '待定问题', '下一步']);
const pad = (n) => String(n).padStart(2, '0');

export function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function clip(text, max) {
  const s = String(text === null || text === undefined ? '' : text);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export function clock(ms) {
  if (!ms) return '';
  const d = new Date(Number(ms));
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ago(ms) {
  if (!ms) return '';
  const diff = Date.now() - Number(ms);
  if (diff < 0) return '刚刚';
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 7 * 86400000) return `${Math.floor(diff / 86400000)} 天前`;
  const d = new Date(Number(ms));
  const label = `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.getFullYear() === new Date().getFullYear() ? label : `${d.getFullYear()}年${label}`;
}

export function dayLabel(dayKey) {
  const [y, m, d] = String(dayKey || '').split('-').map(Number);
  if (!y || !m || !d) return String(dayKey || '');
  const date = new Date(y, m - 1, d);
  return `${m}月${d}日 周${WEEK[date.getDay()]}`;
}

export function duration(ms) {
  const n = Number(ms) || 0;
  if (!n) return '';
  const minutes = Math.round(n / 60000);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

export function sizeOf(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/* ── 富文本 ─────────────────────────────────────── */
// 行内记号一次扫完，命中哪段就只转义哪段；不先转义再替换，避免把已生成的标签再当文本处理。
const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|((?:[A-Za-z]:[\\/]|~?\/|\.{1,2}\/)[\w.\-/\\一-龥]+)|([A-Za-z_][\w.\-]*\.(?:mjs|cjs|js|ts|tsx|jsx|json|jsonl|md|py|sql|sh|ps1|bat|css|html|htm|yml|yaml|toml|ini|sqlite|xlsx|docx|pptx|pdf|zip))|(\b[A-Z][A-Z0-9_]{2,}\b|\bmvs_[0-9a-f]{8,}\b)/g;

function inline(text) {
  const source = String(text === null || text === undefined ? '' : text);
  let out = '';
  let last = 0;
  for (const match of source.matchAll(INLINE)) {
    out += esc(source.slice(last, match.index));
    const raw = match[0];
    if (match[1]) out += `<code>${esc(raw.slice(1, -1))}</code>`;
    else if (match[2]) out += `<strong>${esc(raw.slice(2, -2))}</strong>`;
    else if (match[3]) out += `<span class="tok path">${esc(raw)}</span>`;
    else if (match[4]) out += `<span class="tok file">${esc(raw)}</span>`;
    else out += `<span class="tok ident">${esc(raw)}</span>`;
    last = match.index + raw.length;
  }
  return out + esc(source.slice(last));
}

const CALLOUT = /^(注意|风险|边界|限制|前提|警告|不要|禁止|必须|切勿|说明|备注|提示|坑)[：:]\s*(.*)$/;
const KV_ROW = /^([^：:\n]{1,12})[：:]\s*(.+)$/;
const BULLET = /^[-*·•]\s+(.*)$/;
const ORDERED = /^(\d{1,2})[.、)]\s+(.*)$/;
const HEADING = /^(#{1,4})\s+(.*)$/;

/** 把一段多行文字排成有段落、清单、提示块和「字段：值」行的文档。 */
export function richText(text) {
  const lines = String(text === null || text === undefined ? '' : text).replace(/\r/g, '').split('\n');
  const out = [];
  let para = [];
  let list = null;
  let fence = null;
  const flushPara = () => {
    if (para.length) { out.push(`<p>${para.join('<br>')}</p>`); para = []; }
  };
  const flushList = () => {
    if (list) { out.push(`</${list}>`); list = null; }
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (fence !== null) {
      if (/^```/.test(line.trim())) {
        out.push(`<pre class="doc-code"><code>${esc(fence.join('\n'))}</code></pre>`);
        fence = null;
      } else {
        fence.push(raw);
      }
      continue;
    }
    if (/^```/.test(line.trim())) { flushPara(); flushList(); fence = []; continue; }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    const heading = HEADING.exec(line);
    if (heading) { flushPara(); flushList(); out.push(`<h3>${inline(heading[2])}</h3>`); continue; }
    const bullet = BULLET.exec(line.trim());
    if (bullet) {
      flushPara();
      if (list !== 'ul') { flushList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(bullet[1])}</li>`);
      continue;
    }
    const ordered = ORDERED.exec(line.trim());
    if (ordered) {
      flushPara();
      if (list !== 'ol') { flushList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inline(ordered[2])}</li>`);
      continue;
    }
    flushList();
    const callout = CALLOUT.exec(line.trim());
    if (callout) {
      flushPara();
      out.push(`<div class="callout"><b>${esc(callout[1])}</b><span>${inline(callout[2])}</span></div>`);
      continue;
    }
    const kv = KV_ROW.exec(line.trim());
    if (kv && !/^[a-z][a-z0-9+.-]*:\/\//i.test(line.trim()) && !/[。！？；]/.test(kv[1])) {
      flushPara();
      out.push(`<div class="kv-row"><span class="k">${inline(kv[1])}</span><span class="v">${inline(kv[2])}</span></div>`);
      continue;
    }
    para.push(inline(line));
  }
  if (fence !== null) out.push(`<pre class="doc-code"><code>${esc(fence.join('\n'))}</code></pre>`);
  flushPara();
  flushList();
  return out.join('');
}

/** 标题取第一行，去掉记号；正文从第二行开始排。 */
export function docTitle(text) {
  const line = String(text || '').replace(/\r/g, '').split('\n').map((item) => item.trim()).find(Boolean) || '';
  return line.replace(/^#{1,4}\s+/, '').replace(/^[-*·•]\s+/, '').replace(/^\d{1,2}[.、)]\s+/, '');
}

function restLines(text) {
  return String(text || '').replace(/\r/g, '').split('\n').slice(1).join('\n').trim();
}

const KIND_LABEL = { deliverable: '交付', evidence: '证据', artifact: '产物', asset: '附件' };
export const FILE_KIND_LABEL = { markdown: 'Markdown', image: '图片', pdf: 'PDF', html: '网页', text: '文本', binary: '二进制' };

function extOf(name) {
  const match = /\.([A-Za-z0-9]{1,5})$/.exec(String(name || ''));
  return match ? match[1].toLowerCase() : '';
}

/** 产物行：点开给的是「拿这个文件怎么办」的选项，不是跳到任务子会话。 */
function artifactRow(item, { scope, id, index = 0, task = null, tab = '', when = ago }) {
  const path = String(item.path || '');
  const name = item.name || item.title || path.split(/[\\/]/).pop() || '（没有文件名）';
  const sub = [];
  const at = item.at_ms || item.created_at_ms;
  if (at) sub.push(`<span>${esc(when(at))}</span>`);
  if (task) sub.push(`<span class="dot">·</span><span>${esc(clip(task.goal, 40))}</span>`);
  if (path) sub.push(`<span class="dot">·</span><span class="path">${esc(path)}</span>`);
  const kind = KIND_LABEL[item.kind] || '';
  const attrs = path
    ? `data-act="file-menu" data-scope="${esc(scope)}" data-id="${esc(id)}" data-path="${esc(path)}" data-name="${esc(name)}" data-tab="${esc(tab)}"${task ? ` data-task="${esc(task.task_id)}" data-task-title="${esc(clip(task.goal, 26))}"` : ''}`
    : task ? `data-act="go" data-type="task" data-id="${esc(task.task_id)}" data-title="${esc(clip(task.goal, 26))}"` : '';
  const tag = attrs ? 'button' : 'div';
  const typeAttr = attrs ? ' type="button"' : '';
  return `<${tag}${typeAttr} class="row art rise" style="--i:${index}" ${attrs}>
    <span class="art-ext">${esc(extOf(name) || '文件')}</span>
    <span class="row-main">
      <span class="row-title">${esc(name)}</span>
      <span class="row-sub">${sub.join('')}</span>
    </span>
    ${kind ? `<span class="chip">${esc(kind)}</span>` : ''}
    ${path ? '<span class="art-more" aria-hidden="true">⋯</span>' : ''}
  </${tag}>`;
}

export function badge(item) {
  const tone = TONE[item.state] || 'hold';
  return `<span class="badge tone-${tone}">${esc(item.state_label || item.state || '')}</span>`;
}

function titleOf(task) {
  return clip(task.goal || task.session?.title || task.task_id, 26);
}

export function taskRow(task, index = 0) {
  const bits = [];
  if (task.space) bits.push(esc(task.space.name));
  if (task.assigned_at_ms) bits.push(`派出 ${esc(ago(task.assigned_at_ms))}`);
  if (task.completion_at_ms) bits.push(`完成 ${esc(ago(task.completion_at_ms))}`);
  return `<button type="button" class="row rise" style="--i:${index}" data-act="go" data-type="task" data-id="${esc(task.task_id)}" data-title="${esc(titleOf(task))}">
    ${badge(task)}
    <span class="row-main">
      <span class="row-title">${esc(task.goal || '（没有目标描述）')}</span>
      <span class="row-sub">${bits.map((bit, i) => (i ? `<span class="dot">·</span>${bit}` : bit)).join('')}</span>
      ${task.state_why ? `<span class="row-why">${esc(task.state_why)}</span>` : ''}
    </span>
  </button>`;
}

function needCard(need, index = 0) {
  const step = need.steps && need.steps[0];
  const options = (step && step.options) || [];
  const where = need.session
    ? (need.session.is_main ? 'Bunny 主对话' : need.session.title || '任务会话')
    : '未知会话';
  return `<div class="need rise" style="--i:${index}">
    <div class="need-head">
      <span class="badge tone-ask">等你回答</span>
      <span class="note">${esc(where)} · ${esc(ago(need.created_at_ms))}</span>
    </div>
    <div class="need-q">${esc(step && step.question ? step.question : need.headline)}</div>
    ${step && step.description ? `<div class="note need-desc">${esc(step.description)}</div>` : ''}
    ${options.length ? `<div class="need-opts">${options.map((option) => `<span class="chip">${esc(option.label)}</span>`).join('')}</div>` : ''}
    ${need.task ? `<div class="row-why">来自任务：${esc(clip(need.task.goal, 70))}${need.task.state === 'done' ? '（这个任务已经结案）' : ''}</div>` : ''}
    <div class="need-actions">
      <button type="button" class="btn primary" data-act="open-session" data-session="${esc(need.session_id)}">去 Bunny 回答</button>
      ${need.task ? `<button type="button" class="btn ghost" data-act="go" data-type="task" data-id="${esc(need.task.task_id)}" data-title="${esc(clip(need.task.goal, 26))}">看这个任务</button>` : ''}
    </div>
  </div>`;
}

function spaceCard(space, index = 0) {
  const brief = space.brief || {};
  const stats = [
    `<span class="chip">任务 ${space.task_total}</span>`,
    space.task_active ? `<span class="chip tone-live">在办 ${space.task_active}</span>` : '',
    brief.open_questions ? `<span class="chip tone-ask">待定 ${brief.open_questions}</span>` : '',
    brief.next_steps ? `<span class="chip">下一步 ${brief.next_steps}</span>` : '',
    brief.artifacts ? `<span class="chip">产物 ${brief.artifacts}</span>` : '',
    space.last_at_ms ? `<span class="chip">${esc(ago(space.last_at_ms))}</span>` : '',
  ].filter(Boolean).join('');
  return `<button type="button" class="space-card rise" style="--i:${index}" data-act="go" data-type="space" data-id="${esc(space.id)}" data-title="${esc(space.name)}">
    <div class="space-name">${esc(space.name)}</div>
    <div class="space-latest">${esc(brief.latest || space.objective || '（Bunny 还没写现状）')}</div>
    <div class="space-stats">${stats}</div>
  </button>`;
}

/* ── 概览 ───────────────────────────────────────── */
export function homeView(data) {
  const counts = data.counts || {};
  const pending = (Number(counts.waiting) || 0) + (Number(counts.reviewing) || 0);
  const doing = (Number(counts.running) || 0) + (Number(counts.queued) || 0);
  const tiles = [
    { label: '待处理', hint: '等你回答 · 待验收', value: pending, tone: 'ask', state: 'pending' },
    { label: '进行中', hint: '在跑 · 排队', value: doing, tone: 'live', state: 'doing' },
    { label: '已处理', hint: '已经结案', value: counts.done, tone: 'done', state: 'done' },
    { label: '卡住 / 换手', hint: '要人看一眼', value: counts.blocked, tone: 'bad', state: 'blocked' },
  ].map((tile, index) => `<button type="button" class="num tone-${tile.tone} ${tile.value ? '' : 'zero'} rise" style="--i:${index}"
      data-act="go" data-type="tasks" data-state="${tile.state}" data-title="${esc(tile.label)}">
      <b>${Number(tile.value) || 0}</b><span>${esc(tile.label)}</span><em>${esc(tile.hint)}</em>
    </button>`).join('');
  const foot = [
    `<span>全部任务 <b>${Number(counts.tasks) || 0}</b></span>`,
    `<span>事项 <b>${Number(counts.spaces) || 0}</b></span>`,
    Number(counts.paused) ? `<span>已暂停 <b>${Number(counts.paused)}</b></span>` : '',
    Number(counts.needs) ? `<span>需要你 <b>${Number(counts.needs)}</b></span>` : '',
  ].filter(Boolean).join('<i class="dot">·</i>');

  const today = data.today || {};
  const summary = today.summary || {};
  const needs = data.needs || [];
  const active = data.active || [];
  const recent = data.recent || [];
  const spaces = data.spaces || [];

  const todayFiles = (today.deliverables || []).slice(0, 12);
  const todayTasks = [...(today.dispatched || []), ...(today.completed || [])];
  const seen = new Set();
  const todayRows = todayTasks.filter((task) => {
    if (seen.has(task.task_id)) return false;
    seen.add(task.task_id);
    return true;
  }).slice(0, 6);

  return `
  <section class="hero rise" style="--i:0">
    <div class="hero-date">${esc(dayLabel(today.day))} · 今天 Bunny 自己汇总</div>
    <div class="hero-line">${esc(summary.line || '今天还没有记录')}</div>
    <div class="hero-stats">
      <span class="chip-stat"><b>${Number(summary.dispatched) || 0}</b>派出</span>
      <span class="chip-stat"><b>${Number(summary.completed) || 0}</b>完成</span>
      <span class="chip-stat"><b>${Number(summary.deliverables) || 0}</b>个文件</span>
      ${(summary.spaces || []).length ? `<span class="chip-stat"><b>${summary.spaces.length}</b>个事项</span>` : ''}
      <button type="button" class="chip-stat act" data-act="go" data-type="day" data-day="${esc(today.day)}" data-title="${esc(dayLabel(today.day))}">展开今天</button>
    </div>
  </section>

  ${searchCard()}

  <section class="nums" aria-label="宏观总览">${tiles}</section>
  <div class="nums-foot">${foot}</div>

  <section class="card">
    <div class="card-head">
      <h2>需要你</h2>
      ${needs.length ? `<button type="button" class="more" data-act="go" data-type="needs" data-title="需要你">全部 ${needs.length} 条</button>` : ''}
    </div>
    <div class="card-body tight">
      ${needs.length ? needs.map(needCard).join('') : '<div class="empty">Bunny 现在没有等你回答的问题</div>'}
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <h2>正在办</h2>
      <button type="button" class="more" data-act="go" data-type="tasks" data-state="active" data-title="交办">全部</button>
    </div>
    <div class="card-body tight">
      ${active.length ? `<div class="rows">${active.map(taskRow).join('')}</div>` : '<div class="empty">现在没有在办的任务</div>'}
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <h2>今天做了什么</h2>
      <button type="button" class="more" data-act="go" data-type="day" data-day="${esc(today.day)}" data-title="${esc(dayLabel(today.day))}">展开今天</button>
    </div>
    <div class="card-body tight">
      ${todayRows.length ? `<div class="rows">${todayRows.map(taskRow).join('')}</div>` : '<div class="empty">今天还没有派出或完成的任务</div>'}
    </div>
  </section>

  ${todayFiles.length ? `<section class="card">
    <div class="card-head">
      <h2>今天的交付物</h2>
      <span class="note">${todayFiles.length} 个 · 点一个看能怎么打开</span>
    </div>
    <div class="card-body tight"><div class="rows">
      ${todayFiles.map((item, index) => artifactRow(item, { scope: 'day', id: today.day, index, task: item.task, tab: 'home', when: clock })).join('')}
    </div></div>
  </section>` : ''}

  <section class="card">
    <div class="card-head">
      <h2>刚结束</h2>
      <button type="button" class="more" data-act="go" data-type="tasks" data-state="recent" data-title="刚结束">全部</button>
    </div>
    <div class="card-body tight">
      ${recent.length ? `<div class="rows">${recent.map(taskRow).join('')}</div>` : '<div class="empty">24 小时内没有刚结束的任务</div>'}
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <h2>事项</h2>
      <button type="button" class="more" data-act="go" data-type="spaces" data-title="事项">全部 ${counts.spaces || 0} 个</button>
    </div>
    <div class="card-body tight">
      ${spaces.length ? spaces.slice(0, 6).map(spaceCard).join('') : '<div class="empty">Bunny 还没建事项</div>'}
    </div>
  </section>`;
}

/* ── 需要你 ─────────────────────────────────────── */
export function needsView(data) {
  const items = data.items || [];
  return `
  <section class="card">
    <div class="card-head">
      <h2>需要你回答的问卷</h2>
      <span class="note">共 ${Number(data.total) || 0} 条 · 只列 Bunny 真挂起、等人回答的</span>
    </div>
    <div class="card-body tight">
      ${items.length ? items.map(needCard).join('') : '<div class="empty">没有等你回答的问题</div>'}
    </div>
  </section>`;
}

/* ── 交办列表 ───────────────────────────────────── */
export function tasksView(entry, data) {
  const counts = data.counts || {};
  const activeCount = (counts.running || 0) + (counts.queued || 0) + (counts.waiting || 0) + (counts.reviewing || 0) + (counts.paused || 0);
  const current = entry.params.state || 'active';
  const filters = [
    ['active', '在办', activeCount],
    ['running', '进行中', counts.running],
    ['queued', '排队中', counts.queued],
    ['waiting', '等你回答', counts.waiting],
    ['reviewing', '待验收', counts.reviewing],
    ['paused', '已暂停', counts.paused],
    ['recent', '刚结束', counts.recent],
    ['blocked', '卡住 / 换手', (counts.stalled || 0) + (counts.taken_over || 0)],
    ['done', '已完成', counts.done],
    ['all', '全部', counts.all],
  ];
  const items = data.items || [];
  const title = entry.params.title || '交办';
  return `
  <div class="filters-wrap" data-edge="none">
    <button type="button" class="filters-nav prev" data-act="filters-scroll" data-dir="-1" aria-label="向左滚动筛选" hidden>‹</button>
    <div class="filters" role="tablist">
      ${filters.map(([state, label, count]) => `<button type="button" class="filter ${state === current ? 'on' : ''}" data-act="filter" data-state="${state}">${esc(label)}<b>${Number(count) || 0}</b></button>`).join('')}
    </div>
    <button type="button" class="filters-nav next" data-act="filters-scroll" data-dir="1" aria-label="向右滚动筛选" hidden>›</button>
  </div>
  <section class="card">
    <div class="card-head">
      <h2>${esc(title)}</h2>
      <span class="note">${items.length} / ${Number(data.total) || 0} 条</span>
    </div>
    <div class="card-body tight">
      ${items.length ? `<div class="rows">${items.map(taskRow).join('')}</div>` : '<div class="empty">这个筛选下没有任务</div>'}
    </div>
  </section>`;
}

/* ── 任务详情 ───────────────────────────────────── */
function eventLabel(event) {
  const map = {
    'task.opened': '派出',
    'task.reassigned': '追加/改派',
    'task.round_ended': '一轮结束',
    'task.reported': '回报',
    'task.details_set': '补充结案信息',
    'review.finished': '验收完成',
    'task.closed': '结案',
    'task.reopened': '重新打开',
    'task.stalled': '卡住',
    'task.background_finished': '后台任务结束',
    'task.verdict_recorded': '记录结论',
    'task.verdict_delivered': '结论已送达',
  };
  return map[event.type] || event.type;
}

function eventNote(event) {
  const payload = event.payload || {};
  if (event.type === 'task.reported') return payload.reviewing ? '已回报，进入验收' : `回报：${payload.state || ''}`;
  if (event.type === 'task.round_ended') return `这一轮：${payload.state || ''}`;
  if (event.type === 'review.finished') return `验收结果：${payload.result || ''}${payload.attempt ? `（第 ${payload.attempt} 次）` : ''}`;
  if (event.type === 'task.closed') return `${payload.reason || ''}${payload.durationMs ? ` · 耗时 ${duration(payload.durationMs)}` : ''}`;
  if (event.type === 'task.reassigned') return `原因：${payload.reason || ''}`;
  if (event.type === 'task.stalled') return `原因：${payload.kind || ''}`;
  if (event.type === 'task.opened') return `${payload.assigner || ''} 派出 · ${payload.execLocation || ''}`;
  return '';
}

function planCard(task) {
  const plan = task.plan;
  if (!plan) return '';
  const percent = plan.total ? Math.round((plan.done / plan.total) * 100) : 0;
  const groups = plan.groups.map((group, index) => {
    const open = group.ended_at_ms === null;
    const items = group.items.map((item) => {
      const state = item.status === 'completed' ? 'done' : item.status === 'in_progress' ? 'doing' : '';
      const mark = item.status === 'completed' ? '✓' : item.status === 'in_progress' ? '▶' : '·';
      return `<div class="phase-item ${state}"><span class="mark">${mark}</span><span>${esc(item.content)}</span></div>`;
    }).join('');
    const range = `${clock(group.started_at_ms) || '开始'} → ${open ? '进行中' : clock(group.ended_at_ms)}`;
    const label = group.items.length > 1 ? `${group.items.length} 个阶段同一次更新标完成` : '阶段';
    return `<div class="phase rise" style="--i:${index}">
      <button type="button" class="phase-head" data-act="go" data-type="steps"
        data-task="${esc(task.task_id)}" data-from="${group.from_ms ?? group.started_at_ms ?? ''}" data-to="${group.ended_at_ms || ''}"
        data-title="阶段组 ${group.index}" data-sub="${esc(`${range} · ${group.steps} 步 · ${group.calls} 次工具调用`)}">
        <span class="phase-no">${group.index}</span>
        <span class="phase-main">
          <span class="phase-title">${esc(label)}</span>
          <span class="phase-sub">${esc(range)} · ${group.steps} 步 · ${group.calls} 次工具调用</span>
        </span>
      </button>
      <div class="phase-items">${items}</div>
    </div>`;
  }).join('');
  return `<section class="card">
    <div class="card-head">
      <h2>阶段清单</h2>
      <span class="note">${plan.done} / ${plan.total} 已完成 · 来自 Bunny 自己写的待办</span>
    </div>
    <div class="card-body">
      <div class="plan-bar"><i style="width:${percent}%"></i></div>
      ${groups}
      <div class="note">时间窗按阶段清单的更新时刻推断：上一批标完成 → 这一批标完成。点一个阶段组看这段时间里做了什么。</div>
    </div>
  </section>`;
}

function turnsCard(task) {
  const turns = task.turns || [];
  if (!turns.length) return '';
  const rows = turns.map((turn, index) => `<button type="button" class="row rise" style="--i:${index}" data-act="go" data-type="turn"
      data-task="${esc(task.task_id)}" data-turn="${esc(turn.turn_id)}" data-title="第 ${turn.index} 轮"
      data-sub="${esc(`${turn.rows} 条记录 · ${turn.tool_total} 次工具调用`)}">
      <span class="phase-no">${turn.index}</span>
      <span class="row-main">
        <span class="row-title">${esc(clip(turn.head || '（这一轮没有文字说明）', 90))}</span>
        <span class="row-sub"><span>${esc(clock(turn.started_at_ms))} → ${esc(clock(turn.ended_at_ms))}</span><span class="dot">·</span><span>${turn.rows} 条</span><span class="dot">·</span><span>${turn.tool_total} 次工具调用</span></span>
      </span>
    </button>`).join('');
  return `<section class="card">
    <div class="card-head">
      <h2>轮次</h2>
      <span class="note">${turns.length} 轮 · 点进去看这一轮的每一步</span>
    </div>
    <div class="card-body tight"><div class="rows">${rows}</div></div>
  </section>`;
}

/** 原回复定位卡：宿主只能打开会话，不能滚到某条消息，所以把那条回复的原文、时间与 id 摆出来。 */
function originCard(task) {
  const mainSession = task.main_session_id || '';
  if (!mainSession) return '';
  const origin = task.origin;
  const spaceName = task.space ? task.space.name : '';
  const spaceId = task.space ? task.space.id : '';
  const quoteAttrs = `data-act="quote" data-kind="task" data-id="${esc(task.task_id)}" data-session="${esc(task.session_id || '')}" data-title="${esc(clip(docTitle(task.goal || ''), 40))}" data-space="${esc(spaceName)}" data-space-id="${esc(spaceId)}"`;
  // 原话带着轮次、消息号和时间一起进对话框：只记得一句的时候，照着接就行。
  const originQuoteAttrs = origin
    ? `data-act="quote-origin" data-content="${esc(origin.content || '')}" data-turn="${esc(origin.turn_id || '')}" data-msg="${esc(origin.msg_id || '')}" data-at="${esc(clock(origin.created_at_ms))}" data-task-title="${esc(clip(docTitle(task.goal || ''), 40))}" data-session="${esc(task.session_id || '')}" data-space="${esc(spaceName)}" data-space-id="${esc(spaceId)}"`
    : '';
  if (!origin) {
    return `<section class="origin-card" id="origin-card">
      <div class="origin-head"><span class="origin-tag">在对话中定位</span></div>
      <div class="origin-text">主对话里没有搜到这条任务的派发回复（可能不是从主对话派出的）。</div>
      <div class="origin-actions">
        <button type="button" class="act-btn" data-act="open-session" data-session="${esc(mainSession)}">打开主对话</button>
        <button type="button" class="act-btn" ${quoteAttrs}>引用到对话框</button>
      </div>
    </section>`;
  }
  const locator = `会话 ${esc(origin.session_id)} · 轮次 ${esc(origin.turn_id || '—')} · 消息 ${esc(origin.msg_id || '—')} · ${esc(clock(origin.created_at_ms))}`;
  return `<section class="origin-card" id="origin-card">
    <div class="origin-head"><span class="origin-tag">原回复</span><span class="origin-time">${esc(clock(origin.created_at_ms))} · ${esc(ago(origin.created_at_ms))}</span></div>
    <div class="origin-text">${esc(origin.content || '（这条回复没有正文）')}</div>
    <div class="origin-meta">${locator}</div>
    <div class="origin-actions">
      <button type="button" class="act-btn" data-act="open-session" data-session="${esc(origin.session_id || mainSession)}">打开主对话</button>
      <button type="button" class="act-btn" ${quoteAttrs}>引用到对话框</button>
      ${originQuoteAttrs ? `<button type="button" class="act-btn" ${originQuoteAttrs}>把原话带进对话框</button>` : ''}
      <button type="button" class="act-btn" data-act="copy" data-copy="${esc(locator)}">复制定位信息</button>
    </div>
    <div class="origin-hint">宿主只能打开会话，不能滚到某一条回复；所以这里把那句话的原文、时间、轮次和消息号摆出来，再用「把原话带进对话框」原样带走。</div>
  </section>`;
}

export function taskView(entry, task) {
  const meta = [];
  if (task.space) meta.push(`<span class="chip">事项：${esc(task.space.name)}</span>`);
  if (task.assigned_at_ms) meta.push(`<span class="chip">派出 ${esc(ago(task.assigned_at_ms))}</span>`);
  if (task.last_activity_ms) meta.push(`<span class="chip">最后动作 ${esc(ago(task.last_activity_ms))}</span>`);
  if (task.completion_at_ms) meta.push(`<span class="chip">完成 ${esc(ago(task.completion_at_ms))}</span>`);
  if (task.session && task.session.title) meta.push(`<span class="chip">会话：${esc(clip(task.session.title, 24))}</span>`);

  const goal = String(task.goal || '').replace(/\r/g, '');
  const head = docTitle(goal) || '（没有目标描述）';
  const body = restLines(goal);
  const mainSession = task.main_session_id || '';
  const doneWhen = (task.done_when || []).map((item) => `<li>${inline(typeof item === 'string' ? item : JSON.stringify(item))}</li>`).join('');
  const events = (task.events || []).slice().reverse();
  const deliverables = task.deliverables || [];
  const closed = task.closed;
  const stats = closed ? [
    closed.rounds ? ['轮次', Number(closed.rounds) || 0] : null,
    closed.durationMs ? ['耗时', duration(closed.durationMs)] : null,
    closed.totalTokens ? ['token', Number(closed.totalTokens).toLocaleString('zh-CN')] : null,
    closed.by ? ['结案人', closed.by] : null,
  ].filter(Boolean) : [];

  return `
  <section class="card doc-card">
    <div class="doc split">
      <div class="doc-main">
        <div class="doc-head">
          ${badge(task)}
          ${task.state_why ? `<span class="doc-why">${esc(task.state_why)}</span>` : ''}
        </div>
        <h2 class="doc-title">${inline(head)}</h2>
        ${body ? `<div class="doc-body">${richText(body)}</div>` : ''}
        ${task.user_words ? `<div class="soft"><div class="soft-label">你的原话</div><div class="soft-body">${richText(task.user_words)}</div></div>` : ''}
        ${doneWhen ? `<div class="soft"><div class="soft-label">验收标准</div><ul class="checklist">${doneWhen}</ul></div>` : ''}
      </div>
      <aside class="doc-side">
        <div class="doc-meta">${meta.join('')}</div>
        <div class="doc-actions">
          ${mainSession ? `<button type="button" class="btn primary" data-act="locate" data-task="${esc(task.task_id)}" data-session="${esc(mainSession)}">在对话中定位</button>` : ''}
          <div class="doc-actions-more">
            <button type="button" class="btn ${mainSession ? 'ghost' : 'primary'}" data-act="open-session" data-session="${esc(task.session_id)}">打开任务会话</button>
            ${task.session_id ? `<button type="button" class="btn ghost" data-act="quote" data-kind="task" data-id="${esc(task.task_id)}" data-session="${esc(task.session_id)}" data-title="${esc(clip(head, 40))}" data-space="${esc(task.space ? task.space.name : '')}" data-space-id="${esc(task.space ? task.space.id : '')}">引用到对话框</button>` : ''}
            ${task.session_id ? `<button type="button" class="btn ghost" data-act="copy-link" data-kind="task" data-session="${esc(task.session_id)}" data-title="${esc(clip(head, 40))}">复制原生链接</button>` : ''}
            ${task.session_id ? `<button type="button" class="btn ghost" data-act="copy" data-copy="${esc(task.session_id)}">复制会话 ID</button>` : ''}
            ${task.space ? `<button type="button" class="btn ghost" data-act="go" data-type="space" data-id="${esc(task.space.id)}" data-title="${esc(task.space.name)}">看所属事项</button>` : ''}
            ${task.successor_task_id ? `<button type="button" class="btn ghost" data-act="go" data-type="task" data-id="${esc(task.successor_task_id)}" data-title="接手任务">看接手的任务</button>` : ''}
          </div>
        </div>
        ${mainSession ? '<div class="doc-hint">「在对话中定位」会打开 Bunny 主对话，并在下面给出那条原回复的原文与时间；「复制原生链接」给你一条能贴回对话、点开就是那个任务的 Bunny 原生链接。</div>' : ''}
      </aside>
    </div>
  </section>

  ${originCard(task)}
  ${planCard(task)}
  ${turnsCard(task)}

  ${task.completion_summary || task.review_summary || closed ? `<section class="card">
    <div class="card-head"><h2>结案</h2>${task.completion_reason ? `<span class="note">${esc(task.completion_reason)}</span>` : ''}</div>
    <div class="card-body doc">
      ${task.completion_summary ? `<div class="soft"><div class="soft-label">Bunny 的结案说明</div><div class="soft-body">${richText(task.completion_summary)}</div></div>` : ''}
      ${task.review_summary ? `<div class="soft"><div class="soft-label">验收意见</div><div class="soft-body">${richText(task.review_summary)}</div></div>` : ''}
      ${stats.length ? `<div class="stats">${stats.map(([label, value]) => `<div class="stat"><b>${esc(value)}</b><span>${esc(label)}</span></div>`).join('')}</div>` : ''}
    </div>
  </section>` : ''}

  ${deliverables.length ? `<section class="card">
    <div class="card-head"><h2>交付物</h2><span class="note">${deliverables.length} 个 · 点一个看能怎么打开</span></div>
    <div class="card-body tight"><div class="rows">
      ${deliverables.map((item, index) => artifactRow(item, { scope: 'task', id: task.task_id, index, tab: 'tasks' })).join('')}
    </div></div>
  </section>` : ''}

  <section class="card">
    <details class="fold">
      <summary>事件链 · ${events.length} 条</summary>
      <div class="fold-body">
        <div class="timeline">
          ${events.map((event) => `<div class="step k-event" style="cursor:default">
            <div class="step-head"><span class="step-kind">${esc(eventLabel(event))}</span><span>${esc(clock(event.at_ms))}</span><span>${esc(ago(event.at_ms))}</span></div>
            ${eventNote(event) ? `<div class="step-text">${esc(eventNote(event))}</div>` : ''}
          </div>`).join('')}
        </div>
      </div>
    </details>
  </section>`;
}

/* ── 步骤（阶段组 / 轮次）────────────────────────── */
function stepRow(step, taskId, index) {
  const tools = (step.tool_calls || []).map((call) => {
    const tone = call.status === 3 ? 'fail' : call.status === 2 ? 'ok' : '';
    return `<span class="tool ${tone}">${esc(call.tool_name || '工具')}${call.status_label ? ` · ${esc(call.status_label)}` : ''}</span>`;
  }).join('');
  let text = step.content || '';
  let kindLabel = 'Bunny';
  if (step.kind === 'user') kindLabel = '你';
  else if (step.kind === 'event') {
    const event = step.event || {};
    kindLabel = '事件';
    text = event.eventType === 'subagent.execution'
      ? `子代理 ${event.agent_name || ''} ${event.status === 'completed' ? '已完成' : event.status === 'started' ? '开始' : event.status || ''}`
      : (event.eventType || text);
  } else if (step.kind === 'tools') kindLabel = '工具';
  return `<button type="button" class="step k-${esc(step.kind)} rise" style="--i:${index}" data-act="go" data-type="message"
      data-task="${esc(taskId)}" data-row="${step.row_id}" data-title="${esc(`${kindLabel} ${clock(step.at_ms)}`)}">
    <span class="step-head"><span class="step-kind">${esc(kindLabel)}</span><span>${esc(clock(step.at_ms))}</span></span>
    ${text ? `<span class="step-text">${esc(text)}</span>` : ''}
    ${tools ? `<span class="step-tools">${tools}</span>` : ''}
  </button>`;
}

export function stepsView(entry, data) {
  const steps = data.steps || [];
  const taskId = entry.params.task;
  const blocks = [];
  let run = [];
  let index = 0;
  const flush = () => {
    if (!run.length) return;
    if (run.length >= 3) {
      const counts = new Map();
      for (const step of run) for (const call of step.tool_calls || []) counts.set(call.tool_name, (counts.get(call.tool_name) || 0) + 1);
      const summary = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, n]) => `${name}×${n}`).join('、');
      blocks.push(`<details class="run"><summary>连续 ${run.length} 步工具调用 · ${esc(summary)}</summary>${run.map((step) => stepRow(step, taskId, index++)).join('')}</details>`);
    } else {
      for (const step of run) blocks.push(stepRow(step, taskId, index++));
    }
    run = [];
  };
  for (const step of steps) {
    if (step.kind === 'tools') { run.push(step); continue; }
    flush();
    blocks.push(stepRow(step, taskId, index++));
  }
  flush();
  const loaded = (data.offset || 0) + steps.length;
  const more = loaded < (data.total || 0);
  return `
  <section class="card">
    <div class="card-head">
      <h2>${esc(entry.params.title || '步骤')}</h2>
      <span class="note">${esc(entry.params.sub || '')}</span>
    </div>
    <div class="card-body">
      ${steps.length ? `<div class="timeline">${blocks.join('')}</div>` : '<div class="empty">这段时间里没有记录</div>'}
      ${more ? `<button type="button" class="btn loadmore" data-act="more-steps">再看 ${Math.min(60, (data.total || 0) - loaded)} 步（已看 ${loaded} / ${data.total}）</button>` : ''}
    </div>
  </section>`;
}

/* ── 单条消息 ───────────────────────────────────── */
export function messageView(entry, data) {
  const calls = data.tool_calls || [];
  return `
  <section class="card">
    <div class="card-head">
      <h2>${esc(entry.params.title || '记录')}</h2>
      <span class="note">${esc(ago(data.at_ms))} · ${esc(clock(data.at_ms))}</span>
    </div>
    <div class="msg-block">
      ${data.content ? `<div class="msg-text">${esc(data.content)}</div>` : '<div class="note">这条记录没有正文，只有工具调用。</div>'}
    </div>
    ${data.thinking ? `<details class="fold"><summary>思考过程</summary><div class="fold-body"><div class="msg-text">${esc(data.thinking)}</div></div></details>` : ''}
    ${calls.length ? `<details class="fold" open><summary>工具调用 · ${calls.length} 次</summary><div class="fold-body">
      ${calls.map((call) => `<div class="call">
        <div class="call-head"><span class="call-name">${esc(call.tool_name || '工具')}</span>${call.status_label ? `<span class="chip">${esc(call.status_label)}</span>` : ''}</div>
        ${call.args ? `<div class="mono">${esc(call.args)}</div>` : ''}
        ${call.result ? `<details class="run" style="margin-top:6px"><summary>结果</summary><div class="mono">${esc(call.result)}</div></details>` : ''}
      </div>`).join('')}
    </div></details>` : ''}
  </section>`;
}

/* ── 事项 ───────────────────────────────────────── */
export function spacesView(data) {
  const items = data.items || [];
  return `
  <section class="card">
    <div class="card-head">
      <h2>事项</h2>
      <span class="note">${items.length} 个 · 分组全由 Bunny 自己决定</span>
    </div>
    <div class="card-body tight">
      ${items.length ? items.map(spaceCard).join('') : '<div class="empty">Bunny 还没建事项</div>'}
    </div>
  </section>`;
}

export function spaceView(entry, data) {
  const mirror = data.mirror || {};
  const block = (section) => `<div class="section-block">
    <h3>${esc(section.title)}</h3>
    ${section.items.length
    ? `<ul>${section.items.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>`
    : `<div class="body">${esc(section.body)}</div>`}
  </div>`;
  const allSections = mirror.sections || [];
  const isKey = (section) => KEY_SECTIONS.has(section.title);
  const keySections = allSections.filter(isKey).map(block).join('');
  const restSections = allSections.filter((section) => !isKey(section));
  const artifactsAll = mirror.artifacts || [];
  const artifacts = artifactsAll.slice(0, 40);
  const artifactsNote = `${artifactsAll.length} 个${artifacts.length < artifactsAll.length ? `，列前 ${artifacts.length} 个` : ''} · 点一个看能怎么打开`;
  const tasks = data.tasks || [];
  return `
  <section class="card">
    <div class="detail-head">
      <div class="detail-goal">${esc(data.name)}</div>
      ${data.objective || mirror.goal ? `<div class="quote">${esc(data.objective || mirror.goal)}</div>` : ''}
      <div class="detail-meta">
        <span class="chip">任务 ${Number(data.task_total) || 0}</span>
        ${(data.projects || []).map((project) => `<span class="chip">${esc(project)}</span>`).join('')}
        ${mirror.ok === false ? `<span class="chip tone-bad">镜像读不到</span>` : ''}
      </div>
      <div class="row-actions">
        <button type="button" class="act-btn" data-act="quote" data-kind="space" data-id="${esc(data.id)}" data-title="${esc(clip(data.name, 40))}" data-goal="${esc(clip(data.objective || mirror.goal || '', 80))}">引用到对话框</button>
        <button type="button" class="act-btn" data-act="copy-link" data-kind="space" data-id="${esc(data.id)}" data-title="${esc(clip(data.name, 40))}">复制原生链接</button>
      </div>
      <div class="doc-hint">引用后主对话里会出现一条可点的原生链接，点它就回到 Bunny「我的事项」里的这一条。</div>
    </div>
    ${keySections}
    ${restSections.length ? `<details class="fold"><summary>背景与约定 · ${restSections.map((section) => esc(section.title)).join(' / ')}</summary>
      <div class="fold-body">${restSections.map(block).join('')}</div>
    </details>` : ''}
  </section>

  <section class="card">
    <div class="card-head"><h2>任务</h2><span class="note">${tasks.length} / ${Number(data.task_total) || 0}</span></div>
    <div class="card-body tight">
      ${tasks.length ? `<div class="rows">${tasks.map(taskRow).join('')}</div>` : '<div class="empty">这个事项下还没有任务</div>'}
    </div>
  </section>

  ${artifacts.length ? `<section class="card">
    <div class="card-head"><h2>产物</h2><span class="note">${artifactsNote}</span></div>
    <div class="card-body tight"><div class="rows">
      ${artifacts.map((item, index) => artifactRow(item, { scope: 'space', id: data.id, index, tab: 'spaces' })).join('')}
    </div></div>
  </section>` : ''}`;
}

/* ── 日历 ───────────────────────────────────────── */
export function calendarView(entry, data, dayData) {
  const params = entry.params;
  const cells = [];
  for (let i = 0; i < data.first_weekday; i += 1) cells.push('<div class="day-cell empty"></div>');
  const byDay = new Map((data.days || []).map((day) => [day.day, day]));
  const todayKey = params.today;
  for (let d = 1; d <= data.days_in_month; d += 1) {
    const key = `${data.year}-${pad(data.month)}-${pad(d)}`;
    const info = byDay.get(key);
    const total = info ? info.dispatched + info.completed + (info.deliverables ? 1 : 0) : 0;
    const level = info ? Math.min(4, Math.round((total / Math.max(1, data.peak)) * 4) + (info.dispatched ? 1 : 0)) : 0;
    const bars = [0, 1, 2, 3].map((i) => `<i class="${i < level ? 'on' : ''}"></i>`).join('');
    cells.push(`<button type="button" class="day-cell ${key === todayKey ? 'today' : ''} ${key === params.day ? 'on' : ''} ${info ? '' : 'quiet'}"
      data-act="cal-day" data-day="${key}">
      <span class="d">${d}</span>
      ${info ? `<span class="n">${info.dispatched + info.completed || ''}</span>` : ''}
      <span class="bars tone-${info && info.completed ? 'done' : 'live'}">${bars}</span>
    </button>`);
  }
  const panel = dayData ? dayPanel(dayData) : '';
  return `
  <div class="cal-head">
    <div class="cal-title">${data.year} 年 ${data.month} 月</div>
    <div class="cal-nav">
      <button type="button" class="icon-btn" data-act="cal-prev" aria-label="上个月"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button>
      <button type="button" class="btn ghost" data-act="cal-today">今天</button>
      <button type="button" class="icon-btn" data-act="cal-next" aria-label="下个月"><svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg></button>
    </div>
  </div>
  <div class="cal-week">${[...WEEK].map((w) => `<span>${w}</span>`).join('')}</div>
  <div class="cal-grid">${cells.join('')}</div>
  ${panel || '<div class="empty">点一天，看 Bunny 那天做了什么</div>'}`;
}

export function dayPanel(day) {
  const summary = day.summary || {};
  const tasks = [];
  const seen = new Set();
  for (const task of [...(day.dispatched || []), ...(day.completed || [])]) {
    if (seen.has(task.task_id)) continue;
    seen.add(task.task_id);
    tasks.push(task);
  }
  const deliverables = (day.deliverables || []).slice(0, 30);
  const filesTotal = Number(summary.deliverables) || 0;
  const filesNote = `${filesTotal} 个文件${deliverables.length < filesTotal ? `，列前 ${deliverables.length} 个` : ''} · 点一个看能怎么打开`;
  const events = (day.events || []).slice(0, 80);
  const eventsTotal = Number(summary.events) || 0;
  const eventsNote = `${eventsTotal} 条动作${events.length < eventsTotal ? `，列前 ${events.length} 条` : ''}`;
  return `<div class="day-panel">
    <section class="card">
      <div class="card-head">
        <h2>${esc(dayLabel(day.day))}</h2>
        <span class="note">${esc(summary.line || '')}</span>
      </div>
      <div class="card-body tight">
        ${tasks.length ? `<div class="rows">${tasks.map(taskRow).join('')}</div>` : '<div class="empty">这天没有派出或完成的任务</div>'}
      </div>
    </section>
    ${deliverables.length ? `<section class="card">
      <div class="card-head"><h2>产出</h2><span class="note">${filesNote}</span></div>
      <div class="card-body tight"><div class="rows">
        ${deliverables.map((item, index) => artifactRow(item, { scope: 'day', id: day.day, index, task: item.task, tab: 'calendar', when: clock })).join('')}
      </div></div>
    </section>` : ''}
    ${events.length ? `<section class="card">
      <div class="card-head"><h2>动作链</h2><span class="note">${eventsNote}</span></div>
      <div class="card-body tight">
        <details class="fold"><summary>展开看 Bunny 这天每一步动作</summary>
          <div class="fold-body"><div class="rows">
            ${events.map((event) => {
    const note = eventNote(event);
    return `<button type="button" class="row" data-act="go" data-type="task" data-id="${esc(event.task_id)}" data-title="${esc(clip((event.task && event.task.goal) || '任务', 26))}">
              <span class="row-main">
                <span class="row-title">${esc(eventLabel(event))}${note ? ` · ${esc(note)}` : ''}</span>
                <span class="row-sub"><span>${esc(clock(event.at_ms))}</span>${event.task ? `<span class="dot">·</span><span>${esc(clip(event.task.goal, 40))}</span>` : ''}</span>
              </span>
            </button>`;
  }).join('')}
          </div></div>
        </details>
      </div>
    </section>` : ''}
  </div>`;
}

/* ── 搜索 ───────────────────────────────────────── */
/** 概览里的搜索入口：只放输入框和一句提示，结果开在二级页。 */
export function searchCard() {
  return `<section class="search-bar" aria-label="搜索">
    <form class="search-box" data-act="search-form">
      <div class="search-field">
        <svg class="search-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></svg>
        <input type="search" id="q" name="q" placeholder="想一件你记得的事，一句印象也行" autocomplete="off" />
      </div>
      <button type="submit" class="btn primary">找一找</button>
    </form>
    <p class="note">先在本机真实任务里捞候选，再交给 Bunny 判断哪几个最像；结果开在下一页。</p>
  </section>`;
}

export function searchView(entry, data) {
  const params = entry.params;
  const result = data || params.result;
  const busy = params.busy;
  const rows = result ? (result.results || []).map((task, index) => `<button type="button" class="row rise" style="--i:${index}" data-act="go" data-type="task" data-id="${esc(task.task_id)}" data-title="${esc(titleOf(task))}">
      ${badge(task)}
      <span class="row-main">
        <span class="row-title">${esc(task.goal || '（没有目标描述）')}</span>
        <span class="row-sub"><span>${esc(ago(task.assigned_at_ms))}</span>${task.space ? `<span class="dot">·</span><span>${esc(task.space.name)}</span>` : ''}</span>
        ${task.why ? `<span class="row-why">${esc(task.why)}</span>` : ''}
        ${task.confidence !== null && task.confidence !== undefined ? `<span class="conf">把握 <i><b style="width:${Math.round(Number(task.confidence) * 100)}%"></b></i> ${Math.round(Number(task.confidence) * 100)}%</span>` : ''}
      </span>
    </button>`).join('') : '';

  return `
  <section class="card">
    <div class="card-head">
      <h2>搜索结果</h2>
      <span class="note">${params.query ? `「${esc(params.query)}」` : '还没输入要回忆的事'}</span>
    </div>
    <div class="card-body">
      <form class="search-box" data-act="search-form">
        <input type="search" id="q" name="q" value="${esc(params.query || '')}" placeholder="比如：上次让我查站别下拉那个" autocomplete="off" />
        <button type="submit" class="btn primary" ${busy ? 'disabled' : ''}>重新找</button>
      </form>
      <div class="note">先在本机真实任务里捞候选，再交给 Bunny 判断哪几个最像；Bunny 不在就如实退回本机线索。</div>
    </div>
  </section>
  ${busy ? `<section class="card"><div class="thinking"><span class="dots"><i></i><i></i><i></i></span><span>Bunny 正在比对候选任务…</span></div></section>` : ''}
  ${result ? `<section class="card">
    <div class="card-head">
      <h2>${result.mode === 'bunny' ? 'Bunny 的判断' : '本机线索'}</h2>
      <span class="note">${esc(result.note || '')}</span>
    </div>
    <div class="card-body tight">
      ${rows ? `<div class="rows">${rows}</div>` : '<div class="empty">没找到像的任务</div>'}
    </div>
  </section>` : ''}`;
}

/* ── 首次引导 ───────────────────────────────────── */
/** 入驻引导：只在没入驻时自动出现；入驻过就只在设置里能手动再看。 */
export function onboardView(entry, data) {
  const station = data || {};
  const onboarding = station.onboarding || {};
  const bound = Boolean(station.bound);
  const factRoot = Boolean(station.fact_root_exists);
  const mirror = station.mirror || {};
  const workspace = station.workspace || '';
  const step = (state, title, text) => `<li class="onboard-step ${state}"><span class="onboard-dot"></span><div><b>${esc(title)}</b><p>${esc(text)}</p></div></li>`;
  const steps = [
    step(bound ? 'done' : 'now', '绑定工作空间', bound ? `已绑定 ${esc(workspace)}` : '还没绑定工作空间'),
    step(factRoot ? 'done' : (bound ? 'now' : 'todo'), '建立记录区', factRoot ? `记录区在 ${esc(station.fact_root || '')}` : '入驻时由 Bunny 一次建好'),
    step(mirror.ok ? 'done' : 'fail', '校验事项镜像', mirror.ok ? `镜像里有 ${Number(mirror.count) || 0} 个事项` : '事项镜像暂时读不到，入驻后会自动复查'),
  ].join('');
  return `<section class="onboard">
    <header class="onboard-head">
      <span class="onboard-badge">初次使用</span>
      <h2>把 Bunny 空间站接上你的工作空间</h2>
      <p>面板只读 Bunny 的真实任务与事项；入驻只做一次，之后打开不会再问。</p>
    </header>
    <ol class="onboard-steps">${steps}</ol>
    <label class="onboard-field"><span>工作空间目录</span>
      <input id="onboard-workspace" type="text" value="${esc(workspace || 'D:/Workspace')}" placeholder="工作空间的绝对路径" autocomplete="off" />
    </label>
    <div class="onboard-actions">
      <button type="button" class="btn primary" data-act="onboard-ask">让 Bunny 帮我入驻</button>
      <button type="button" class="btn ghost" data-act="onboard-refresh">我已入驻，刷新</button>
    </div>
    <p class="onboard-note">面板不会替你改任何文件；入驻由 Bunny 在对话里完成。${onboarding.reason ? `当前：${esc(onboarding.reason)}` : ''}</p>
  </section>`;
}

/* ── 工作空间选择器 ─────────────────────────────── */
/** 设置里的工作空间选择器：选目录、看现状，把「怎么建 / 怎么归纳」交给 Bunny。 */
export function workspaceCard(station) {
  const current = station && station.workspace ? station.workspace : '';
  return `<section class="card">
    <div class="card-head"><h2>工作空间</h2><span class="note">面板只帮你选，结构由 Bunny 在对话里建</span></div>
    <div class="card-body">
      <label class="onboard-field"><span>工作空间目录</span>
        <input id="workspace-path" type="text" value="${esc(current)}" placeholder="工作空间的绝对路径" autocomplete="off" />
      </label>
      <div class="row-actions" style="margin-top:8px">
        <button type="button" class="act-btn" data-act="workspace-pick">选择目录…</button>
        <button type="button" class="act-btn" data-act="workspace-check">看看这个目录</button>
      </div>
      <div id="workspace-status" class="ws-status"></div>
      <div class="note" style="margin-top:8px">面板不会替你建目录、不整理、不入驻：选好目录后，把「怎么建 / 怎么归纳」交给 Bunny 在对话里做。</div>
    </div>
  </section>`;
}

/** 选好目录后的体检结论与「交给 Bunny」的动作。 */
export function workspaceStatus(check) {
  if (!check) return '';
  const target = check.path || '';
  const btn = (kind, label) => `<button type="button" class="act-btn" data-act="workspace-ask" data-kind="${kind}" data-path="${esc(target)}">${esc(label)}</button>`;
  const box = (tone, title, text, actions) => `<div class="ws-box ${tone}"><b>${esc(title)}</b><p>${esc(text)}</p>${actions ? `<div class="row-actions">${actions}</div>` : ''}</div>`;
  const keep = btn('keep', '这个目录不能动，另建一个');
  switch (check.verdict) {
    case 'ready':
      return box('ok', '这个目录已经是空间站工作空间', check.is_current ? `记录区在 ${check.record_root}，就是当前绑定的那一个。` : `记录区在 ${check.record_root}，但当前绑定的不是它。`, check.is_current ? '' : btn('switch', '让 Bunny 换到这个工作空间'));
    case 'empty':
      return box('warn', '目录是空的', '里面还没有任何东西，可以让 Bunny 直接建一套空间站结构。', btn('create', '让 Bunny 建目录结构') + keep);
    case 'messy':
      return box('warn', '目录里已经有内容，但不是空间站结构', `一级有 ${Number(check.dirs) || 0} 个目录、${Number(check.files) || 0} 个文件，没有记录区。让 Bunny 先盘点再归纳，不动你的原始文件。`, btn('organize', '让 Bunny 帮我整理归纳') + keep);
    case 'missing':
      return box('warn', '这个目录还不存在', '可以让 Bunny 按空间站的结构把它建起来。', btn('create', '让 Bunny 建目录结构') + keep);
    case 'not_a_dir':
      return box('bad', '这个路径不是一个目录', '换一个目录，或者让 Bunny 另建一个新的工作空间。', btn('keep', '让 Bunny 另建一个工作空间'));
    default:
      return box('bad', '这个目录没看成', check.reason || '换一个有权限的目录再试。', '');
  }
}

/**
 * 数据来源清单：哪一块来自公开 API，哪一块只能读宿主内部结构。
 * 为什么要摆在明面上：宿主内部表的结构随时可能变，藏起来等于骗人。
 */
export function provenanceCard(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return '';
  const tag = (source) => source === 'public'
    ? '<span class="src-tag src-public">公开 API</span>'
    : '<span class="src-tag src-internal">内部结构</span>';
  return `
  <section class="card">
    <div class="card-head"><h2>数据来自哪</h2><span class="note">公开 API 是契约，内部结构随时可能变</span></div>
    <div class="card-body">
      ${list.map((row) => `<div class="src-row">
        <div class="src-label">${esc(row.label || row.key)}</div>
        ${tag(row.source)}
        <div class="src-api">${row.api ? esc(row.api) : '暂无公开接口'}</div>
      </div>`).join('')}
      <div class="note" style="margin-top:8px">标「内部结构」的：宿主更新后可能读不到，面板会如实显示读不到，不会假装有。</div>
    </div>
  </section>`;
}

/**
 * 对话名册：只走公开 API（session.list），一行宿主内部数据都没读。
 * 这是「不依赖内部 schema 也能展示什么」的正面答案。
 */
export function conversationsView(data) {
  const items = data.items || [];
  const status = data.status || {};
  const tone = { running: 'live', error: 'bad', aborted: 'bad', idle: 'wait' };
  const rows = items.map((item) => `
    <div class="row">
      <div class="row-main">
        <div class="row-title">${esc(item.title || item.session_id)}</div>
        <div class="row-sub">
          ${item.agent ? `<span class="chip">${esc(item.agent)}</span>` : ''}
          ${item.status ? `<span class="badge tone-${tone[item.status] || 'hold'}">${esc(item.status)}</span>` : ''}
          ${item.updated_at_ms ? `<span class="chip">${esc(ago(item.updated_at_ms))}</span>` : ''}
        </div>
      </div>
    </div>`).join('');
  return `
  <section class="card">
    <div class="card-head"><h2>最近的对话</h2><span class="note">来自 session.list()，公开 API</span></div>
    <div class="card-body">
      ${data.error ? `<div class="note" style="margin-bottom:8px">宿主没给出对话名册：${esc(data.error)}</div>` : ''}
      ${rows || '<div class="empty">宿主还没给出对话名册</div>'}
      ${items.length ? `<div class="note" style="margin-top:8px">共 ${Number(data.total) || items.length} 条 · 宿主只给最近更新的 ${items.length} 条</div>` : ''}
    </div>
  </section>`;
}

/* ── 设置 ───────────────────────────────────────── */
export function settingsView(entry, data, prefs) {
  const sources = data.sources || {};
  const host = data.host || {};
  const station = data.station || {};
  const line = (ok, text, extra) => `<div class="status-line"><span class="${ok ? 'ok' : 'no'}">${ok ? '●' : '●'}</span><span>${esc(text)}</span>${extra ? `<span class="note">${esc(extra)}</span>` : ''}</div>`;
  const lastSearch = data.last_search || {};
  return `
  <section class="card">
    <div class="card-head"><h2>外观</h2><span class="note">只影响这个面板</span></div>
    <div class="card-body">
      <div class="set-row">
        <div><div class="label">主题</div><div class="hint">跟随系统 / 浅色 / 深色</div></div>
        <div class="seg">
          ${[['auto', '跟随'], ['light', '浅'], ['dark', '深']].map(([value, label]) => `<button type="button" class="${(prefs.theme || 'auto') === value ? 'on' : ''}" data-act="theme" data-value="${value}">${label}</button>`).join('')}
        </div>
      </div>
      <div class="set-row">
        <div><div class="label">打开时先看</div><div class="hint">下次打开面板的默认页</div></div>
        <div class="seg">
          ${[['home', '概览'], ['tasks', '交办'], ['calendar', '日历']].map(([value, label]) => `<button type="button" class="${(prefs.default_tab || 'home') === value ? 'on' : ''}" data-act="default-tab" data-value="${value}">${label}</button>`).join('')}
        </div>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="card-head"><h2>数据源</h2><span class="note">面板只读，不写 Bunny 任何东西</span></div>
    <div class="card-body">
      ${line(sources.bunny && sources.bunny.ok, '任务库 bunny.sqlite', sources.bunny && sources.bunny.error ? sources.bunny.error : '~/.minimax/bunny/data')}
      ${line(sources.runtime && sources.runtime.ok, '会话库 runtime-state.sqlite', sources.runtime && sources.runtime.error ? sources.runtime.error : '~/.minimax/v2/sqlite')}
      ${line(sources.mirror && sources.mirror.ok, '事项镜像 spaces/', '~/.minimax/bunny/spaces')}
      <div class="note" style="margin-top:8px">任务 ${Number((data.counts || {}).all) || 0} 个 · 事项 ${Number((data.counts || {}).spaces) || 0} 个</div>
    </div>
  </section>

  ${provenanceCard(data.data_sources)}

  <section class="card">
    <div class="card-head"><h2>宿主能力</h2><span class="note">决定搜索能不能交给 Bunny 调研</span></div>
    <div class="card-body">
      ${line(host.has_agent, 'Bunny 调研（agent.run）', host.has_agent ? '可用' : '当前环境不可用，搜索退回本机线索')}
      ${line(host.has_session, '会话读取（session）', host.has_session ? '可用' : '当前环境不可用')}
      ${lastSearch.at ? `<div class="note" style="margin-top:8px">最近一次搜索：${esc(lastSearch.mode === 'bunny' ? 'Bunny 判断' : '本机线索')} · ${esc(ago(lastSearch.at))}${lastSearch.note ? ` · ${esc(lastSearch.note)}` : ''}</div>` : ''}
    </div>
  </section>

  <section class="card">
    <div class="card-head"><h2>空间站</h2><span class="note">入驻状态与引导</span></div>
    <div class="card-body">
      ${line(Boolean(station.bound), '工作空间绑定', station.bound ? station.workspace : '还没入驻')}
      ${line(Boolean(station.fact_root_exists), '记录区', station.fact_root_exists ? station.fact_root : '还没建')}
      <div class="row-actions" style="margin-top:10px">
        <button type="button" class="act-btn" data-act="go" data-type="onboard" data-title="入驻引导">查看入驻引导</button>
      </div>
    </div>
  </section>

  ${workspaceCard(station)}

  <section class="card">
    <div class="card-head"><h2>关于</h2></div>
    <div class="card-body">
      <div class="note">Bunny 空间站面板 · 插件 ${esc(data.plugin_id || 'bunny-space-station')}。任务状态、阶段时间窗都是只读派生，不是 Bunny 的官方枚举；页面会标明依据。</div>
    </div>
  </section>`;
}

/* ── 产物预览 ───────────────────────────────────── */
export function fileView(entry, data) {
  const params = entry.params || {};
  const name = data.name || params.name || '（没有文件名）';
  const kind = data.kind || 'binary';
  const kindLabel = FILE_KIND_LABEL[kind] || '文件';
  const filePath = data.path || params.path || '';
  const meta = [
    kindLabel,
    data.exists ? sizeOf(data.size) : '',
    data.mtime_ms ? `${clock(data.mtime_ms)} · ${ago(data.mtime_ms)}` : '',
  ].filter(Boolean);
  const attrs = `data-scope="${esc(params.scope || '')}" data-id="${esc(params.id || '')}" data-path="${esc(filePath)}"`;
  const head = `
  <section class="card doc-card">
    <div class="doc split">
      <div class="doc-main">
        <div class="doc-head"><span class="badge tone-hold">${esc(kindLabel)}</span></div>
        <h2 class="doc-title">${esc(name)}</h2>
        ${filePath ? `<div class="file-path">${esc(filePath)}</div>` : ''}
      </div>
      <aside class="doc-side">
        <div class="doc-meta">${meta.map((item) => `<span class="chip">${esc(item)}</span>`).join('')}</div>
        <div class="doc-actions">
          <button type="button" class="btn primary" data-act="file-open" ${attrs}>用系统默认程序打开</button>
          <button type="button" class="btn ghost" data-act="file-reveal" ${attrs}>在文件夹中显示</button>
          <button type="button" class="btn ghost" data-act="file-panel" ${attrs}>在右侧面板打开</button>
          <button type="button" class="btn ghost" data-act="copy" data-copy="${esc(filePath)}">复制路径</button>
        </div>
      </aside>
    </div>
  </section>`;

  if (!data.exists) {
    return `${head}
  <section class="card">
    <div class="card-body">
      <div class="empty">${esc(data.reason || '文件已经不在原位置')}</div>
      <div class="note" style="margin-top:8px">面板只按 Bunny 记下来的路径找文件；Bunny 挪过位置的话，这里就读不到了。</div>
    </div>
  </section>`;
  }
  if (!data.previewable) {
    return `${head}
  <section class="card">
    <div class="card-body">
      <div class="empty">${esc(data.reason || '这种格式面板不预览')}</div>
      <div class="note" style="margin-top:8px">可以直接用系统默认程序打开，或者在文件夹里找到它。</div>
    </div>
  </section>`;
  }

  let body = '';
  if (kind === 'markdown') body = `<div class="doc-body page">${richText(data.text || '')}</div>`;
  else if (kind === 'html') body = '<iframe class="file-frame" sandbox data-file-srcdoc title="产物预览"></iframe>';
  else if (kind === 'image') body = `<img class="file-img" data-file-raw alt="${esc(name)}" />`;
  else if (kind === 'pdf') body = `<iframe class="file-frame tall" data-file-raw title="${esc(name)}"></iframe>
      <div class="note" style="margin-top:8px">PDF 用的是浏览器自带的阅读器；如果这里一片空白，就用系统默认程序打开。</div>`;
  else body = `<pre class="file-text">${esc(data.text || '')}</pre>`;

  return `${head}
  <section class="card">
    <div class="card-body">${body}</div>
  </section>`;
}

/* ── 骨架与错误 ─────────────────────────────────── */
export function skeletonView() {
  return `<div class="skeleton"><i></i><i></i><i></i><i></i></div>`;
}

export function errorView(error) {
  const message = error && error.message ? error.message : '读不到数据';
  const sources = error && error.sources ? error.sources : null;
  return `<section class="card">
    <div class="card-head"><h2>读不到</h2></div>
    <div class="card-body">
      <div class="note">${esc(message)}</div>
      ${sources ? `<div class="note" style="margin-top:8px">任务库：${sources.bunny && sources.bunny.ok ? '正常' : esc((sources.bunny && sources.bunny.error) || '不可用')} · 会话库：${sources.runtime && sources.runtime.ok ? '正常' : esc((sources.runtime && sources.runtime.error) || '不可用')}</div>` : ''}
      <button type="button" class="btn" data-act="refresh" style="margin-top:10px">再试一次</button>
    </div>
  </section>`;
}

import { GATES, VERDICTS, evaluate, buildReport, countAnswered } from '/engine.js';

const CATEGORIES = ['职业', '投资', '合作', '选型', '上马项目', '一次性大额', '其他'];
const OUTCOMES = [
  { v: '', l: '尚未复盘' },
  { v: 'success', l: '按预期' },
  { v: 'partial', l: '部分达成' },
  { v: 'fail', l: '失败' },
  { v: 'pending', l: '仍进行中' },
];

const VIEW_KEY = 'premortem.view.v1';

const state = {
  decisions: [],
  selectedId: null,
  view: 'editor',
  draft: null,
  saveState: 'idle',
  savedAt: '',
  error: '',
  calibration: null,
};

const dom = {
  main: document.getElementById('main'),
  ledger: document.getElementById('ledger'),
  btnNew: document.getElementById('btn-new'),
  btnCalibration: document.getElementById('btn-calibration'),
  dialog: document.getElementById('confirm-dialog'),
  dialogText: document.getElementById('confirm-text'),
  dialogOk: document.getElementById('confirm-ok'),
  dialogCancel: document.getElementById('confirm-cancel'),
};

let saveTimer = null;
let pendingConfirm = null;

/* ------------------------------ 工具 ------------------------------ */

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function verdictOf(decision) {
  if (!decision) return { verdict: 'incomplete', counts: { red: 0, amber: 0, green: 0, answered: 0, total: GATES.length } };
  if (decision.snapshot && decision.snapshot.verdict) {
    return {
      verdict: decision.snapshot.verdict,
      counts: decision.snapshot.counts || { red: 0, amber: 0, green: 0, answered: 0, total: GATES.length },
    };
  }
  return evaluate(decision.inputs || {});
}

function levelLabel(level) {
  if (level === 'red') return '红灯';
  if (level === 'amber') return '黄灯';
  if (level === 'green') return '绿灯';
  return '未开始';
}

function levelClass(level) {
  return `pill pill-${level === 'incomplete' ? 'none' : level}`;
}

/* ------------------------------ API ------------------------------ */

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || 'GET',
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new Error((payload && payload.error) || `请求失败 ${response.status}`);
  }
  return payload;
}

async function loadDecisions() {
  const data = await api('/api/decisions');
  state.decisions = data.decisions || [];
}

async function createDecision() {
  const created = await api('/api/decisions', {
    method: 'POST',
    body: { title: '未命名决策', category: '其他' },
  });
  state.decisions.push(created.decision);
  state.selectedId = created.decision.id;
  state.draft = cloneDecision(created.decision);
  state.view = 'editor';
  persistView();
  render();
}

function cloneDecision(decision) {
  return JSON.parse(JSON.stringify(decision));
}

/* ------------------------------ 视图状态 ------------------------------ */

function persistView() {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ selectedId: state.selectedId, view: state.view }));
  } catch {
    /* 视图偏好写不进去不影响主流程 */
  }
}

function restoreView() {
  try {
    const raw = localStorage.getItem(VIEW_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved && typeof saved === 'object') {
      state.selectedId = saved.selectedId || null;
      state.view = saved.view === 'calibration' ? 'calibration' : 'editor';
    }
  } catch {
    /* 忽略损坏的视图状态 */
  }
}

/* ------------------------------ 渲染 ------------------------------ */

function render() {
  renderLedger();
  dom.btnCalibration.setAttribute('aria-pressed', state.view === 'calibration' ? 'true' : 'false');
  dom.btnCalibration.textContent = state.view === 'calibration' ? '回到预判' : '校准统计';
  if (state.view === 'calibration') {
    renderCalibration();
  } else {
    renderEditor();
  }
}

function renderLedger() {
  if (state.decisions.length === 0) {
    dom.ledger.innerHTML = '<li class="muted" style="padding:8px 10px">还没有决策</li>';
    return;
  }
  const sorted = [...state.decisions].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  dom.ledger.innerHTML = sorted
    .map((decision) => {
      const v = verdictOf(decision);
      const current = decision.id === state.selectedId ? 'true' : 'false';
      return `<li>
        <button type="button" data-select-id="${escapeHtml(decision.id)}" aria-current="${current}">
          <span class="row-1">
            <span class="name">${escapeHtml(decision.title || '未命名决策')}</span>
            <span class="${levelClass(v.verdict)}">${levelLabel(v.verdict)}</span>
          </span>
          <span class="meta">${escapeHtml(decision.category || '其他')} · ${escapeHtml(fmtDate(decision.updatedAt))}</span>
        </button>
      </li>`;
    })
    .join('');
}

function renderEditor() {
  const decision = state.draft;
  if (!decision) {
    dom.main.innerHTML = `<section class="empty">
      <h2>还没有决策</h2>
      <p class="muted">先写下你正在纠结的那个决定，然后逐条过闸门。13 道闸门覆盖：出局风险、可逆性、信息时序、知识半衰期、失败预演、证伪句、他人失败归因、错配配置、互惠预付、探索余量，以及三条防偏误闸门。</p>
      <button type="button" class="btn btn-primary" data-action="new">新建决策</button>
    </section>`;
    return;
  }

  const evaluation = evaluate(decision.inputs || {});
  const counts = evaluation.counts;

  dom.main.innerHTML = `
    <section class="card">
      <header>
        <h2>决策</h2>
        <span class="savestate" id="savestate" role="status" data-state="${escapeHtml(state.saveState)}">${escapeHtml(saveStateText())}</span>
      </header>
      <div class="decision-head">
        <div class="field">
          <label for="decision-title">标题</label>
          <input type="text" id="decision-title" data-meta="title" value="${escapeHtml(decision.title || '')}" placeholder="例：要不要接下这个长期合作" />
        </div>
        <div class="field">
          <label for="decision-category">类别</label>
          <select id="decision-category" data-meta="category">
            ${CATEGORIES.map((c) => `<option value="${escapeHtml(c)}"${c === decision.category ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('')}
          </select>
        </div>
        <div class="full row">
          <button type="button" class="btn" data-action="export">导出报告</button>
          <button type="button" class="btn" data-action="copy">复制报告</button>
          <span class="spacer"></span>
          <button type="button" class="btn btn-danger" data-action="delete">删除这个决策</button>
        </div>
      </div>
    </section>

    <section class="verdict" id="verdict" data-level="${escapeHtml(evaluation.verdict)}" aria-live="polite">
      <div class="verdict-head">
        <span class="big">${escapeHtml(evaluation.verdictLabel)}</span>
        <span class="headline">${escapeHtml(evaluation.headline)}</span>
        <span class="counts">
          <span class="pill pill-red">红灯 ${counts.red}</span>
          <span class="pill pill-amber">黄灯 ${counts.amber}</span>
          <span class="pill pill-green">绿灯 ${counts.green}</span>
          <span class="pill">已答 ${counts.answered}/${counts.total} 项</span>
        </span>
      </div>
      <div>
        <p class="muted" style="margin:0 0 8px">现在该做的事</p>
        <ul class="action-list" id="action-list">${renderActions(evaluation)}</ul>
      </div>
    </section>

    <section class="gates" id="gates" aria-label="闸门清单">
      ${GATES.map((gate, index) => renderGate(gate, index, decision.inputs || {})).join('')}
    </section>

    <section class="card">
      <header>
        <h2>事后校准</h2>
        <span class="muted">把结果填回来，闸门才会被证伪</span>
      </header>
      <div class="decision-head">
        <div class="field">
          <label for="outcome-result">实际结果</label>
          <select id="outcome-result" data-outcome="result">
            ${OUTCOMES.map((o) => `<option value="${escapeHtml(o.v)}"${o.v === (decision.outcome && decision.outcome.result) ? ' selected' : ''}>${escapeHtml(o.l)}</option>`).join('')}
          </select>
        </div>
        <div class="field wide">
          <label for="outcome-notes">复盘备注</label>
          <textarea id="outcome-notes" data-outcome="notes" placeholder="哪条闸门说对了？哪条是马后炮？">${escapeHtml((decision.outcome && decision.outcome.notes) || '')}</textarea>
        </div>
      </div>
      <p class="muted" style="margin-top:12px">选择结果并保存后，这里会进入「校准统计」：按闸门统计判红命中率和绿灯翻车率。样本少的时候不要过度解读。</p>
    </section>
  `;
}

function renderActions(evaluation) {
  if (evaluation.actions.length === 0) {
    return '<li><span class="n">—</span><span>没有需要修的红灯或黄灯。保持复检节奏即可。</span></li>';
  }
  return evaluation.actions
    .map(
      (a, i) => `<li>
        <span class="n">${i + 1}</span>
        <span><span class="label">${escapeHtml(a.title)}</span>：${escapeHtml(a.action)}</span>
      </li>`,
    )
    .join('');
}

function renderGate(gate, index, inputs) {
  const result = gate.evaluate(inputs, { answered: countAnswered(inputs) });
  return `<article class="gate" id="gate-${escapeHtml(gate.id)}" data-level="${escapeHtml(result.level)}" data-gate="${escapeHtml(gate.id)}">
    <header>
      <span class="idx">${String(index + 1).padStart(2, '0')}</span>
      <h3>${escapeHtml(gate.title)}</h3>
      <span class="source">${escapeHtml(gate.source)}</span>
      <span class="spacer"></span>
      <span class="${levelClass(result.level)}" data-role="pill">${levelLabel(result.level)}</span>
    </header>
    <p class="judgement" data-role="judgement">${escapeHtml(result.why)}</p>
    ${result.action ? `<p class="action" data-role="action">${escapeHtml(result.action)}</p>` : '<p class="action" data-role="action" hidden></p>'}
    <div class="fields">${gate.fields.map((field) => renderField(gate.id, field, inputs)).join('')}</div>
  </article>`;
}

function renderField(gateId, field, inputs) {
  if (field.type === 'list') {
    const items = Array.isArray(inputs[field.key]) ? inputs[field.key] : [];
    return `<div class="field wide list-field" data-list-key="${escapeHtml(field.key)}">
      <span class="hint">${escapeHtml(field.label)}</span>
      <div class="list-items" data-role="items">
        ${items
          .map(
            (item, index) => `<div class="list-item" data-index="${index}">
            ${field.itemFields.map((sub) => renderControl(gateId, field.key, sub, item[sub.key], index)).join('')}
            <button type="button" class="btn btn-sm btn-danger" data-action="remove-item" data-list-key="${escapeHtml(field.key)}" data-index="${index}" aria-label="删除第 ${index + 1} 条">删除</button>
          </div>`,
          )
          .join('')}
      </div>
      <button type="button" class="btn btn-sm" data-action="add-item" data-list-key="${escapeHtml(field.key)}">${escapeHtml(field.addLabel || '加一条')}</button>
    </div>`;
  }
  return renderControl(gateId, field.key, field, inputs[field.key]);
}

function renderControl(gateId, listKey, field, value, index) {
  const id = index === undefined ? `f_${gateId}_${field.key}` : `f_${gateId}_${listKey}_${index}_${field.key}`;
  const attrs =
    index === undefined
      ? `data-field-key="${escapeHtml(field.key)}"`
      : `data-list-key="${escapeHtml(listKey)}" data-index="${index}" data-item-key="${escapeHtml(field.key)}"`;
  const hint = field.hint ? `<span class="hint">${escapeHtml(field.hint)}</span>` : '';
  let control = '';
  if (field.type === 'select') {
    const options = (field.options || [])
      .map((o) => `<option value="${escapeHtml(o.v)}"${String(o.v) === String(value ?? '') ? ' selected' : ''}>${escapeHtml(o.l)}</option>`)
      .join('');
    control = `<select id="${id}" ${attrs}>${options}</select>`;
  } else if (field.type === 'textarea') {
    control = `<textarea id="${id}" ${attrs} placeholder="${escapeHtml(field.placeholder || '')}">${escapeHtml(value ?? '')}</textarea>`;
  } else if (field.type === 'number') {
    control = `<input type="number" id="${id}" ${attrs} min="0" step="1" value="${escapeHtml(value ?? '')}" placeholder="${escapeHtml(field.placeholder || '')}" />`;
  } else {
    control = `<input type="text" id="${id}" ${attrs} value="${escapeHtml(value ?? '')}" placeholder="${escapeHtml(field.placeholder || '')}" />`;
  }
  const wide = field.type === 'textarea' ? ' wide' : '';
  return `<div class="field${wide}">
    <label for="${id}">${escapeHtml(field.label)}</label>
    ${control}
    ${hint}
  </div>`;
}

function renderCalibration() {
  const data = state.calibration;
  if (!data) {
    dom.main.innerHTML = '<section class="empty"><p class="muted">正在读取校准数据…</p></section>';
    return;
  }
  const buckets = data.verdictBuckets || { red: { n: 0, fail: 0 }, amber: { n: 0, fail: 0 }, green: { n: 0, fail: 0 } };
  const redHit = buckets.red.n ? buckets.red.fail / buckets.red.n : null;
  const greenMiss = buckets.green.n ? buckets.green.fail / buckets.green.n : null;
  const pct = (v) => (v === null ? '—' : `${Math.round(v * 100)}%`);

  dom.main.innerHTML = `
    <section class="card">
      <header>
        <h2>闸门校准</h2>
        <span class="muted">已复盘 ${data.n} 条，待复盘 ${data.pending} 条</span>
      </header>
      <div class="kpis">
        <div class="kpi"><div class="k">复盘样本</div><div class="v">${data.n}</div></div>
        <div class="kpi"><div class="k">红灯判中率</div><div class="v">${pct(redHit)}</div><div class="muted">判红且确实失败</div></div>
        <div class="kpi"><div class="k">绿灯翻车率</div><div class="v">${pct(greenMiss)}</div><div class="muted">判绿却失败</div></div>
        <div class="kpi"><div class="k">黄灯样本</div><div class="v">${buckets.amber.n}</div><div class="muted">判黄后失败 ${buckets.amber.fail}</div></div>
      </div>
      <p class="muted" style="margin-top:12px">
        这张表是给自己用的对账台账：红灯判中率低，说明闸门在喊狼来了；绿灯翻车率高，说明闸门太宽松。样本少于 5 条时，任何比例都先当噪声看。
      </p>
    </section>

    <section class="card">
      <header>
        <h2>每道闸门的区分度</h2>
        <span class="muted">区分度 = 判红失败率 − 判绿失败率，越大越有用</span>
      </header>
      ${
        data.n === 0
          ? '<div class="empty"><p class="muted">还没有已复盘的决策。先在预判页填一次判断，做完之后回来填结果，这里就有数了。</p></div>'
          : `<div class="table-wrap">
        <table>
          <caption class="muted" style="caption-side:bottom;text-align:left;padding:8px 12px">红/绿两列分别是该闸门判红、判绿时的样本数与其中失败的数量。</caption>
          <thead>
            <tr>
              <th scope="col">闸门</th>
              <th scope="col">判红（失败/样本）</th>
              <th scope="col">判绿（失败/样本）</th>
              <th scope="col">区分度</th>
              <th scope="col">样本</th>
            </tr>
          </thead>
          <tbody>
            ${data.gates
              .map(
                (g) => `<tr>
              <td>${escapeHtml(g.title)}</td>
              <td class="num">${g.red.fail} / ${g.red.n}</td>
              <td class="num">${g.green.fail} / ${g.green.n}</td>
              <td class="num">${g.lift === null ? '—' : pct(g.lift)}</td>
              <td class="num">${g.samples}</td>
            </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>`
      }
    </section>
  `;
}

/* ------------------------------ 交互 ------------------------------ */

function saveStateText() {
  if (state.saveState === 'saving') return '保存中…';
  if (state.saveState === 'saved') return `已保存 ${fmtDate(state.savedAt)}`;
  if (state.saveState === 'error') return state.error || '保存失败';
  return '所有改动会自动保存';
}

function setSaveState(next, detail) {
  state.saveState = next;
  if (next === 'saved') state.savedAt = new Date().toISOString();
  if (detail) state.error = detail;
  const node = document.getElementById('savestate');
  if (node) {
    node.dataset.state = next;
    node.textContent = saveStateText();
  }
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void persistDraft();
  }, 600);
}

async function persistDraft() {
  if (!state.draft) return;
  const draft = state.draft;
  setSaveState('saving');
  try {
    const payload = await api(`/api/decisions/${encodeURIComponent(draft.id)}`, {
      method: 'PUT',
      body: {
        title: draft.title,
        category: draft.category,
        inputs: draft.inputs,
        outcome: draft.outcome,
      },
    });
    const updated = payload.decision;
    const index = state.decisions.findIndex((d) => d.id === updated.id);
    if (index !== -1) state.decisions[index] = updated;
    state.draft = cloneDecision(updated);
    setSaveState('saved');
    renderLedger();
    const node = document.getElementById('savestate');
    if (node) node.textContent = saveStateText();
  } catch (error) {
    setSaveState('error', `保存失败：${error.message}`);
  }
}

function refreshEvaluationUI() {
  const decision = state.draft;
  if (!decision) return;
  const evaluation = evaluate(decision.inputs || {});
  const verdict = document.getElementById('verdict');
  if (verdict) {
    verdict.dataset.level = evaluation.verdict;
    const big = verdict.querySelector('.big');
    const headline = verdict.querySelector('.headline');
    if (big) big.textContent = evaluation.verdictLabel;
    if (headline) headline.textContent = evaluation.headline;
    const pills = verdict.querySelectorAll('.counts .pill');
    if (pills.length >= 4) {
      pills[0].textContent = `红灯 ${evaluation.counts.red}`;
      pills[1].textContent = `黄灯 ${evaluation.counts.amber}`;
      pills[2].textContent = `绿灯 ${evaluation.counts.green}`;
      pills[3].textContent = `已答 ${evaluation.counts.answered}/${evaluation.counts.total} 项`;
    }
    const list = document.getElementById('action-list');
    if (list) list.innerHTML = renderActions(evaluation);
  }

  for (const gate of GATES) {
    const node = document.getElementById(`gate-${gate.id}`);
    if (!node) continue;
    const result = gate.evaluate(decision.inputs || {}, { answered: countAnswered(decision.inputs || {}) });
    node.dataset.level = result.level;
    const pill = node.querySelector('[data-role="pill"]');
    if (pill) {
      pill.className = levelClass(result.level);
      pill.textContent = levelLabel(result.level);
    }
    const judgement = node.querySelector('[data-role="judgement"]');
    if (judgement) judgement.textContent = result.why;
    const action = node.querySelector('[data-role="action"]');
    if (action) {
      action.textContent = result.action || '';
      action.hidden = !result.action;
    }
  }
}

function handleInput(event) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const decision = state.draft;
  if (!decision) return;

  if (target.dataset.meta === 'title') {
    decision.title = target.value;
    scheduleSave();
    return;
  }
  if (target.dataset.meta === 'category') {
    decision.category = target.value;
    scheduleSave();
    return;
  }
  if (target.dataset.outcome === 'result' || target.dataset.outcome === 'notes') {
    decision.outcome = decision.outcome || { result: '', notes: '', filledAt: '' };
    decision.outcome[target.dataset.outcome] = target.value;
    scheduleSave();
    return;
  }
  if (target.dataset.fieldKey) {
    decision.inputs = decision.inputs || {};
    decision.inputs[target.dataset.fieldKey] = target.value;
    refreshEvaluationUI();
    scheduleSave();
    return;
  }
  if (target.dataset.listKey && target.dataset.itemKey) {
    const listKey = target.dataset.listKey;
    const index = Number(target.dataset.index);
    const items = Array.isArray(decision.inputs[listKey]) ? decision.inputs[listKey] : [];
    if (items[index]) {
      items[index][target.dataset.itemKey] = target.value;
      decision.inputs[listKey] = items;
      refreshEvaluationUI();
      scheduleSave();
    }
  }
}

function handleListAction(action, listKey, index) {
  const decision = state.draft;
  if (!decision) return;
  const items = Array.isArray(decision.inputs[listKey]) ? decision.inputs[listKey] : [];
  if (action === 'add-item') {
    items.push({});
  } else if (action === 'remove-item') {
    items.splice(index, 1);
  }
  decision.inputs[listKey] = items;
  refreshEvaluationUI();
  scheduleSave();
  const gate = GATES.find((g) => g.fields.some((f) => f.key === listKey));
  if (!gate) return;
  const container = document.querySelector(`[data-list-key="${listKey}"]`);
  if (!container) return;
  const holder = container.querySelector('[data-role="items"]');
  if (!holder) return;
  holder.innerHTML = items
    .map(
      (item, i) => `<div class="list-item" data-index="${i}">
      ${gate.fields
        .find((f) => f.key === listKey)
        .itemFields.map((sub) => renderControl(gate.id, listKey, sub, item[sub.key], i))
        .join('')}
      <button type="button" class="btn btn-sm btn-danger" data-action="remove-item" data-list-key="${escapeHtml(listKey)}" data-index="${i}" aria-label="删除第 ${i + 1} 条">删除</button>
    </div>`,
    )
    .join('');
}

function reportMarkdown() {
  if (!state.draft) return '';
  return buildReport(state.draft, evaluate(state.draft.inputs || {}));
}

async function exportReport() {
  const markdown = reportMarkdown();
  if (!markdown) return;
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `预判-${(state.draft.title || '未命名决策').replace(/[\\/:*?"<>|]/g, '_')}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function copyReport() {
  const markdown = reportMarkdown();
  if (!markdown) return;
  try {
    await navigator.clipboard.writeText(markdown);
    flash('报告已复制到剪贴板');
  } catch {
    flash('复制失败，请改用「导出报告」');
  }
}

let flashTimer = null;
function flash(message) {
  let node = document.getElementById('flash');
  if (!node) {
    node = document.createElement('div');
    node.id = 'flash';
    node.setAttribute('role', 'status');
    node.style.cssText =
      'position:fixed;left:50%;transform:translateX(-50%);bottom:24px;padding:8px 16px;border-radius:8px;background:#171717;color:#fff;font-size:13px;z-index:50;box-shadow:0 0 20px rgb(10 10 10 / 18%)';
    document.body.appendChild(node);
  }
  node.textContent = message;
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    node.remove();
  }, 2600);
}

function askDelete(decision) {
  pendingConfirm = async () => {
    await api(`/api/decisions/${encodeURIComponent(decision.id)}`, { method: 'DELETE' });
    state.decisions = state.decisions.filter((d) => d.id !== decision.id);
    state.draft = null;
    state.selectedId = state.decisions.length ? state.decisions[0].id : null;
    if (state.selectedId) {
      const next = state.decisions.find((d) => d.id === state.selectedId);
      state.draft = next ? cloneDecision(next) : null;
    }
    persistView();
    render();
    flash('决策已删除');
  };
  dom.dialogText.textContent = `「${decision.title || '未命名决策'}」及其闸门记录会被永久删除，这一步不可撤销。`;
  dom.dialog.showModal();
}

/* ------------------------------ 事件绑定 ------------------------------ */

dom.main.addEventListener('input', handleInput);
dom.main.addEventListener('change', handleInput);
dom.main.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const action = target.dataset.action;
  if (action === 'new') {
    void createDecision();
    return;
  }
  if (action === 'add-item' || action === 'remove-item') {
    handleListAction(action, target.dataset.listKey, Number(target.dataset.index));
    return;
  }
  if (action === 'export') {
    void exportReport();
    return;
  }
  if (action === 'copy') {
    void copyReport();
    return;
  }
  if (action === 'delete' && state.draft) {
    askDelete(state.draft);
  }
});

dom.ledger.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const button = target.closest('button[data-select-id]');
  if (!button) return;
  const id = button.getAttribute('data-select-id');
  const decision = state.decisions.find((d) => d.id === id);
  if (!decision) return;
  if (state.draft && state.draft.id === id) return;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    void persistDraft();
  }
  state.selectedId = id;
  state.draft = cloneDecision(decision);
  state.saveState = 'idle';
  persistView();
  render();
});

dom.btnNew.addEventListener('click', () => {
  void createDecision();
});

dom.btnCalibration.addEventListener('click', async () => {
  if (state.view === 'calibration') {
    state.view = 'editor';
    persistView();
    render();
    return;
  }
  state.view = 'calibration';
  persistView();
  render();
  try {
    state.calibration = await api('/api/calibration');
  } catch (error) {
    state.calibration = { n: 0, pending: 0, verdictBuckets: { red: { n: 0, fail: 0 }, amber: { n: 0, fail: 0 }, green: { n: 0, fail: 0 } }, gates: [] };
  }
  if (state.view === 'calibration') renderCalibration();
});

dom.dialogCancel.addEventListener('click', () => {
  pendingConfirm = null;
  dom.dialog.close();
});

dom.dialogOk.addEventListener('click', () => {
  const run = pendingConfirm;
  pendingConfirm = null;
  dom.dialog.close();
  if (run) void run();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    persistView();
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      void persistDraft();
    }
  }
});

/* ------------------------------ 启动 ------------------------------ */

async function boot() {
  restoreView();
  try {
    await loadDecisions();
  } catch (error) {
    state.error = `读取台账失败：${error.message}`;
  }
  if (state.selectedId) {
    const found = state.decisions.find((d) => d.id === state.selectedId);
    state.selectedId = found ? found.id : null;
  }
  if (!state.selectedId && state.decisions.length) {
    state.selectedId = state.decisions[0].id;
  }
  const found = state.decisions.find((d) => d.id === state.selectedId);
  state.draft = found ? cloneDecision(found) : null;
  render();
}

void boot();

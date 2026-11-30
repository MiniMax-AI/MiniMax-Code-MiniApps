'use strict';

(function () {
  const state = {
    boot: null,
    requirement: null,
    mode: 'accuracy',
    result: null,
    sort: { key: 'composite', dir: 'desc' },
    filters: { q: '', role: 'all', method: 'all', grade: 'all' },
    saved: [],
  };

  const $ = (id) => document.getElementById(id);
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };
  const numOr = (v, fb) => {
    const n = Number(v);
    return Number.isFinite(n) && v !== '' && v !== null ? n : fb;
  };

  function toast(message, kind) {
    const root = $('toast-root');
    root.innerHTML = '';
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    if (kind === 'error') el.style.background = 'var(--mcode-danger)';
    if (kind === 'ok') el.style.background = 'var(--mcode-success)';
    root.appendChild(el);
    setTimeout(() => { if (root.contains(el)) root.removeChild(el); }, 3200);
  }

  function setStatus(el, message, kind) {
    el.className = 'status' + (kind ? ' ' + kind : '');
    el.textContent = message;
  }

  function showDialog(title, bodyHtml, actions) {
    const root = $('dialog-root');
    root.innerHTML = '';
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    const dialog = document.createElement('div');
    dialog.className = 'dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', title);
    const h = document.createElement('h2');
    h.textContent = title;
    dialog.appendChild(h);
    const body = document.createElement('div');
    body.innerHTML = bodyHtml;
    dialog.appendChild(body);
    const bar = document.createElement('div');
    bar.className = 'dialog-actions';
    for (const a of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = a.label;
      if (a.primary) b.className = 'primary';
      b.addEventListener('click', () => {
        if (a.onClick) a.onClick();
        if (a.keepOpen !== true) closeDialog();
      });
      bar.appendChild(b);
    }
    dialog.appendChild(bar);
    backdrop.appendChild(dialog);
    root.appendChild(backdrop);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeDialog(); });
    const onKey = (e) => { if (e.key === 'Escape') { closeDialog(); document.removeEventListener('keydown', onKey); } };
    document.addEventListener('keydown', onKey);
    const focusable = dialog.querySelector('button');
    if (focusable) focusable.focus();
    dialog.dataset.restoreFocus = '1';
  }
  function closeDialog() {
    const root = $('dialog-root');
    root.innerHTML = '';
  }

  async function api(path, options) {
    const res = await fetch(path, Object.assign({ headers: { 'content-type': 'application/json' } }, options || {}));
    let data = null;
    try { data = await res.json(); } catch (e) { data = { error: 'bad_response' }; }
    if (!res.ok) {
      throw new Error((data && data.message) || ('请求失败（HTTP ' + res.status + '）'));
    }
    return data;
  }

  function fillForm(req) {
    $('f-project').value = req.projectName || '';
    $('f-gear').value = req.gearClass || '';
    $('f-judgement').value = req.judgementType;
    $('f-module').value = req.moduleMm;
    $('f-diameter').value = req.diameterMm;
    $('f-face').value = req.faceWidthMm;
    $('f-tolerance').value = req.toleranceUm;
    $('f-volume').value = req.annualVolume;
    $('f-final').checked = !!req.needsFinalAcceptance;
    $('f-len').value = req.space.lengthM;
    $('f-wid').value = req.space.widthM;
    $('f-hei').value = req.space.heightM;
    $('f-load').value = req.space.loadKg;
    $('f-power').value = req.space.powerKw;
    $('f-door').value = req.space.doorWidthMm;
    $('f-temp').value = req.environment.tempC;
    $('f-stab').value = req.environment.tempStabilityK;
    $('f-hum').value = req.environment.humidityPct;
    $('f-vib').value = req.environment.vibration;
    $('f-clean').value = req.environment.cleanliness;
    $('f-budget').value = req.budget.amount;
    $('a-mpe').checked = !!req.acceptance.mpeRequired;
    $('a-trace').checked = !!req.acceptance.requireTraceability;
    $('a-grr').checked = !!req.acceptance.requireGrR;
    $('a-cal').checked = !!req.acceptance.requireThirdPartyCalibration;
    $('a-notes').value = req.acceptance.notes || '';
    const methods = req.methods || [];
    document.querySelectorAll('input[name="method"]').forEach((cb) => {
      cb.checked = methods.includes(cb.value);
    });
    updateJudgementHint();
  }

  function readForm() {
    const methods = Array.from(document.querySelectorAll('input[name="method"]:checked')).map((cb) => cb.value);
    return {
      projectName: $('f-project').value.trim(),
      gearClass: $('f-gear').value.trim(),
      judgementType: $('f-judgement').value,
      moduleMm: numOr($('f-module').value, null),
      diameterMm: numOr($('f-diameter').value, null),
      faceWidthMm: numOr($('f-face').value, null),
      toleranceUm: numOr($('f-tolerance').value, null),
      annualVolume: numOr($('f-volume').value, null),
      needsFinalAcceptance: $('f-final').checked,
      methods: methods.length ? methods : ['contact', 'non-contact', 'hybrid'],
      space: {
        lengthM: numOr($('f-len').value, null),
        widthM: numOr($('f-wid').value, null),
        heightM: numOr($('f-hei').value, null),
        loadKg: numOr($('f-load').value, null),
        powerKw: numOr($('f-power').value, null),
        doorWidthMm: numOr($('f-door').value, null),
      },
      environment: {
        tempC: numOr($('f-temp').value, null),
        tempStabilityK: numOr($('f-stab').value, null),
        humidityPct: numOr($('f-hum').value, null),
        vibration: $('f-vib').value,
        cleanliness: $('f-clean').value.trim(),
      },
      budget: { amount: numOr($('f-budget').value, null), currency: 'CNY', includesInstallation: true },
      acceptance: {
        mpeRequired: $('a-mpe').checked,
        uncertaintyRatio: 0.1,
        requireTraceability: $('a-trace').checked,
        requireGrR: $('a-grr').checked,
        requireThirdPartyCalibration: $('a-cal').checked,
        notes: $('a-notes').value.trim(),
      },
    };
  }

  function updateJudgementHint() {
    const jt = state.boot && state.boot.judgementTypes[$('f-judgement').value];
    $('judgement-hint').textContent = jt ? jt.note : '';
  }

  function roleOf(row) {
    if (row.eligible) return 'primary';
    if (row.complementary) return 'complementary';
    return 'excluded';
  }

  function visibleRows() {
    if (!state.result) return [];
    const f = state.filters;
    const q = f.q.trim().toLowerCase();
    let rows = state.result.ranked.filter((r) => {
      if (f.role !== 'all' && roleOf(r) !== f.role) return false;
      if (f.method !== 'all' && r.method !== f.method) return false;
      if (f.grade === 'verified' && !r.verifiedFlag) return false;
      if (f.grade === 'pending' && r.pendingVerification === 0) return false;
      if (q) {
        const hay = [r.brand, r.model, r.name, r.role, r.methodLabel,
          (r.scenarios || []).join(' '), (r.features || []).join(' ')].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const key = state.sort.key;
    const dir = state.sort.dir === 'asc' ? 1 : -1;
    const val = (r) => {
      if (key === 'name') return r.brand + ' ' + r.model;
      if (key === 'method') return r.method;
      if (key === 'composite') return r.composite;
      return r.scores[key].score;
    };
    rows = rows.slice().sort((a, b) => {
      const va = val(a); const vb = val(b);
      if (typeof va === 'string') return va.localeCompare(vb, 'zh-CN') * dir;
      return (va - vb) * dir;
    });
    return rows;
  }

  function renderCompare() {
    const body = $('compare-body');
    const rows = visibleRows();
    body.innerHTML = '';
    if (!rows.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 11;
      td.innerHTML = '<div class="empty"><p>没有符合当前筛选条件的设备。</p><p class="hint">请放宽角色、原理或证据等级筛选。</p></div>';
      tr.appendChild(td);
      body.appendChild(tr);
      $('compare-count').textContent = '显示 0 / 共 ' + (state.result ? state.result.ranked.length : 0) + ' 台';
      return;
    }
    for (const r of rows) {
      const tr = document.createElement('tr');
      const role = roleOf(r);
      const roleBadge = role === 'primary'
        ? '<span class="badge ok">主设备候选</span>'
        : (role === 'complementary' ? '<span class="badge info">配套设备</span>' : '<span class="badge warn">不满足约束</span>');
      const gradeBadge = r.verifiedFlag
        ? '<span class="badge ok">A/B 级</span>'
        : '<span class="badge warn">待核实</span>';
      const stability = (r.scores.stability.notes || []).slice(0, 3).map(esc).join('；');
      const scenarios = (r.scenarios || []).slice(0, 2).map(esc).join('；');
      const limits = (r.limits || []).slice(0, 1).map(esc).join('；');
      const failures = r.hardFailures.length
        ? '<div class="badge warn" style="display:block;margin-top:4px;white-space:normal">' + r.hardFailures.map(esc).join('；') + '</div>'
        : '';
      const evidence = r.evidence.map((e) =>
        '<div class="hint"><span class="badge ' + (e.grade === 'A' || e.grade === 'B' ? 'ok' : 'warn') + '">' + esc(e.grade) + '</span> ' + esc(e.source.slice(0, 60)) + '</div>'
      ).join('');
      tr.innerHTML =
        '<td><div class="dev-name">' + esc(r.brand) + ' ' + esc(r.model) + '</div>'
        + '<div class="dev-model">' + esc(r.name) + '</div>' + roleBadge + '</td>'
        + '<td>' + esc(r.methodLabel) + '<div class="dev-model">' + esc(r.role) + '</div></td>'
        + '<td>' + esc(r.standard || '待核实') + '<div class="dev-model">' + esc(r.uncertaintyNote || '') + '</div></td>'
        + '<td class="num">' + esc(r.scores.accuracy.score) + '</td>'
        + '<td class="num">' + esc(r.scores.stability.score) + '</td>'
        + '<td class="num">' + esc(r.scores.fit.score) + '</td>'
        + '<td class="num">' + esc(r.scores.cost.score) + '</td>'
        + '<td class="num"><strong>' + esc(r.composite) + '</strong></td>'
        + '<td>' + stability + '<div class="dev-model">' + esc((r.features || [])[0] || '') + '</div></td>'
        + '<td>' + scenarios + (limits ? '<div class="dev-model">限制：' + limits + '</div>' : '') + '</td>'
        + '<td>' + gradeBadge + failures + evidence + '</td>';
      body.appendChild(tr);
    }
    const total = state.result ? state.result.ranked.length : 0;
    $('compare-count').textContent = '显示 ' + rows.length + ' / 共 ' + total + ' 台'
      + '　|　决策模式：' + state.result.mode.label
      + '（精度 ' + state.result.mode.weights.accuracy + ' / 稳定性 ' + state.result.mode.weights.stability
      + ' / 适配 ' + state.result.mode.weights.fit + ' / 成本 ' + state.result.mode.weights.cost + '）';
  }

  function renderRecommend() {
    const kpis = $('rec-kpis');
    const body = $('rec-body');
    kpis.innerHTML = '';
    body.innerHTML = '';
    if (!state.result) {
      body.innerHTML = '<div class="card"><div class="empty"><p>尚未生成方案建议。</p></div></div>';
      return;
    }
    const s = state.result.summary;
    const items = [
      ['推荐主设备', s.topName || '无', s.topScore !== null ? '综合分 ' + s.topScore : ''],
      ['主设备候选', s.eligible + ' 台', '满足全部硬约束'],
      ['配套设备', s.complementary + ' 台', '承担其他任务角色'],
      ['候选设备池', s.total + ' 台', '含 ' + s.excluded + ' 台不满足约束'],
    ];
    for (const [k, v, sub] of items) {
      const d = document.createElement('div');
      d.className = 'kpi';
      d.innerHTML = '<div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + (sub ? ' <small>' + esc(sub) + '</small>' : '') + '</div>';
      kpis.appendChild(d);
    }

    const cfg = state.result.configuration;
    if (!cfg) {
      body.innerHTML = '<div class="card"><div class="empty"><p>当前需求下没有满足全部硬约束的设备。</p>'
        + '<p class="hint">可放宽空间、预算或判定类型，或换用更宽松的目标允差。</p></div></div>';
      return;
    }

    const primary = state.result.ranked.find((r) => r.id === cfg.primary.id);
    const rec = document.createElement('div');
    rec.className = 'rec';
    let html = '<h3>' + esc(cfg.primary.name) + '</h3><div class="role">' + esc(cfg.primary.role) + '　|　综合分 '
      + esc(primary ? primary.composite : '—') + '　|　模式 ' + esc(state.result.mode.label) + '</div>';
    if (primary) {
      html += '<ul>';
      for (const n of primary.scores.accuracy.notes) html += '<li>精度：' + esc(n) + '</li>';
      for (const n of primary.scores.stability.notes.slice(0, 3)) html += '<li>稳定性：' + esc(n) + '</li>';
      for (const n of primary.scores.fit.notes.slice(0, 2)) html += '<li>适配：' + esc(n) + '</li>';
      html += '</ul>';
    }
    rec.innerHTML = html;
    body.appendChild(rec);

    if (cfg.alternates.length) {
      const alt = document.createElement('div');
      alt.className = 'rec';
      alt.innerHTML = '<h3>备选主设备</h3><ul>'
        + cfg.alternates.map((a) => '<li><strong>' + esc(a.name) + '</strong>（综合分 ' + esc(a.composite) + '）— ' + esc(a.role) + '</li>').join('')
        + '</ul>';
      body.appendChild(alt);
    }

    if (cfg.complementary.length) {
      const comp = document.createElement('div');
      comp.className = 'rec';
      comp.innerHTML = '<h3>配套设备角色</h3><ul>'
        + cfg.complementary.map((c) => '<li><strong>' + esc(c.name) + '</strong> — 可承担：' + esc(c.serves)
          + (c.warnings && c.warnings.length ? '<div class="dev-model">约束提示：' + esc(c.warnings.join('；')) + '</div>' : '') + '</li>').join('')
        + '</ul>';
      body.appendChild(comp);
    }

    if (cfg.incompatible.length) {
      const inc = document.createElement('div');
      inc.className = 'rec';
      inc.innerHTML = '<h3>不满足硬约束</h3><ul>'
        + cfg.incompatible.map((c) => '<li><strong>' + esc(c.name) + '</strong><div class="dev-model">' + esc(c.reasons.join('；')) + '</div></li>').join('')
        + '</ul>';
      body.appendChild(inc);
    }

    const warn = document.createElement('div');
    warn.className = 'notice warn';
    warn.innerHTML = '<strong>结论口径</strong>：标称 MPE 为 ISO 10360-2 长度测量最大允许误差，不等同于 ISO 14253-1 要求的判定不确定度；'
      + 'ISO 齿轮检测标准尚未定义光学方法，光学方案的最终判定权须由企业规范或客户认可取得。价格一律待核实（厂商询价制）。'
      + '本表为选型辅助，最终结论须以实际配置的校准、比对与 GR&R 报告为准。';
    body.appendChild(warn);
  }

  function renderConfig() {
    const body = $('config-body');
    body.innerHTML = '';
    const cfg = state.result && state.result.configuration;
    if (!cfg) {
      body.innerHTML = '<div class="card"><div class="empty"><p>尚未生成配置清单。</p></div></div>';
      return;
    }
    const section = (title, items, note) => {
      const card = document.createElement('div');
      card.className = 'card';
      let h = '<h2>' + esc(title) + '</h2>';
      if (note) h += '<p class="hint">' + esc(note) + '</p>';
      h += items.map((i) =>
        '<div class="cfg-item"><div class="k">' + esc(i.item) + (i.required ? ' <span class="badge warn">必备</span>' : ' <span class="badge muted">建议</span>') + '</div>'
        + '<div><div class="s">' + esc(i.spec) + '</div><div class="b">依据：' + esc(i.basis) + '</div></div></div>'
      ).join('');
      card.innerHTML = h;
      body.appendChild(card);
    };
    section('主设备', [{
      item: cfg.primary.name,
      spec: cfg.primary.role,
      basis: '按 ' + state.result.mode.label + ' 模式综合评分排序，满足全部硬约束',
      required: true,
    }], null);
    section('场地配置清单', cfg.site, '据设备外形尺寸、承重与安装要求推导；标注「待核实」者需向厂商索取三维包络。');
    section('环境配置清单', cfg.environment, '据设备标定温度区间与测量原理推导。');
    section('辅助设备与验收要求', cfg.aux, '按你勾选的验收指标生成；光学方案额外要求多边形化误差与点间距数据。');
  }

  function renderSaved() {
    const body = $('saved-body');
    body.innerHTML = '';
    if (!state.saved.length) {
      body.innerHTML = '<div class="empty"><p>尚未保存任何方案。</p><p class="hint">在「方案建议」页保存当前需求后，会出现在这里。</p></div>';
      return;
    }
    for (const r of state.saved) {
      const div = document.createElement('div');
      div.className = 'saved-item';
      const req = r.requirement || {};
      div.innerHTML = '<div><div>' + esc(req.projectName || '未命名方案') + '</div>'
        + '<div class="meta">' + esc(req.gearClass || '') + ' · ' + esc(req.diameterMm || '—') + ' mm / '
        + esc(req.toleranceUm || '—') + ' µm · 模式 ' + esc(r.mode || 'accuracy') + '</div></div>';
      const bar = document.createElement('div');
      bar.className = 'head-actions';
      const load = document.createElement('button');
      load.className = 'small';
      load.type = 'button';
      load.textContent = '载入';
      load.addEventListener('click', () => {
        state.requirement = JSON.parse(JSON.stringify(req));
        state.mode = r.mode || 'accuracy';
        fillForm(state.requirement);
        updateModeButtons();
        analyze();
        toast('已载入方案', 'ok');
      });
      const del = document.createElement('button');
      del.className = 'small';
      del.type = 'button';
      del.textContent = '删除';
      del.addEventListener('click', async () => {
        try {
          await api('/api/requirements/' + encodeURIComponent(r.id), { method: 'DELETE' });
          await loadSaved();
          toast('已删除', 'ok');
        } catch (e) {
          toast('删除失败：' + e.message, 'error');
        }
      });
      bar.appendChild(load);
      bar.appendChild(del);
      div.appendChild(bar);
      body.appendChild(div);
    }
  }

  function updateModeButtons() {
    $('mode-accuracy').setAttribute('aria-pressed', String(state.mode === 'accuracy'));
    $('mode-stability').setAttribute('aria-pressed', String(state.mode === 'stability'));
  }

  async function analyze() {
    const status = $('compare-status');
    setStatus(status, '正在计算方案…');
    const btn = $('btn-analyze');
    btn.disabled = true;
    try {
      const data = await api('/api/analyze', {
        method: 'POST',
        body: JSON.stringify({ requirement: state.requirement || readForm(), mode: state.mode }),
      });
      state.requirement = data.requirement;
      state.result = data.result;
      setStatus(status, '已更新：' + data.result.summary.total + ' 台候选，'
        + data.result.summary.eligible + ' 台满足硬约束，'
        + data.result.summary.complementary + ' 台作为配套。', 'ok');
      renderCompare();
      renderRecommend();
      renderConfig();
    } catch (e) {
      setStatus(status, '计算失败：' + e.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function loadSaved() {
    try {
      const data = await api('/api/requirements');
      state.saved = data.requirements || [];
      renderSaved();
    } catch (e) {
      state.saved = [];
      renderSaved();
    }
  }

  async function doExport(format) {
    try {
      const data = await api('/api/export', {
        method: 'POST',
        body: JSON.stringify({ requirement: state.requirement || readForm(), mode: state.mode, format }),
      });
      const blob = new Blob([data.content], { type: data.mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('已导出 ' + data.filename, 'ok');
    } catch (e) {
      toast('导出失败：' + e.message, 'error');
    }
  }

  async function doRefresh() {
    const btn = $('btn-refresh');
    btn.disabled = true;
    const original = btn.innerHTML;
    btn.innerHTML = '<span class="spinner" aria-hidden="true"></span> 正在抓取…';
    try {
      const ids = (state.result ? state.result.ranked : []).slice(0, 3).map((r) => r.id);
      if (!ids.length) throw new Error('尚无设备可刷新');
      const data = await api('/api/refresh', { method: 'POST', body: JSON.stringify({ deviceIds: ids }) });
      let html = '<p class="hint">在线刷新为可选辅助，内置核实库的值不会被覆盖。以下为抓取到的页面片段，请人工比对。</p>';
      for (const r of data.results) {
        html += '<h3 style="font-size:14px;margin:14px 0 6px">' + esc(r.deviceId) + '</h3>';
        if (r.ok) {
          html += '<p class="hint">' + esc(r.note) + '</p>';
          if (r.hits && r.hits.length) {
            html += '<pre>' + esc(r.hits.join('\n')) + '</pre>';
          }
        } else {
          html += '<p class="status error">' + esc(r.reason) + '</p>';
          for (const a of (r.attempts || [])) {
            html += '<p class="hint">' + esc(a.url) + ' — ' + esc(a.error || ('HTTP ' + a.status)) + '</p>';
          }
        }
      }
      showDialog('在线刷新结果', html, [{ label: '关闭', primary: true }]);
      toast('刷新完成', 'ok');
    } catch (e) {
      toast('刷新失败：' + e.message, 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = original;
    }
  }

  function switchTab(name) {
    const map = { compare: 'tab-compare', recommend: 'tab-recommend', config: 'tab-config', saved: 'tab-saved' };
    const panels = { compare: 'panel-compare', recommend: 'panel-recommend', config: 'panel-config', saved: 'panel-saved' };
    for (const key of Object.keys(map)) {
      const isActive = key === name;
      $(map[key]).setAttribute('aria-selected', String(isActive));
      $(panels[key]).hidden = !isActive;
    }
  }

  function bind() {
    $('req-form').addEventListener('submit', (e) => {
      e.preventDefault();
      state.requirement = readForm();
      analyze();
    });
    $('btn-reset').addEventListener('click', () => {
      state.requirement = JSON.parse(JSON.stringify(state.boot.defaultRequirement));
      fillForm(state.requirement);
      analyze();
      toast('已恢复缺省值', 'ok');
    });
    $('f-judgement').addEventListener('change', updateJudgementHint);
    $('mode-accuracy').addEventListener('click', () => {
      state.mode = 'accuracy'; updateModeButtons(); analyze();
    });
    $('mode-stability').addEventListener('click', () => {
      state.mode = 'stability'; updateModeButtons(); analyze();
    });
    $('q-search').addEventListener('input', (e) => { state.filters.q = e.target.value; renderCompare(); });
    $('f-filter-role').addEventListener('change', (e) => { state.filters.role = e.target.value; renderCompare(); });
    $('f-filter-method').addEventListener('change', (e) => { state.filters.method = e.target.value; renderCompare(); });
    $('f-filter-grade').addEventListener('change', (e) => { state.filters.grade = e.target.value; renderCompare(); });
    document.querySelectorAll('th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (state.sort.key === key) state.sort.dir = state.sort.dir === 'desc' ? 'asc' : 'desc';
        else { state.sort.key = key; state.sort.dir = key === 'name' || key === 'method' ? 'asc' : 'desc'; }
        renderCompare();
      });
    });
    $('btn-export-html').addEventListener('click', () => doExport('html'));
    $('btn-export-md').addEventListener('click', () => doExport('markdown'));
    $('btn-refresh').addEventListener('click', doRefresh);
    ['tab-compare', 'tab-recommend', 'tab-config', 'tab-saved'].forEach((id) => {
      $(id).addEventListener('click', () => {
        switchTab(id.replace('tab-', ''));
        if (id === 'tab-saved') loadSaved();
      });
    });
  }

  async function init() {
    const globalStatus = $('global-status');
    try {
      const boot = await api('/api/bootstrap');
      state.boot = boot;
      state.saved = boot.storedRequirements || [];
      const sel = $('f-judgement');
      sel.innerHTML = '';
      for (const key of Object.keys(boot.judgementTypes)) {
        const jt = boot.judgementTypes[key];
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = jt.label;
        sel.appendChild(opt);
      }
      state.requirement = JSON.parse(JSON.stringify(boot.defaultRequirement));
      fillForm(state.requirement);
      bind();
      renderSaved();
      await analyze();
      if (boot.stateError) {
        globalStatus.className = 'notice err';
        globalStatus.textContent = boot.stateError;
      } else {
        globalStatus.className = 'notice';
        globalStatus.innerHTML = '<strong>数据口径</strong>：内置核实库共 ' + boot.devices.length
          + ' 台候选设备，证据分级 A=原厂一手页面、B=权威二手、C=经销商转述、D=推断或待核实；'
          + '抓取时间 ' + esc(boot.evidenceRetrievedAt) + '。价格一律为待核实（厂商询价制，无公开报价源）。'
          + '「在线刷新规格」为可选辅助，失败时自动保留内置数据。';
      }
    } catch (e) {
      globalStatus.className = 'notice err';
      globalStatus.textContent = '初始化失败：' + e.message;
    }
  }

  init();
})();

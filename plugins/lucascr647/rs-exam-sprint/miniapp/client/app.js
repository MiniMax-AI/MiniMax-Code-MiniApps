/* ============================================================
   遥感数字图像处理 · 期末冲刺台 — Client
   ============================================================ */
(() => {
  'use strict';

  const LS_KEY = 'rs-exam-sprint:state:v1';
  const LS_PROGRESS = 'rs-exam-sprint:progress:v1';
  const CODE_MARK = '\u0000';

  const state = {
    view: 'overview',
    lastView: 'overview',
    content: null,
    progress: {},
    open: new Set(),
    activeChapter: '',
    filters: {
      questions: { text: '', chapter: 'all', type: 'all', onlyTodo: false },
      notes: { text: '' },
    },
  };

  const el = {
    root: document.getElementById('view-root'),
    navList: document.getElementById('nav-list'),
    chapterList: document.getElementById('chapter-list'),
    search: document.getElementById('search'),
    searchClear: document.getElementById('search-clear'),
    themeToggle: document.getElementById('theme-toggle'),
    toast: document.getElementById('toast'),
    progressNum: document.getElementById('progress-num'),
    progressFill: document.getElementById('progress-fill'),
    progressBar: document.getElementById('progress-bar'),
    countQuestions: document.getElementById('count-questions'),
    countNotes: document.getElementById('count-notes'),
  };

  let index = [];
  let toastTimer = null;

  /* ---------------- utilities ---------------- */

  const esc = (s) =>
    String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  function highlight(text, needle) {
    if (!needle) return esc(text);
    const lower = text.toLowerCase();
    const target = needle.toLowerCase();
    let out = '';
    let from = 0;
    let at = lower.indexOf(target, from);
    while (at !== -1) {
      out += esc(text.slice(from, at));
      out += '<mark>' + esc(text.slice(at, at + target.length)) + '</mark>';
      from = at + target.length;
      at = lower.indexOf(target, from);
    }
    out += esc(text.slice(from));
    return out;
  }

  function plainText(text) {
    return String(text || '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => {
        const t = line.trim();
        if (t.charAt(0) === '|' && t.charAt(t.length - 1) === '|') {
          if (/^[\s\-:|]+$/.test(t)) return '';
          return t
            .slice(1, -1)
            .split('|')
            .map((c) => c.trim())
            .filter(Boolean)
            .join(' · ');
        }
        return line;
      })
      .join('\n')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1');
  }

  function snippet(text, needle, len) {
    const size = len || 90;
    const src = plainText(text);
    if (!needle) return src.slice(0, size * 2);
    const at = src.toLowerCase().indexOf(needle.toLowerCase());
    if (at === -1) return src.slice(0, size * 2);
    const start = Math.max(0, at - size);
    const raw = src.slice(start, start + size * 2).replace(/\s+/g, ' ');
    return (start > 0 ? '…' : '') + raw + (start + size * 2 < src.length ? '…' : '');
  }

  function toast(message) {
    if (!el.toast) return;
    el.toast.textContent = message;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 1800);
  }

  /* ---------------- markdown ---------------- */

  function inlineMd(src) {
    let text = esc(src);
    const codes = [];
    text = text.replace(/`([^`]+)`/g, (_, code) => {
      codes.push(code);
      return CODE_MARK + (codes.length - 1) + CODE_MARK;
    });
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/(^|[^\w*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    text = text.replace(
      new RegExp(CODE_MARK + '(\\d+)' + CODE_MARK, 'g'),
      (_, i) => '<code>' + codes[Number(i)] + '</code>'
    );
    return text;
  }

  function renderTable(rows) {
    const parsed = rows.map((row) =>
      row
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((cell) => cell.trim())
    );
    const head = parsed[0] || [];
    const hasSep =
      parsed.length > 1 && parsed[1].every((c) => /^:?-{2,}:?$/.test(c.replace(/\s/g, '')));
    const body = hasSep ? parsed.slice(2) : parsed.slice(1);
    const out = ['<div class="table-wrap"><table><thead><tr>'];
    head.forEach((cell) => out.push('<th>' + inlineMd(cell) + '</th>'));
    out.push('</tr></thead><tbody>');
    body.forEach((row) => {
      out.push('<tr>');
      for (let i = 0; i < head.length; i += 1) {
        out.push('<td>' + inlineMd(row[i] == null ? '' : row[i]) + '</td>');
      }
      out.push('</tr>');
    });
    out.push('</tbody></table></div>');
    return out.join('');
  }

  function collectList(lines, start, itemRe) {
    const items = [];
    let i = start;
    while (i < lines.length) {
      const match = itemRe.exec(lines[i]);
      if (match) {
        items.push({ indent: match[1].length, text: match[2] });
        i += 1;
        continue;
      }
      if (
        items.length &&
        /^\s{2,}\S/.test(lines[i]) &&
        !/^(#{1,6}\s|```|\||>|\s*[-*+]\s|\s*\d+[.)]\s)/.test(lines[i])
      ) {
        items[items.length - 1].text += ' ' + lines[i].trim();
        i += 1;
        continue;
      }
      break;
    }
    return [items, i];
  }

  function renderList(items, ordered) {
    if (!items.length) return '';
    const base = Math.min.apply(null, items.map((it) => it.indent));
    const nodes = items.map((it) => ({
      level: Math.max(0, Math.round((it.indent - base) / 2)),
      text: it.text,
    }));
    let out = ordered ? '<ol>' : '<ul>';
    let prev = -1;
    nodes.forEach((n) => {
      if (prev === -1) {
        out += '<li>' + inlineMd(n.text);
      } else if (n.level > prev) {
        out += '<ul><li>' + inlineMd(n.text);
      } else if (n.level === prev) {
        out += '</li><li>' + inlineMd(n.text);
      } else {
        out += '</li>';
        for (let k = prev; k > n.level; k -= 1) out += '</ul></li>';
        out += '<li>' + inlineMd(n.text);
      }
      prev = n.level;
    });
    out += '</li>';
    for (let k = prev; k > 0; k -= 1) out += '</ul></li>';
    out += ordered ? '</ol>' : '</ul>';
    return out;
  }

  function md(src) {
    if (!src) return '';
    const lines = String(src).replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (/^```/.test(line)) {
        const buf = [];
        i += 1;
        while (i < lines.length && !/^```/.test(lines[i])) {
          buf.push(lines[i]);
          i += 1;
        }
        i += 1;
        out.push('<pre class="code"><code>' + esc(buf.join('\n')) + '</code></pre>');
        continue;
      }

      if (/^\s*\|/.test(line)) {
        const rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) {
          rows.push(lines[i]);
          i += 1;
        }
        out.push(renderTable(rows));
        continue;
      }

      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        const level = heading[1].length;
        out.push('<h' + level + '>' + inlineMd(heading[2]) + '</h' + level + '>');
        i += 1;
        continue;
      }

      if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s*[-*+]\s+\[[ xX]\]\s+/.test(lines[i])) {
          const m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(lines[i]);
          buf.push({ checked: m[1].toLowerCase() === 'x', text: m[2] });
          i += 1;
        }
        out.push(
          '<ul class="checklist">' +
            buf
              .map(
                (b) =>
                  '<li><span class="tick' +
                  (b.checked ? ' on' : '') +
                  '" role="img" aria-label="' +
                  (b.checked ? '已勾选' : '未勾选') +
                  '"></span><span>' +
                  inlineMd(b.text) +
                  '</span></li>'
              )
              .join('') +
            '</ul>'
        );
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        const pair = collectList(lines, i, /^(\s*)[-*+]\s+(.*)$/);
        out.push(renderList(pair[0], false));
        i = pair[1];
        continue;
      }

      if (/^\s*\d+[.)]\s+/.test(line)) {
        const pair = collectList(lines, i, /^(\s*)\d+[.)]\s+(.*)$/);
        out.push(renderList(pair[0], true));
        i = pair[1];
        continue;
      }

      if (/^>\s?/.test(line)) {
        const buf = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          buf.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        out.push('<blockquote>' + md(buf.join('\n')) + '</blockquote>');
        continue;
      }

      if (/^\s*---+\s*$/.test(line)) {
        out.push('<hr>');
        i += 1;
        continue;
      }

      if (!line.trim()) {
        i += 1;
        continue;
      }

      const para = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,6}\s|```|\||>|\s*[-*+]\s|\s*\d+[.)]\s|\s*---+\s*$)/.test(lines[i])
      ) {
        para.push(lines[i]);
        i += 1;
      }
      if (para.length) out.push('<p>' + inlineMd(para.join(' ')) + '</p>');
    }

    return out.join('\n');
  }

  /* ---------------- data ---------------- */

  function buildIndex(data) {
    const idx = [];
    data.questions.forEach((q) => {
      idx.push({
        kind: 'question',
        id: q.no,
        title: '题 ' + q.no + '　' + q.title,
        meta: q.chapter + ' · ' + (q.type || '复习题') + (q.score ? ' · ' + q.score + ' 分' : ''),
        text: q.body,
      });
    });
    data.chapters.forEach((c) => {
      idx.push({ kind: 'chapter', id: c.id, title: c.title, meta: '课件精读笔记', text: c.body });
    });
    data.outline.forEach((o) => {
      idx.push({ kind: 'outline', id: o.id, title: o.title, meta: '考点清单', text: o.body });
    });
    data.quickref.forEach((r) => {
      idx.push({ kind: 'quickref', id: r.id, title: r.title, meta: '速查表', text: r.body });
    });
    return idx;
  }

  /* ---------------- persistence ---------------- */

  function saveLocal() {
    try {
      localStorage.setItem(
        LS_KEY,
        JSON.stringify({
          view: state.view,
          lastView: state.lastView,
          activeChapter: state.activeChapter,
          filters: state.filters,
          open: Array.from(state.open),
          theme: document.documentElement.getAttribute('data-theme') || '',
        })
      );
    } catch (e) {
      /* storage unavailable — non fatal */
    }
  }

  function loadLocal() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved.view) state.view = saved.view;
      if (saved.lastView) state.lastView = saved.lastView;
      if (saved.activeChapter) state.activeChapter = saved.activeChapter;
      if (saved.filters) Object.assign(state.filters, saved.filters);
      if (Array.isArray(saved.open)) saved.open.forEach((k) => state.open.add(k));
      if (saved.theme) document.documentElement.setAttribute('data-theme', saved.theme);
    } catch (e) {
      /* ignore */
    }
  }

  async function loadProgress() {
    let fromApi = {};
    try {
      const res = await fetch('/api/progress', { headers: { accept: 'application/json' } });
      if (res.ok) fromApi = (await res.json()) || {};
    } catch (e) {
      fromApi = {};
    }
    let fromLocal = {};
    try {
      const raw = localStorage.getItem(LS_PROGRESS);
      if (raw) fromLocal = JSON.parse(raw) || {};
    } catch (e) {
      fromLocal = {};
    }
    state.progress = Object.assign({}, fromLocal, fromApi);
  }

  function setProgress(key, done) {
    state.progress[key] = done;
    try {
      localStorage.setItem(LS_PROGRESS, JSON.stringify(state.progress));
    } catch (e) {
      /* storage unavailable — the server store still receives the update */
    }
    try {
      fetch('/api/progress', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: key, done: done }),
      }).catch(() => {});
    } catch (e) {
      /* offline — local state still updated */
    }
    updateProgressUI();
  }

  function isDone(key) {
    return Boolean(state.progress[key]);
  }

  function updateProgressUI() {
    const total = state.content ? state.content.questions.length : 0;
    let done = 0;
    if (state.content) {
      state.content.questions.forEach((q) => {
        if (isDone('q:' + q.no)) done += 1;
      });
    }
    if (el.progressNum) el.progressNum.textContent = done + ' / ' + total;
    if (el.progressFill) el.progressFill.style.width = total ? (done / total) * 100 + '%' : '0%';
    if (el.progressBar) el.progressBar.setAttribute('aria-valuenow', String(done));
    if (el.progressBar) el.progressBar.setAttribute('aria-valuemax', String(total));
  }

  /* ---------------- router ---------------- */

  function render() {
    const view = state.view;
    if (view === 'search') renderSearch();
    else if (view === 'questions') renderQuestions();
    else if (view === 'notes') renderNotes();
    else if (view === 'quickref') renderQuickref();
    else renderOverview();
    syncNav();
    saveLocal();
  }

  function syncNav() {
    el.navList.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === state.view);
    });
    const chapters = state.content ? state.content.chapters : [];
    el.chapterList.querySelectorAll('.chapter-item').forEach((btn) => {
      btn.classList.toggle('is-active', state.view === 'notes' && btn.dataset.ch === state.activeChapter);
      const chapter = chapters.find((c) => c.id === btn.dataset.ch);
      if (!chapter) return;
      const qs = state.content.questions.filter((q) => q.chapterId === chapter.id);
      const done = qs.length > 0 && qs.every((q) => isDone('q:' + q.no));
      btn.classList.toggle('is-done', done);
    });
  }

  /* ---------------- overview ---------------- */

  function renderOverview() {
    const data = state.content;
    const stats = data.meta.stats
      .map(
        (s) =>
          '<div class="stat"><div class="stat-value">' +
          esc(s.value) +
          '<span class="unit">' +
          esc(s.unit) +
          '</span></div><div class="stat-label">' +
          esc(s.label) +
          '</div></div>'
      )
      .join('');

    const parts = data.outline
      .map(
        (o) =>
          '<section class="card"><div class="card-head"><h3>' +
          esc(o.title) +
          '</h3></div><div class="card-body md" data-part="' +
          esc(o.id) +
          '">' +
          md(o.body) +
          '</div></section>'
      )
      .join('');

    el.root.innerHTML =
      '<div class="view-head"><h2>总览</h2><p>考纲范围、22 道押题、计算与论述框架、PPT 勘误、考前计划。左侧可切换到复习题、课件笔记与速查表。</p></div>' +
      '<div class="stat-row">' +
      stats +
      '</div>' +
      parts;

    wireChecklists();
  }

  function wireChecklists() {
    el.root.querySelectorAll('[data-part]').forEach((block) => {
      const partId = block.getAttribute('data-part');
      block.querySelectorAll('ul.checklist li').forEach((li, idx) => {
        const key = 'plan:' + partId + ':' + idx;
        const tick = li.querySelector('.tick');
        if (!tick) return;
        tick.setAttribute('role', 'button');
        tick.setAttribute('tabindex', '0');
        tick.setAttribute('aria-pressed', isDone(key) ? 'true' : 'false');
        if (isDone(key)) tick.classList.add('on');
        const toggle = () => {
          const next = !isDone(key);
          setProgress(key, next);
          tick.classList.toggle('on', next);
          tick.setAttribute('aria-pressed', next ? 'true' : 'false');
          tick.setAttribute('aria-label', next ? '已勾选' : '未勾选');
        };
        tick.addEventListener('click', toggle);
        tick.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle();
          }
        });
      });
    });
  }

  /* ---------------- questions ---------------- */

  function filteredQuestions() {
    const f = state.filters.questions;
    return state.content.questions.filter((q) => {
      if (f.chapter !== 'all' && q.chapter !== f.chapter) return false;
      if (f.type !== 'all' && q.type !== f.type) return false;
      if (f.onlyTodo && isDone('q:' + q.no)) return false;
      if (f.text) {
        const hay = (q.no + ' ' + q.title + ' ' + q.chapter + ' ' + q.body).toLowerCase();
        if (hay.indexOf(f.text.toLowerCase()) === -1) return false;
      }
      return true;
    });
  }

  function renderQuestions() {
    const data = state.content;
    const f = state.filters.questions;
    const types = Array.from(new Set(data.questions.map((q) => q.type).filter(Boolean)));
    const chapters = Array.from(new Set(data.questions.map((q) => q.chapter)));

    const chapterChips = ['all']
      .concat(chapters)
      .map(
        (c) =>
          '<button type="button" class="chip' +
          (f.chapter === c ? ' is-active' : '') +
          '" data-ch="' +
          esc(c) +
          '">' +
          esc(c === 'all' ? '全部章节' : c) +
          '</button>'
      )
      .join('');

    const typeChips = ['all']
      .concat(types)
      .map(
        (t) =>
          '<button type="button" class="chip' +
          (f.type === t ? ' is-active' : '') +
          '" data-type="' +
          esc(t) +
          '">' +
          esc(t === 'all' ? '全部题型' : t) +
          '</button>'
      )
      .join('');

    el.root.innerHTML =
      '<div class="view-head"><h2>复习题（22 道）</h2><p>每题标注 PPT 出处页码与考点；展开可见答题结构、完整答案与易错点，勾选「已掌握」记录进度。</p></div>' +
      '<div class="toolbar"><div class="searchbox" style="flex:1 1 320px"><input id="q-filter" type="search" placeholder="在本页筛选：题号、知识点…" value="' +
      esc(f.text) +
      '" aria-label="在本页筛选题目" /></div>' +
      '<label class="toggle"><input type="checkbox" id="only-todo"' +
      (f.onlyTodo ? ' checked' : '') +
      ' /> 只看未掌握</label></div>' +
      '<div class="toolbar"><div class="chips">' +
      chapterChips +
      '</div></div>' +
      '<div class="toolbar"><div class="chips">' +
      typeChips +
      '</div><span class="toolbar-note" id="q-count"></span></div>' +
      '<div id="q-cards"></div>';

    refreshQuestionCards();
    wireQuestions();
  }

  function refreshQuestionCards() {
    const host = document.getElementById('q-cards');
    if (!host) return;
    const list = filteredQuestions();
    host.innerHTML = list.length
      ? list.map(questionCard).join('')
      : '<div class="empty">没有符合条件的题目，换个筛选条件试试。</div>';
    const counter = document.getElementById('q-count');
    if (counter) counter.textContent = '当前 ' + list.length + ' 道';
    wireQuestionCards();
  }

  function questionCard(q) {
    const done = isDone('q:' + q.no);
    const open = state.open.has(q.no);
    const tags = [];
    tags.push('<span class="tag tag-accent">' + esc(q.chapter) + '</span>');
    if (q.type) tags.push('<span class="tag">' + esc(q.type) + '</span>');
    if (q.score) tags.push('<span class="tag tag-warn">' + esc(q.score) + ' 分</span>');
    if (q.ppt) tags.push('<span class="tag">PPT ' + esc(q.ppt.replace(/\*/g, '')) + '</span>');
    if (q.point) tags.push('<span class="tag tag-warn">' + esc(q.point) + '</span>');
    if (done) tags.push('<span class="tag tag-success">已掌握</span>');

    return (
      '<article class="q-card' +
      (done ? ' is-done' : '') +
      (open ? ' is-open' : '') +
      '" data-no="' +
      esc(q.no) +
      '">' +
      '<div class="q-head" role="button" tabindex="0" aria-expanded="' +
      (open ? 'true' : 'false') +
      '">' +
      '<span class="q-no">' +
      esc(q.no) +
      '</span>' +
      '<span class="q-title-wrap"><span class="q-title">' +
      esc(q.title) +
      '</span><span class="q-sub">' +
      tags.join('') +
      '</span></span>' +
      '<svg class="q-toggle" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '</div>' +
      '<div class="q-body"><div class="q-actions">' +
      '<button type="button" class="mark-btn' +
      (done ? ' is-done' : '') +
      '" data-mark="' +
      esc(q.no) +
      '"><span class="tick" aria-hidden="true"></span>' +
      (done ? '已掌握（点击取消）' : '标记为已掌握') +
      '</button></div>' +
      '<div class="md">' +
      md(q.body) +
      '</div></div></article>'
    );
  }

  function wireQuestionCards() {
    el.root.querySelectorAll('.q-head').forEach((head) => {
      const card = head.closest('.q-card');
      const no = card.getAttribute('data-no');
      const toggle = () => {
        if (state.open.has(no)) state.open.delete(no);
        else state.open.add(no);
        card.classList.toggle('is-open', state.open.has(no));
        head.setAttribute('aria-expanded', state.open.has(no) ? 'true' : 'false');
        saveLocal();
      };
      head.addEventListener('click', toggle);
      head.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      });
    });

    el.root.querySelectorAll('[data-mark]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const no = btn.getAttribute('data-mark');
        const key = 'q:' + no;
        const next = !isDone(key);
        setProgress(key, next);
        const card = btn.closest('.q-card');
        card.classList.toggle('is-done', next);
        btn.classList.toggle('is-done', next);
        btn.innerHTML =
          '<span class="tick" aria-hidden="true"></span>' +
          (next ? '已掌握（点击取消）' : '标记为已掌握');
        const sub = card.querySelector('.q-sub');
        const badge = sub.querySelector('.tag-success');
        if (next && !badge) {
          const span = document.createElement('span');
          span.className = 'tag tag-success';
          span.textContent = '已掌握';
          sub.appendChild(span);
        } else if (!next && badge) {
          badge.remove();
        }
        syncNav();
      });
    });
  }

  function wireQuestions() {
    el.root.querySelectorAll('[data-ch]').forEach((chip) => {
      chip.addEventListener('click', () => {
        state.filters.questions.chapter = chip.getAttribute('data-ch');
        el.root.querySelectorAll('[data-ch]').forEach((c) => {
          c.classList.toggle('is-active', c === chip);
        });
        refreshQuestionCards();
      });
    });

    el.root.querySelectorAll('[data-type]').forEach((chip) => {
      chip.addEventListener('click', () => {
        state.filters.questions.type = chip.getAttribute('data-type');
        el.root.querySelectorAll('[data-type]').forEach((c) => {
          c.classList.toggle('is-active', c === chip);
        });
        refreshQuestionCards();
      });
    });

    const todo = document.getElementById('only-todo');
    if (todo) {
      todo.addEventListener('change', () => {
        state.filters.questions.onlyTodo = todo.checked;
        refreshQuestionCards();
      });
    }

    const filter = document.getElementById('q-filter');
    if (filter) {
      let timer = null;
      filter.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          state.filters.questions.text = filter.value;
          refreshQuestionCards();
        }, 200);
      });
    }
  }

  /* ---------------- notes ---------------- */

  function renderNotes() {
    const data = state.content;
    const f = state.filters.notes;
    const list = data.chapters.filter((c) => {
      if (!f.text) return true;
      const hay = (c.title + ' ' + c.body).toLowerCase();
      return hay.indexOf(f.text.toLowerCase()) !== -1;
    });

    if (!state.activeChapter || !data.chapters.some((c) => c.id === state.activeChapter)) {
      state.activeChapter = data.chapters.length ? data.chapters[0].id : '';
    }

    el.root.innerHTML =
      '<div class="view-head"><h2>课件精读笔记（7 章）</h2><p>591 页幻灯片逐页精读后的章节正文，含公式推导、算例数据与易错点。</p></div>' +
      '<div class="toolbar"><div class="searchbox" style="flex:1 1 320px"><input id="n-filter" type="search" placeholder="在本页筛选章节…" value="' +
      esc(f.text) +
      '" aria-label="筛选章节" /></div></div>' +
      '<div class="doc-list" id="n-tiles"></div>' +
      '<div id="n-body"></div>';

    refreshNoteTiles();
    refreshNoteBody();
    wireNotes();
  }

  function refreshNoteTiles() {
    const host = document.getElementById('n-tiles');
    if (!host) return;
    const f = state.filters.notes;
    const list = state.content.chapters.filter((c) => {
      if (!f.text) return true;
      const hay = (c.title + ' ' + c.body).toLowerCase();
      return hay.indexOf(f.text.toLowerCase()) !== -1;
    });
    host.innerHTML = list.length
      ? list
          .map(
            (c) =>
              '<button type="button" class="doc-tile' +
              (c.id === state.activeChapter ? ' is-active' : '') +
              '" data-ch="' +
              esc(c.id) +
              '"><span class="tile-title">' +
              esc(c.title) +
              '</span><span class="tile-meta">点击展开正文</span></button>'
          )
          .join('')
      : '<div class="empty">没有匹配的章节。</div>';
    host.querySelectorAll('.doc-tile').forEach((tile) => {
      tile.addEventListener('click', () => {
        state.activeChapter = tile.getAttribute('data-ch');
        refreshNoteTiles();
        refreshNoteBody();
        syncNav();
      });
    });
  }

  function refreshNoteBody() {
    const host = document.getElementById('n-body');
    if (!host) return;
    const active = state.content.chapters.find((c) => c.id === state.activeChapter);
    host.innerHTML = active
      ? '<section class="card"><div class="card-head"><h3>' +
        esc(active.title) +
        '</h3><span class="card-meta">课件精读笔记</span></div><div class="card-body md">' +
        md(active.body) +
        '</div></section>'
      : '<div class="empty">请选择一个章节。</div>';
  }

  function wireNotes() {
    const filter = document.getElementById('n-filter');
    if (!filter) return;
    let timer = null;
    filter.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        state.filters.notes.text = filter.value;
        refreshNoteTiles();
      }, 200);
    });
  }

  /* ---------------- quickref ---------------- */

  function renderQuickref() {
    const data = state.content;
    const parts = data.quickref
      .map(
        (r) =>
          '<section class="card"><div class="card-head"><h3>' +
          esc(r.title) +
          '</h3></div><div class="card-body md">' +
          md(r.body) +
          '</div></section>'
      )
      .join('');
    el.root.innerHTML =
      '<div class="view-head"><h2>速查表</h2><p>核心数字、常用公式与各章思考题清单——考前最后十分钟扫这一页。</p></div>' +
      parts;
  }

  /* ---------------- search ---------------- */

  function renderSearch() {
    const q = el.search.value.trim();
    if (!q) {
      state.view = state.lastView || 'overview';
      render();
      return;
    }
    const needle = q.toLowerCase();
    const groups = { question: [], chapter: [], outline: [], quickref: [] };
    index.forEach((item) => {
      const hay = (item.title + ' ' + item.text).toLowerCase();
      if (hay.indexOf(needle) !== -1) groups[item.kind].push(item);
    });

    const labels = {
      question: '复习题',
      chapter: '课件笔记章节',
      outline: '考点清单',
      quickref: '速查表',
    };
    const order = ['question', 'outline', 'chapter', 'quickref'];
    const total = order.reduce((sum, k) => sum + groups[k].length, 0);

    let html =
      '<div class="view-head"><h2>搜索「' +
      esc(q) +
      '」</h2><p>共命中 ' +
      total +
      ' 处。点任意结果直接跳转到对应题目或章节。</p></div>';

    if (!total) {
      html +=
        '<div class="empty">没有找到匹配内容。试试「辐射校正」「直方图均衡」「植被指数」「拉普拉斯」这类关键词。</div>';
    }

    order.forEach((kind) => {
      const items = groups[kind];
      if (!items.length) return;
      const limit = 40;
      html +=
        '<section class="result-group"><h3>' +
        esc(labels[kind]) +
        '（' +
        items.length +
        '）</h3>' +
        items
          .slice(0, limit)
          .map(
            (item) =>
              '<button type="button" class="result-item" data-kind="' +
              esc(item.kind) +
              '" data-id="' +
              esc(item.id) +
              '"><span class="ri-title">' +
              highlight(item.title, q) +
              '</span><span class="ri-meta">' +
              esc(item.meta) +
              '</span><span class="ri-excerpt">' +
              highlight(snippet(item.text, q), q) +
              '</span></button>'
          )
          .join('') +
        (items.length > limit ? '<p class="toolbar-note">仅显示前 ' + limit + ' 条。</p>' : '') +
        '</section>';
    });

    el.root.innerHTML = html;

    el.root.querySelectorAll('.result-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.getAttribute('data-kind');
        clearSearch();
        if (kind === 'question') {
          state.view = 'questions';
          state.filters.questions.chapter = 'all';
          state.filters.questions.type = 'all';
          state.filters.questions.text = '';
          state.open.add(btn.getAttribute('data-id'));
          render();
        } else if (kind === 'chapter') {
          state.view = 'notes';
          state.activeChapter = btn.getAttribute('data-id');
          state.filters.notes.text = '';
          render();
        } else if (kind === 'outline') {
          state.view = 'overview';
          render();
          const target = el.root.querySelector('[data-part="' + btn.getAttribute('data-id') + '"]');
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (kind === 'quickref') {
          state.view = 'quickref';
          render();
        }
      });
    });
  }

  /* ---------------- sidebar ---------------- */

  function buildSidebar() {
    const data = state.content;
    el.countQuestions.textContent = String(data.questions.length);
    el.countNotes.textContent = String(data.chapters.length);

    el.chapterList.innerHTML = data.chapters
      .map(
        (c) =>
          '<li><button type="button" class="chapter-item" data-ch="' +
          esc(c.id) +
          '" title="' +
          esc(c.title) +
          '"><span class="ch-dot"></span>' +
          esc(c.title) +
          '</button></li>'
      )
      .join('');

    el.chapterList.querySelectorAll('.chapter-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeChapter = btn.getAttribute('data-ch');
        state.filters.notes.text = '';
        state.view = 'notes';
        render();
      });
    });
  }

  /* ---------------- global events ---------------- */

  function clearSearch() {
    el.search.value = '';
    el.searchClear.hidden = true;
  }

  function wireGlobal() {
    el.navList.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.lastView = btn.dataset.view;
        state.view = btn.dataset.view;
        clearSearch();
        if (btn.dataset.view === 'notes' && !state.activeChapter && state.content.chapters.length) {
          state.activeChapter = state.content.chapters[0].id;
        }
        render();
      });
    });

    let searchTimer = null;
    el.search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const hasValue = el.search.value.trim().length > 0;
      el.searchClear.hidden = !hasValue;
      searchTimer = setTimeout(() => {
        if (el.search.value.trim()) {
          if (state.view !== 'search') state.lastView = state.view;
          state.view = 'search';
          render();
        } else if (state.view === 'search') {
          state.view = state.lastView || 'overview';
          render();
        }
      }, 200);
    });

    el.search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        el.search.value = '';
        el.searchClear.hidden = true;
        state.view = state.lastView || 'overview';
        render();
      }
    });

    el.searchClear.addEventListener('click', () => {
      el.search.value = '';
      el.searchClear.hidden = true;
      state.view = state.lastView || 'overview';
      render();
      el.search.focus();
    });

    el.themeToggle.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      saveLocal();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveLocal();
    });
  }

  function applyTheme() {
    if (!document.documentElement.getAttribute('data-theme')) {
      const prefersDark =
        window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.setAttribute('data-theme', prefersDark ? 'dark' : 'light');
    }
  }

  /* ---------------- boot ---------------- */

  async function boot() {
    applyTheme();
    loadLocal();
    await loadProgress();
    try {
      if (window.__CONTENT__) {
        state.content = window.__CONTENT__;
      } else {
        const res = await fetch('/content.json', { headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        state.content = await res.json();
      }
    } catch (e) {
      el.root.innerHTML =
        '<div class="empty">内容载入失败：' +
        esc(String(e && e.message ? e.message : e)) +
        '</div>';
      return;
    }
    index = buildIndex(state.content);
    if (!state.activeChapter && state.content.chapters.length) {
      state.activeChapter = state.content.chapters[0].id;
    }
    buildSidebar();
    wireGlobal();
    updateProgressUI();
    render();
  }

  boot();
})();

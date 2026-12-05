(function () {
  'use strict';

  var VIEW_KEY = 'daily-briefing-view';
  var TABS = ['news', 'history', 'people', 'image'];
  var NEWS_STEP = 30;
  var HISTORY_INITIAL = 15;
  var PEOPLE_INITIAL = 8;
  var THEME_LABELS = { system: '主题：跟随系统', light: '主题：浅色', dark: '主题：深色' };

  var state = {
    data: null,
    loading: true,
    refreshing: false,
    error: null,
    view: {
      tab: 'news',
      source: 'all',
      query: '',
      theme: 'system',
      newsLimit: NEWS_STEP,
      historyExpanded: false,
      birthsExpanded: false,
      deathsExpanded: false
    }
  };

  var timers = { refresh: null, countdown: null, query: null };
  var hostTheme = null;
  var mediaQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  /* ---------- 基础工具 ---------- */

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'hidden') node.hidden = Boolean(value);
        else node.setAttribute(key, value === true ? '' : String(value));
      });
    }
    appendChildren(node, children);
    return node;
  }

  function appendChildren(node, children) {
    if (children === null || children === undefined || children === false) return;
    if (Array.isArray(children)) {
      children.forEach(function (child) {
        appendChildren(node, child);
      });
      return;
    }
    if (children instanceof Node) {
      node.appendChild(children);
      return;
    }
    node.appendChild(document.createTextNode(String(children)));
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function formatClock(iso) {
    if (!iso) return '--:--';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '--:--';
    return pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  function formatDate(iso) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function formatRelative(iso) {
    if (!iso) return '时间未知';
    var time = Date.parse(iso);
    if (!isFinite(time)) return '时间未知';
    var diff = Date.now() - time;
    if (diff < 0) return '刚刚';
    if (diff < 60000) return '刚刚';
    var minutes = Math.floor(diff / 60000);
    if (minutes < 60) return minutes + ' 分钟前';
    var hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + ' 小时前';
    var days = Math.floor(hours / 24);
    if (days < 30) return days + ' 天前';
    return formatDate(iso);
  }

  function externalLink(href, text, className) {
    return el('a', {
      href: href,
      target: '_blank',
      rel: 'noopener noreferrer',
      class: className || null,
      text: text
    });
  }

  function remoteImage(src, alt, className, richClass) {
    var img = el('img', {
      src: src,
      alt: alt,
      class: className,
      loading: 'lazy',
      referrerpolicy: 'no-referrer'
    });
    img.addEventListener('error', function () {
      img.hidden = true;
      if (richClass && img.parentElement) img.parentElement.classList.remove(richClass);
    });
    return img;
  }

  function snapshot() {
    return state.data && state.data.snapshot ? state.data.snapshot : null;
  }

  function request(path, options) {
    return fetch(path, options).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    });
  }

  /* ---------- 视图状态 ---------- */

  function saveView() {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(state.view));
    } catch (error) {
      /* 存储不可用时忽略 */
    }
  }

  function restoreView() {
    try {
      var raw = localStorage.getItem(VIEW_KEY);
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return;
      if (TABS.indexOf(saved.tab) >= 0) state.view.tab = saved.tab;
      if (typeof saved.source === 'string') state.view.source = saved.source;
      if (typeof saved.query === 'string') state.view.query = saved.query;
      if (THEME_LABELS[saved.theme]) state.view.theme = saved.theme;
      state.view.historyExpanded = Boolean(saved.historyExpanded);
      state.view.birthsExpanded = Boolean(saved.birthsExpanded);
      state.view.deathsExpanded = Boolean(saved.deathsExpanded);
    } catch (error) {
      /* 损坏的视图状态忽略 */
    }
  }

  function resolvedTheme() {
    if (state.view.theme === 'light' || state.view.theme === 'dark') return state.view.theme;
    if (hostTheme) return hostTheme;
    return mediaQuery && mediaQuery.matches ? 'dark' : 'light';
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', resolvedTheme());
    var button = document.getElementById('theme-toggle');
    if (button) {
      button.textContent = THEME_LABELS[state.view.theme];
      button.setAttribute('aria-label', '切换明暗主题，当前' + THEME_LABELS[state.view.theme].replace('主题：', ''));
    }
  }

  function initHostTheme() {
    var host = window.miniapp;
    if (!host || !host.host || !host.host.ui || typeof host.host.ui.getState !== 'function') return;
    var apply = function (ui) {
      if (ui && (ui.theme === 'light' || ui.theme === 'dark')) {
        hostTheme = ui.theme;
        applyTheme();
      }
    };
    try {
      host.host.ui.getState().then(apply).catch(function () {});
      if (typeof host.host.ui.subscribe === 'function') {
        host.host.ui.subscribe(apply, { onError: function () {} });
      }
    } catch (error) {
      /* 宿主主题不可用时使用系统主题 */
    }
  }

  /* ---------- 渲染：状态区 ---------- */

  function renderStatus() {
    var status = document.getElementById('update-status');
    var next = document.getElementById('next-refresh');
    var snap = snapshot();
    if (state.loading && !snap) {
      status.textContent = '正在加载今日内容…';
      next.textContent = '';
      return;
    }
    if (state.refreshing) {
      status.textContent = '正在抓取最新内容…';
    } else if (snap) {
      status.textContent =
        '上次更新 ' + formatClock(snap.fetchedAt) + '（' + formatDate(snap.fetchedAt) + '）· 新闻 ' + snap.news.length + ' 条';
    } else {
      status.textContent = '暂无内容';
    }
    if (state.data && state.data.nextRefreshAt) {
      next.textContent =
        '下次自动刷新 ' + formatClock(state.data.nextRefreshAt) + '（每 ' + state.data.intervalMinutes + ' 分钟）';
    } else {
      next.textContent = '';
    }
  }

  function renderSummary() {
    var container = document.getElementById('summary');
    clear(container);
    var snap = snapshot();
    if (!snap) return;
    var wiki = snap.wiki;
    var people = wiki ? wiki.births.length + wiki.deaths.length : 0;
    var cards = [
      {
        label: '今日要闻',
        value: String(snap.news.length),
        note: '已排除 ' + snap.filtered.count + ' 条中国大陆官方媒体报道'
      },
      {
        label: '历史上的今天',
        value: wiki ? String(wiki.events.length) : '0',
        note: wiki ? '中文维基「' + wiki.pageTitle + '」大事记' : '维基内容暂不可用'
      },
      {
        label: '今日人物',
        value: String(people),
        note: wiki ? '出生 ' + wiki.births.length + ' 位 · 逝世 ' + wiki.deaths.length + ' 位' : '维基内容暂不可用'
      }
    ];
    cards.forEach(function (card) {
      container.appendChild(
        el('article', { class: 'summary__card' }, [
          el('p', { class: 'summary__label', text: card.label }),
          el('p', { class: 'summary__value', text: card.value }),
          el('p', { class: 'summary__note', text: card.note })
        ])
      );
    });
  }

  function renderNotices() {
    var snap = snapshot();
    var newNotice = document.getElementById('new-notice');
    var newText = document.getElementById('new-notice-text');
    var newCount = snap ? snap.news.filter(function (item) { return item.isNew; }).length : 0;
    if (newCount > 0) {
      newText.textContent = '本次刷新新增 ' + newCount + ' 条新闻，已在列表中标注「新」。';
      newNotice.hidden = false;
    } else {
      newNotice.hidden = true;
    }

    var sourceNotice = document.getElementById('source-notice');
    var errors = snap && snap.errors ? snap.errors : [];
    if (errors.length) {
      var names = errors.map(function (entry) { return entry.source; });
      sourceNotice.textContent = '部分内容未能更新：' + names.join('、') + '。其余内容为最近一次成功抓取的结果。';
      sourceNotice.hidden = false;
    } else {
      sourceNotice.hidden = true;
    }

    var errorNotice = document.getElementById('error-notice');
    var errorText = document.getElementById('error-text');
    if (state.error) {
      errorText.textContent = state.error;
      errorNotice.hidden = false;
    } else {
      errorNotice.hidden = true;
    }
  }

  function renderTabs() {
    TABS.forEach(function (tab) {
      var button = document.getElementById('tab-' + tab);
      var panel = document.getElementById('panel-' + tab);
      var selected = state.view.tab === tab;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      button.tabIndex = selected ? 0 : -1;
      panel.hidden = !selected;
    });
  }

  function renderSkeleton(container) {
    clear(container);
    var box = el('div', { class: 'skeleton', 'aria-hidden': 'true' });
    for (var index = 0; index < 4; index += 1) box.appendChild(el('div', { class: 'skeleton__row' }));
    container.appendChild(box);
  }

  /* ---------- 渲染：新闻 ---------- */

  function filteredNews() {
    var snap = snapshot();
    if (!snap) return [];
    var query = state.view.query.trim().toLowerCase();
    return snap.news.filter(function (item) {
      if (state.view.source !== 'all' && item.sourceId !== state.view.source) return false;
      if (!query) return true;
      return item.title.toLowerCase().indexOf(query) >= 0 || (item.summary || '').toLowerCase().indexOf(query) >= 0;
    });
  }

  function renderNews() {
    var snap = snapshot();
    var chips = document.getElementById('source-chips');
    var noteBox = document.getElementById('news-filter-note');
    var body = document.getElementById('news-body');
    var queryInput = document.getElementById('news-query');
    if (queryInput.value !== state.view.query) queryInput.value = state.view.query;

    clear(chips);
    clear(noteBox);
    if (state.loading && !snap) {
      renderSkeleton(body);
      return;
    }
    if (!snap) {
      clear(body);
      body.appendChild(el('p', { class: 'empty', text: '暂时没有可显示的新闻。' }));
      return;
    }

    var sources = state.data.sources || [];
    var counts = {};
    snap.news.forEach(function (item) {
      counts[item.sourceId] = (counts[item.sourceId] || 0) + 1;
    });
    if (state.view.source !== 'all' && !sources.some(function (source) { return source.id === state.view.source; })) {
      state.view.source = 'all';
    }

    var chipItems = [{ id: 'all', name: '全部', count: snap.news.length }].concat(
      sources.map(function (source) {
        return { id: source.id, name: source.name, count: counts[source.id] || 0 };
      })
    );
    chipItems.forEach(function (chip) {
      chips.appendChild(
        el('button', {
          type: 'button',
          class: 'chip',
          'aria-pressed': state.view.source === chip.id ? 'true' : 'false',
          'data-source': chip.id,
          text: chip.name + ' ' + chip.count
        })
      );
    });

    if (snap.filtered && snap.filtered.count > 0) {
      var list = el('ul');
      snap.filtered.sources.forEach(function (entry) {
        list.appendChild(el('li', { text: entry.name + ' × ' + entry.count }));
      });
      var details = el('details', { class: 'filter-note' }, [
        el('summary', { text: '已排除 ' + snap.filtered.count + ' 条中国大陆官方媒体报道' }),
        list,
        el('p', {
          class: 'muted',
          text:
            '过滤依据：官方媒体名称与域名名单（' +
            state.data.filter.names +
            ' 个名称、' +
            state.data.filter.domains +
            ' 个域名），聚合源中来自这些媒体的条目不展示。'
        })
      ]);
      noteBox.appendChild(details);
    }

    var items = filteredNews();
    clear(body);
    if (!items.length) {
      var empty = el('div', { class: 'empty' }, [
        el('p', { text: '没有符合当前筛选条件的新闻。' }),
        el('div', { class: 'empty__action' }, [
          el('button', {
            type: 'button',
            class: 'btn btn--ghost btn--small',
            'data-action': 'reset-filters',
            text: '清除筛选条件'
          })
        ])
      ]);
      body.appendChild(empty);
      return;
    }

    var visible = items.slice(0, state.view.newsLimit);
    var listEl = el('ul', { class: 'news-list' });
    visible.forEach(function (item) {
      var meta = el('div', { class: 'news-card__meta' }, [
        el('span', { class: 'badge', text: item.sourceName }),
        item.publisher && item.publisher !== item.sourceName
          ? el('span', { text: item.publisher })
          : null,
        item.isNew ? el('span', { class: 'badge badge--new', text: '新' }) : null,
        el('time', { datetime: item.publishedAt || '', title: formatDate(item.publishedAt), text: formatRelative(item.publishedAt) })
      ]);
      var card = el('article', { class: 'news-card' }, [
        meta,
        el('h3', { class: 'news-card__title' }, [externalLink(item.url, item.title)]),
        item.summary ? el('p', { class: 'news-card__summary', text: item.summary }) : null
      ]);
      listEl.appendChild(el('li', null, [card]));
    });
    body.appendChild(listEl);

    if (items.length > visible.length) {
      body.appendChild(
        el('div', { class: 'empty__action' }, [
          el('button', {
            type: 'button',
            class: 'btn btn--ghost btn--small',
            'data-action': 'more-news',
            text: '显示更多（还有 ' + (items.length - visible.length) + ' 条）'
          })
        ])
      );
    }
  }

  /* ---------- 渲染：历史上的今天 ---------- */

  function renderHistory() {
    var snap = snapshot();
    var body = document.getElementById('history-body');
    if (state.loading && !snap) {
      renderSkeleton(body);
      return;
    }
    clear(body);
    var wiki = snap && snap.wiki;
    if (!wiki) {
      body.appendChild(el('p', { class: 'empty', text: '维基内容暂时不可用。' }));
      return;
    }

    var head = el('div', { class: 'section-head' }, [
      el('h2', { class: 'section-title', text: '历史上的今天' }),
      el('p', { class: 'section-meta' }, [
        el('span', { text: '共 ' + wiki.events.length + ' 条 · 来源：' }),
        externalLink(wiki.pageUrl, '中文维基「' + wiki.pageTitle + '」')
      ])
    ]);
    body.appendChild(head);

    var events = state.view.historyExpanded ? wiki.events : wiki.events.slice(0, HISTORY_INITIAL);
    var list = el('ul', { class: 'history-list' });
    events.forEach(function (event) {
      var links = el('div', { class: 'history-item__links' });
      event.links.forEach(function (link) {
        links.appendChild(externalLink(link.url, link.title));
      });
      list.appendChild(
        el('li', null, [
          el('article', { class: 'history-item' }, [
            el('div', { class: 'history-item__year', text: event.year + '年' }),
            el('div', null, [el('p', { class: 'history-item__text', text: event.text }), event.links.length ? links : null])
          ])
        ])
      );
    });
    body.appendChild(list);

    if (wiki.events.length > HISTORY_INITIAL) {
      body.appendChild(
        el('div', { class: 'empty__action' }, [
          el('button', {
            type: 'button',
            class: 'btn btn--ghost btn--small',
            'data-action': 'toggle-history',
            text: state.view.historyExpanded ? '收起较早的条目' : '显示全部 ' + wiki.events.length + ' 条'
          })
        ])
      );
    }

    if (wiki.holidays.length) {
      var holidayBox = el('section', { class: 'people-group' }, [
        el('div', { class: 'section-head' }, [el('h2', { class: 'section-title', text: '节假日与习俗' })]),
        el('ul', { class: 'holiday-list' })
      ]);
      var holidayList = holidayBox.querySelector('ul');
      wiki.holidays.forEach(function (holiday) {
        holidayList.appendChild(el('li', { text: holiday }));
      });
      body.appendChild(holidayBox);
    }
  }

  /* ---------- 渲染：每日人物 ---------- */

  function renderPersonList(persons, expanded, action) {
    var visible = expanded ? persons : persons.slice(0, PEOPLE_INITIAL);
    var list = el('ul', { class: 'person-list' });
    visible.forEach(function (person) {
      var rich = Boolean(person.thumb || person.extract);
      var children = [
        el('div', { class: 'person-card__head' }, [
          el('h3', { class: 'person-card__name' }, [
            person.url ? externalLink(person.url, person.name) : el('span', { text: person.name })
          ]),
          el('span', { class: 'person-card__year', text: person.year + '年' })
        ]),
        person.description ? el('p', { class: 'person-card__desc', text: person.description }) : null,
        person.extract ? el('p', { class: 'person-card__extract', text: person.extract }) : null
      ];
      var card = el('article', { class: rich ? 'person-card person-card--rich' : 'person-card' });
      if (person.thumb) {
        card.appendChild(remoteImage(person.thumb, person.name + ' 的照片', 'person-card__thumb', 'person-card--rich'));
      }
      card.appendChild(el('div', null, children));
      list.appendChild(el('li', null, [card]));
    });
    var wrapper = el('div', null, [list]);
    if (persons.length > PEOPLE_INITIAL) {
      wrapper.appendChild(
        el('div', { class: 'empty__action' }, [
          el('button', {
            type: 'button',
            class: 'btn btn--ghost btn--small',
            'data-action': action,
            text: expanded ? '收起' : '显示全部 ' + persons.length + ' 位'
          })
        ])
      );
    }
    return wrapper;
  }

  function renderPeople() {
    var snap = snapshot();
    var body = document.getElementById('people-body');
    if (state.loading && !snap) {
      renderSkeleton(body);
      return;
    }
    clear(body);
    var wiki = snap && snap.wiki;
    if (!wiki) {
      body.appendChild(el('p', { class: 'empty', text: '维基内容暂时不可用。' }));
      return;
    }

    if (wiki.featured) {
      var featured = wiki.featured;
      var card = el('article', { class: featured.thumb ? 'feature-card feature-card--rich' : 'feature-card' });
      if (featured.thumb) {
        card.appendChild(remoteImage(featured.thumb, featured.title + ' 的图片', 'feature-card__thumb', 'feature-card--rich'));
      }
      card.appendChild(
        el('div', null, [
          el('h3', { class: 'feature-card__title' }, [
            featured.url ? externalLink(featured.url, featured.title) : el('span', { text: featured.title })
          ]),
          el('p', { class: 'feature-card__extract', text: featured.extract || '暂无导语。' })
        ])
      );
      body.appendChild(
        el('section', null, [
          el('div', { class: 'section-head' }, [
            el('h2', { class: 'section-title', text: '今日特色条目' }),
            el('p', { class: 'section-meta', text: '维基百科每日推荐条目' })
          ]),
          card
        ])
      );
    }

    var groups = [
      { title: '当天出生', persons: wiki.births, expanded: state.view.birthsExpanded, action: 'toggle-births' },
      { title: '当天逝世', persons: wiki.deaths, expanded: state.view.deathsExpanded, action: 'toggle-deaths' }
    ];
    groups.forEach(function (group) {
      var section = el('section', { class: 'people-group' }, [
        el('div', { class: 'section-head' }, [
          el('h2', { class: 'section-title', text: group.title }),
          el('p', { class: 'section-meta', text: '共 ' + group.persons.length + ' 位' })
        ])
      ]);
      if (!group.persons.length) {
        section.appendChild(el('p', { class: 'empty', text: '暂无条目。' }));
      } else {
        section.appendChild(renderPersonList(group.persons, group.expanded, group.action));
      }
      body.appendChild(section);
    });
  }

  /* ---------- 渲染：每日一图 ---------- */

  function renderImage() {
    var snap = snapshot();
    var body = document.getElementById('image-body');
    if (state.loading && !snap) {
      renderSkeleton(body);
      return;
    }
    clear(body);
    var wiki = snap && snap.wiki;
    var image = wiki && wiki.image;
    if (!image || !image.thumb) {
      body.appendChild(el('p', { class: 'empty', text: '今天的每日一图暂时不可用。' }));
      return;
    }
    var caption = el('figcaption', null, [
      el('p', { class: 'image-figure__title', text: image.title }),
      image.description ? el('p', { text: image.description }) : null,
      image.artist ? el('p', { class: 'muted', text: '作者：' + image.artist }) : null,
      image.page ? el('p', null, [externalLink(image.page, '在维基共享资源查看原图')]) : null
    ]);
    body.appendChild(
      el('figure', { class: 'image-figure' }, [
        remoteImage(image.thumb, image.description || image.title, null, null),
        caption
      ])
    );
  }

  function renderFooter() {
    var footer = document.getElementById('footer-sources');
    if (!state.data || !state.data.sources) {
      footer.textContent = '';
      return;
    }
    footer.textContent =
      '新闻来源：' +
      state.data.sources
        .map(function (source) {
          return source.name;
        })
        .join('、') +
      '（已排除中国大陆官方媒体）。';
  }

  function renderAll() {
    renderStatus();
    renderSummary();
    renderNotices();
    renderTabs();
    renderNews();
    renderHistory();
    renderPeople();
    renderImage();
    renderFooter();
    var refreshButton = document.getElementById('refresh-button');
    refreshButton.disabled = state.refreshing || state.loading;
    refreshButton.textContent = state.refreshing ? '正在刷新…' : '立即刷新';
  }

  /* ---------- 数据流 ---------- */

  function scheduleRefresh() {
    if (timers.refresh) clearTimeout(timers.refresh);
    var next = state.data && state.data.nextRefreshAt ? Date.parse(state.data.nextRefreshAt) : Date.now() + 3600000;
    var delay = Math.max(15000, next - Date.now());
    timers.refresh = setTimeout(function () {
      refresh();
    }, delay);
    if (!timers.countdown) {
      timers.countdown = setInterval(function () {
        renderStatus();
      }, 30000);
    }
  }

  function load() {
    state.loading = true;
    state.error = null;
    renderAll();
    return request('/api/briefing')
      .then(function (data) {
        state.data = data;
        state.loading = false;
        state.refreshing = false;
        scheduleRefresh();
        renderAll();
      })
      .catch(function (error) {
        state.loading = false;
        state.refreshing = false;
        state.error = '无法获取内容：' + (error && error.message ? error.message : '网络错误') + '。请稍后重试。';
        renderAll();
      });
  }

  function refresh() {
    if (state.refreshing) return;
    state.refreshing = true;
    state.error = null;
    renderAll();
    return request('/api/refresh', { method: 'POST' })
      .then(function (data) {
        state.data = data;
        state.refreshing = false;
        state.view.newsLimit = NEWS_STEP;
        saveView();
        scheduleRefresh();
        renderAll();
      })
      .catch(function (error) {
        state.refreshing = false;
        state.error =
          '刷新失败：' + (error && error.message ? error.message : '网络错误') + '，页面保留上一次的内容。';
        scheduleRefresh();
        renderAll();
      });
  }

  function markSeen() {
    return request('/api/seen', { method: 'POST' })
      .then(function (data) {
        state.data = data;
        renderAll();
      })
      .catch(function () {
        /* 标为已读失败不影响浏览 */
      });
  }

  function maybeRefresh() {
    if (!state.data) {
      load();
      return;
    }
    var next = state.data.nextRefreshAt ? Date.parse(state.data.nextRefreshAt) : 0;
    if (state.data.stale || (next && next <= Date.now())) refresh();
  }

  /* ---------- 事件绑定 ---------- */

  function selectTab(tab, focus) {
    if (TABS.indexOf(tab) < 0) return;
    state.view.tab = tab;
    saveView();
    renderTabs();
    if (focus) {
      var button = document.getElementById('tab-' + tab);
      if (button) button.focus();
    }
  }

  function bindEvents() {
    document.getElementById('refresh-button').addEventListener('click', function () {
      refresh();
    });
    document.getElementById('retry-button').addEventListener('click', function () {
      load();
    });
    document.getElementById('mark-seen').addEventListener('click', function () {
      markSeen();
    });
    document.getElementById('theme-toggle').addEventListener('click', function () {
      var order = ['system', 'light', 'dark'];
      var next = order[(order.indexOf(state.view.theme) + 1) % order.length];
      state.view.theme = next;
      saveView();
      applyTheme();
    });

    var tablist = document.getElementById('tablist');
    tablist.addEventListener('click', function (event) {
      var button = event.target.closest('[data-tab]');
      if (button) selectTab(button.getAttribute('data-tab'), false);
    });
    tablist.addEventListener('keydown', function (event) {
      var index = TABS.indexOf(state.view.tab);
      var nextIndex = null;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = TABS.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      selectTab(TABS[nextIndex], true);
    });

    var queryInput = document.getElementById('news-query');
    queryInput.addEventListener('input', function () {
      state.view.query = queryInput.value;
      state.view.newsLimit = NEWS_STEP;
      if (timers.query) clearTimeout(timers.query);
      timers.query = setTimeout(function () {
        saveView();
        renderNews();
      }, 200);
    });

    document.getElementById('source-chips').addEventListener('click', function (event) {
      var chip = event.target.closest('[data-source]');
      if (!chip) return;
      state.view.source = chip.getAttribute('data-source');
      state.view.newsLimit = NEWS_STEP;
      saveView();
      renderNews();
    });

    document.getElementById('main').addEventListener('click', function (event) {
      var button = event.target.closest('[data-action]');
      if (!button) return;
      var action = button.getAttribute('data-action');
      if (action === 'more-news') {
        state.view.newsLimit += NEWS_STEP;
        renderNews();
      } else if (action === 'reset-filters') {
        state.view.source = 'all';
        state.view.query = '';
        state.view.newsLimit = NEWS_STEP;
        saveView();
        renderNews();
      } else if (action === 'toggle-history') {
        state.view.historyExpanded = !state.view.historyExpanded;
        saveView();
        renderHistory();
      } else if (action === 'toggle-births') {
        state.view.birthsExpanded = !state.view.birthsExpanded;
        saveView();
        renderPeople();
      } else if (action === 'toggle-deaths') {
        state.view.deathsExpanded = !state.view.deathsExpanded;
        saveView();
        renderPeople();
      }
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        saveView();
        return;
      }
      maybeRefresh();
    });

    if (mediaQuery && typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', applyTheme);
    }
  }

  restoreView();
  applyTheme();
  initHostTheme();
  bindEvents();
  renderAll();
  load();
})();

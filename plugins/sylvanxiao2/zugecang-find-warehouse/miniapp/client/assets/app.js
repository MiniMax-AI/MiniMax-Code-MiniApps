/* 租个仓 · 找仓轻应用 —— 客户端（只读浏览，数据来自本应用的 Node 领域服务） */
(() => {
  'use strict';

  const VIEW_KEY = 'zugecang:light:view:v1';
  const MAP_W = 800;
  const MAP_H = 360;
  const MAP_PAD = 40;
  const GRID_KM = [0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500];
  const BAR_KM = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500];

  const state = {
    catalog: null,
    city: '上海',
    mode: 'city',
    q: '',
    uses: [],
    area: '',
    priceMax: null,
    certOnly: false,
    vacantOnly: true,
    sort: 'rec',
    radiusKm: 30,
    ref: null,
    refLabel: '',
    selectedId: null,
  };

  let items = [];
  let meta = null;
  let projection = null;
  let lastFocused = null;
  let searchTimer = null;

  const $ = (id) => document.getElementById(id);
  const esc = (value) =>
    String(value === null || value === undefined ? '' : value).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
    );

  /* ---------- 视图状态持久化（页面可能被宿主回收后重载） ---------- */
  function saveView() {
    try {
      localStorage.setItem(
        VIEW_KEY,
        JSON.stringify({
          city: state.city,
          mode: state.mode,
          q: state.q,
          uses: state.uses,
          area: state.area,
          priceMax: state.priceMax,
          certOnly: state.certOnly,
          vacantOnly: state.vacantOnly,
          sort: state.sort,
          radiusKm: state.radiusKm,
          ref: state.ref,
          refLabel: state.refLabel,
        })
      );
    } catch (e) {
      /* 忽略存储异常 */
    }
  }

  function loadView() {
    try {
      const raw = localStorage.getItem(VIEW_KEY);
      if (!raw) return;
      const v = JSON.parse(raw);
      if (v && typeof v === 'object') Object.assign(state, v);
      if (!Array.isArray(state.uses)) state.uses = [];
      if (typeof state.radiusKm !== 'number') state.radiusKm = 30;
    } catch (e) {
      /* 忽略解析异常 */
    }
  }

  /* ---------- 数据请求 ---------- */
  function buildQuery() {
    const p = new URLSearchParams();
    p.set('mode', state.mode);
    if (state.mode === 'city') {
      p.set('city', state.city);
    } else {
      if (state.ref) {
        p.set('lat', String(state.ref.lat));
        p.set('lng', String(state.ref.lng));
        p.set('refLabel', state.refLabel || '手动参照点');
      }
      p.set('radiusKm', String(state.radiusKm));
    }
    if (state.q) p.set('q', state.q);
    if (state.uses.length) p.set('use', state.uses.join(','));
    if (state.area) p.set('area', state.area);
    if (state.priceMax !== null) p.set('priceMax', String(state.priceMax));
    if (state.certOnly) p.set('certOnly', '1');
    if (state.vacantOnly) p.set('vacantOnly', '1');
    p.set('sort', state.sort);
    return p;
  }

  async function loadListings() {
    const status = $('resultCount');
    status.textContent = '载入中…';
    try {
      const res = await fetch('/api/listings?' + buildQuery().toString());
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      items = data.items;
      meta = data;
      render();
    } catch (err) {
      items = [];
      meta = null;
      $('cards').innerHTML = '';
      $('empty').hidden = true;
      status.textContent = '数据载入失败：' + err.message + '，请重新打开本应用。';
      $('map').innerHTML = '';
    }
  }

  /* ---------- 渲染 ---------- */
  function useLabel(id) {
    if (!state.catalog) return id;
    const hit = state.catalog.useCats.find((u) => u.id === id);
    return hit ? hit.label : id;
  }

  function cityObj(name) {
    return state.catalog ? state.catalog.cities.find((c) => c.name === name) : null;
  }

  function renderCityRail() {
    const rail = $('cityRail');
    if (!state.catalog) return;
    const counts = state.catalog.counts;
    const rows = [
      '<li class="cityrail__nearby"><button type="button" data-city="__nearby" class="' +
        (state.mode === 'nearby' ? 'is-on' : '') +
        '"><span>我附近</span><span class="cityrail__count">定位模式</span></button></li>',
    ];
    for (const c of state.catalog.cities) {
      rows.push(
        '<li><button type="button" data-city="' +
          esc(c.name) +
          '" class="' +
          (state.mode === 'city' && state.city === c.name ? 'is-on' : '') +
          '"><span>' +
          esc(c.name) +
          '</span><span class="cityrail__count">' +
          (counts[c.name] || 0) +
          '</span></button></li>'
      );
    }
    rail.innerHTML = rows.join('');

    const panel = $('cityPanel');
    panel.innerHTML = state.catalog.cities
      .map(
        (c) =>
          '<li><button type="button" data-city="' +
          esc(c.name) +
          '" class="' +
          (state.mode === 'city' && state.city === c.name ? 'is-on' : '') +
          '"><span>' +
          esc(c.name) +
          '</span><span class="citypicker__count">' +
          (counts[c.name] || 0) +
          ' 处</span></button></li>'
      )
      .join('');
  }

  function renderChips() {
    if (!state.catalog) return;
    const useBox = $('useChips');
    useBox.innerHTML = state.catalog.useCats
      .map(
        (u) =>
          '<button type="button" class="chip ' +
          (state.uses.includes(u.id) ? 'is-on' : '') +
          '" data-use="' +
          esc(u.id) +
          '" aria-pressed="' +
          (state.uses.includes(u.id) ? 'true' : 'false') +
          '">' +
          esc(u.label) +
          '</button>'
      )
      .join('');

    const areaBox = $('areaChips');
    const buckets = state.catalog.facets.areaBuckets;
    areaBox.innerHTML =
      '<button type="button" class="chip ' +
      (state.area === '' ? 'is-on' : '') +
      '" data-area="" aria-pressed="' +
      (state.area === '' ? 'true' : 'false') +
      '">不限</button>' +
      buckets
        .map(
          (b) =>
            '<button type="button" class="chip ' +
            (state.area === b.id ? 'is-on' : '') +
            '" data-area="' +
            esc(b.id) +
            '" aria-pressed="' +
            (state.area === b.id ? 'true' : 'false') +
            '">' +
            esc(b.label) +
            '</button>'
        )
        .join('');

    const priceBox = $('priceChips');
    priceBox.innerHTML =
      '<button type="button" class="chip ' +
      (state.priceMax === null ? 'is-on' : '') +
      '" data-price="" aria-pressed="' +
      (state.priceMax === null ? 'true' : 'false') +
      '">不限</button>' +
      state.catalog.facets.priceCaps
        .map(
          (cap) =>
            '<button type="button" class="chip ' +
            (state.priceMax === cap ? 'is-on' : '') +
            '" data-price="' +
            cap +
            '" aria-pressed="' +
            (state.priceMax === cap ? 'true' : 'false') +
            '">≤ ' +
            cap.toFixed(2) +
            '</button>'
        )
        .join('');

    const radiusBox = $('radiusChips');
    radiusBox.innerHTML = state.catalog.facets.radii
      .map(
        (r) =>
          '<button type="button" class="chip ' +
          (state.radiusKm === r ? 'is-on' : '') +
          '" data-radius="' +
          r +
          '" aria-pressed="' +
          (state.radiusKm === r ? 'true' : 'false') +
          '">' +
          r +
          ' km</button>'
      )
      .join('');

    $('certOnly').checked = state.certOnly;
    $('vacantOnly').checked = state.vacantOnly;
    $('sort').value = state.sort;
    $('q').value = state.q;
  }

  function renderHeader() {
    const nearby = state.mode === 'nearby';
    $('cityChipLabel').textContent = nearby ? '我附近' : state.city;
    document.querySelectorAll('.segmented__btn').forEach((btn) => {
      const on = btn.dataset.mode === state.mode;
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('radiusGroup').hidden = !nearby;
    $('nearbyNotice').hidden = !nearby;

    if (nearby) {
      $('nearbyNoticeText').textContent =
        '轻应用页面无法调用浏览器定位权限，参照点默认为「' +
        (state.refLabel || state.city + ' · 市中心') +
        '」，可直接在仓图上点击移动参照点，再按真实球面距离排序。';
    }

    if (meta) {
      $('heroCity').textContent = nearby ? '我附近 ' + state.radiusKm + ' km 内' : state.city;
      $('heroCount').textContent = String(meta.total);
      $('heroSub').textContent =
        (nearby ? '参照点：' + (state.refLabel || '未设定') : meta.scope) +
        ' · 覆盖 ' +
        (state.catalog ? state.catalog.cities.length : 0) +
        ' 城 · 全量样本 ' +
        (meta.totalAll || 0) +
        ' 处 · 空置 ' +
        (state.catalog ? state.catalog.vacant : 0) +
        ' 处 · 演示认证 ' +
        (state.catalog ? state.catalog.certified : 0) +
        ' 处';
      $('resultCount').textContent =
        '命中 ' + meta.total + ' 处 · 共 ' + (meta.totalAll || 0) + ' 处样本房源';
    }
  }

  function cardHtml(item) {
    const certified = item.cert && item.cert.state === 'verified';
    return (
      '<li class="card ' +
      (state.selectedId === item.id ? 'is-selected' : '') +
      '" data-id="' +
      esc(item.id) +
      '">' +
      '<button type="button" class="card__hit" data-open="' +
      esc(item.id) +
      '"><span class="sr-only">查看房源详情 ' +
      esc(item.id) +
      ' ' +
      esc(item.title) +
      '</span></button>' +
      '<div class="card__top">' +
      '<span class="card__id">' +
      esc(item.id) +
      '</span>' +
      (certified ? '<span class="badge badge--cert">已认证</span>' : '') +
      (item.featured ? '<span class="badge badge--featured">推荐</span>' : '') +
      (item.status === 'leased' ? '<span class="badge badge--leased">已租出</span>' : '') +
      '</div>' +
      '<h3 class="card__title">' +
      esc(item.title) +
      '</h3>' +
      '<p class="card__addr">' +
      esc(item.city) +
      ' · ' +
      esc(item.district) +
      ' · ' +
      esc(item.address) +
      '</p>' +
      '<dl class="card__specs">' +
      '<div><dt>面积</dt><dd>' +
      item.area +
      ' ㎡</dd></div>' +
      '<div><dt>日租金</dt><dd>' +
      item.price.toFixed(2) +
      ' 元</dd></div>' +
      '<div><dt>层高</dt><dd>' +
      item.ceiling +
      ' m</dd></div>' +
      '<div><dt>月台</dt><dd>' +
      item.dock +
      ' 个</dd></div>' +
      '</dl>' +
      '<div class="card__foot">' +
      '<span>' +
      esc(item.use.map(useLabel).join(' · ')) +
      '</span>' +
      '<span class="card__dist">' +
      esc(item.distanceText) +
      '</span>' +
      '</div>' +
      '</li>'
    );
  }

  function renderCards() {
    const list = $('cards');
    if (!items.length) {
      list.innerHTML = '';
      $('empty').hidden = false;
      return;
    }
    $('empty').hidden = true;
    list.innerHTML = items.map(cardHtml).join('');
  }

  /* ---------- 仓图（工程图纸风格，程序化绘制，无地图 API） ---------- */
  function renderMap() {
    const svg = $('map');
    if (!state.catalog) return;
    const city = cityObj(state.city);
    const parts = [];

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    const grow = (lat, lng) => {
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
      minLng = Math.min(minLng, lng);
      maxLng = Math.max(maxLng, lng);
    };

    const ref = state.mode === 'nearby' ? state.ref : null;
    if (ref) {
      const dLat = state.radiusKm / 110.574;
      const dLng = state.radiusKm / (111.32 * Math.cos((ref.lat * Math.PI) / 180));
      grow(ref.lat - dLat, ref.lng - dLng);
      grow(ref.lat + dLat, ref.lng + dLng);
    }
    items.forEach((i) => grow(i.lat, i.lng));
    if (!Number.isFinite(minLat)) {
      const c = city || { lat: 31.2304, lng: 121.4737 };
      grow(c.lat - 0.25, c.lng - 0.3);
      grow(c.lat + 0.25, c.lng + 0.3);
    }

    const midLat = (minLat + maxLat) / 2;
    const midLng = (minLng + maxLng) / 2;
    const spanLat = Math.max(maxLat - minLat, 0.03);
    const spanLng = Math.max(maxLng - minLng, 0.03);
    minLat = midLat - spanLat / 2;
    maxLat = midLat + spanLat / 2;
    minLng = midLng - spanLng / 2;
    maxLng = midLng + spanLng / 2;

    const kmPerLng = 111.32 * Math.cos((midLat * Math.PI) / 180);
    const spanKmX = (maxLng - minLng) * kmPerLng;
    const spanKmY = (maxLat - minLat) * 110.574;
    const scale = Math.min(
      (MAP_W - 2 * MAP_PAD) / Math.max(spanKmX, 0.4),
      (MAP_H - 2 * MAP_PAD) / Math.max(spanKmY, 0.4)
    );
    const offX = (MAP_W - spanKmX * scale) / 2;
    const offY = (MAP_H - spanKmY * scale) / 2;
    const px = (lat, lng) => [
      offX + (lng - minLng) * kmPerLng * scale,
      offY + (maxLat - lat) * 110.574 * scale,
    ];
    projection = { minLat, maxLat, minLng, kmPerLng, scale, offX, offY };

    // 图框
    parts.push(
      '<rect x="0.5" y="0.5" width="' +
        (MAP_W - 1) +
        '" height="' +
        (MAP_H - 1) +
        '" fill="none" stroke="var(--mcode-border)" />'
    );

    // 街区网格
    const step = GRID_KM.find((s) => s * scale >= 30) || 500;
    for (let k = 0; k <= spanKmX + step; k += step) {
      const x = offX + k * scale;
      if (x < 6 || x > MAP_W - 6) continue;
      const major = Math.round(k / step) % 5 === 0;
      parts.push(
        '<line x1="' +
          x.toFixed(1) +
          '" y1="0" x2="' +
          x.toFixed(1) +
          '" y2="' +
          MAP_H +
          '" stroke="var(--' +
          (major ? 'grid-major' : 'grid-line') +
          ')" stroke-width="' +
          (major ? 1.2 : 0.8) +
          '" />'
      );
    }
    for (let k = 0; k <= spanKmY + step; k += step) {
      const y = offY + k * scale;
      if (y < 6 || y > MAP_H - 6) continue;
      const major = Math.round(k / step) % 5 === 0;
      parts.push(
        '<line x1="0" y1="' +
          y.toFixed(1) +
          '" x2="' +
          MAP_W +
          '" y2="' +
          y.toFixed(1) +
          '" stroke="var(--' +
          (major ? 'grid-major' : 'grid-line') +
          ')" stroke-width="' +
          (major ? 1.2 : 0.8) +
          '" />'
      );
    }

    // 参照点半径圈
    if (ref) {
      const [cx, cy] = px(ref.lat, ref.lng);
      const r = Math.min(state.radiusKm * scale, MAP_W);
      parts.push(
        '<circle cx="' +
          cx.toFixed(1) +
          '" cy="' +
          cy.toFixed(1) +
          '" r="' +
          r.toFixed(1) +
          '" fill="var(--mcode-accent-soft)" stroke="var(--mcode-accent)" stroke-width="1.2" stroke-dasharray="7 5" />'
      );
      parts.push(
        '<g stroke="var(--mcode-accent)" stroke-width="1.4">' +
          '<line x1="' +
          (cx - 13).toFixed(1) +
          '" y1="' +
          cy.toFixed(1) +
          '" x2="' +
          (cx + 13).toFixed(1) +
          '" y2="' +
          cy.toFixed(1) +
          '" />' +
          '<line x1="' +
          cx.toFixed(1) +
          '" y1="' +
          (cy - 13).toFixed(1) +
          '" x2="' +
          cx.toFixed(1) +
          '" y2="' +
          (cy + 13).toFixed(1) +
          '" />' +
          '</g>' +
          '<circle cx="' +
          cx.toFixed(1) +
          '" cy="' +
          cy.toFixed(1) +
          '" r="3.4" fill="var(--mcode-accent)" />'
      );
    }

    // 仓库方块
    const maxArea = items.reduce((m, i) => Math.max(m, i.area), 1);
    for (const item of items) {
      const [x, y] = px(item.lat, item.lng);
      const size = Math.max(9, Math.min(26, 8 + Math.sqrt(item.area / maxArea) * 16));
      const selected = state.selectedId === item.id;
      const leased = item.status !== 'vacant';
      const certified = item.cert && item.cert.state === 'verified';
      const fill = selected
        ? 'var(--mcode-accent)'
        : leased
          ? 'var(--mcode-text-subtle)'
          : 'var(--mcode-text)';
      const stroke = selected
        ? 'var(--mcode-text)'
        : certified
          ? 'var(--mcode-success)'
          : 'var(--mcode-text)';
      parts.push(
        '<g data-id="' +
          esc(item.id) +
          '" tabindex="0" role="button" aria-label="' +
          esc(item.id + ' ' + item.title + '，面积 ' + item.area + ' 平方米，' + item.distanceText) +
          '" style="cursor:pointer">' +
          '<title>' +
          esc(item.title + ' · ' + item.area + '㎡ · ' + item.price.toFixed(2) + ' 元/㎡·天') +
          '</title>' +
          '<rect x="' +
          (x - size / 2).toFixed(1) +
          '" y="' +
          (y - size / 2).toFixed(1) +
          '" width="' +
          size.toFixed(1) +
          '" height="' +
          size.toFixed(1) +
          '" rx="2" fill="' +
          fill +
          '" stroke="' +
          stroke +
          '" stroke-width="' +
          (selected ? 2 : certified ? 1.6 : 1) +
          '" ' +
          (leased ? 'stroke-dasharray="3 2" ' : '') +
          '/>' +
          '</g>'
      );
    }

    // 比例尺
    const barKm = BAR_KM.find((s) => s * scale >= 46) || 500;
    const barPx = barKm * scale;
    const by = MAP_H - 20;
    parts.push(
      '<g stroke="var(--mcode-text)" stroke-width="1.4" fill="none">' +
        '<path d="M16 ' +
        (by - 5) +
        ' v10 h' +
        barPx.toFixed(1) +
        ' v-10" />' +
        '</g>' +
        '<text x="16" y="' +
        (by + 15) +
        '" fill="var(--mcode-text-muted)" font-size="11" font-family="ui-monospace, monospace">' +
        barKm +
        ' km</text>'
    );

    // 图签
    const scope = meta ? meta.scope : city ? city.name : '—';
    const other = state.catalog
      ? state.catalog.total - (state.catalog.counts[state.city] || 0)
      : 0;
    const tbCell = (k, v) =>
      '<div class="tb"><span class="tb__k">' +
      esc(k) +
      '</span><span class="tb__v">' +
      esc(v) +
      '</span></div>';
    $('titleBlock').innerHTML =
      tbCell('图别', '仓位置分布图') +
      tbCell('范围', scope) +
      tbCell('命中', items.length + ' 处 / 其他城市 ' + other + ' 处') +
      (ref ? tbCell('参照点', state.refLabel || '手动参照点') : '') +
      tbCell('投影', '等距圆柱');

    svg.innerHTML = parts.join('');

    $('mapCaption').innerHTML =
      '<span class="lg"><i class="lg__sw lg__sw--vacant"></i>空置可租</span>' +
      '<span class="lg"><i class="lg__sw lg__sw--leased"></i>已租出</span>' +
      '<span class="lg"><i class="lg__sw lg__sw--cert"></i>演示已认证</span>' +
      (state.mode === 'nearby'
        ? '<span class="lg__hint">点击仓图空白处可移动参照点</span>'
        : '');
  }

  function render() {
    renderHeader();
    renderCityRail();
    renderChips();
    renderCards();
    renderMap();
  }

  /* ---------- 详情抽屉 ---------- */
  async function openDetail(id) {
    let d;
    try {
      const res = await fetch('/api/listings/' + encodeURIComponent(id));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      d = await res.json();
    } catch (err) {
      $('resultCount').textContent = '房源详情载入失败：' + err.message;
      return;
    }
    const certified = d.cert && d.cert.state === 'verified';
    const specs = [
      ['面积', d.area + ' ㎡'],
      ['日租金', d.price.toFixed(2) + ' 元/㎡·天'],
      ['层高', d.ceiling + ' m'],
      ['层数', d.floor + ' 层'],
      ['地坪承重', d.load + ' 吨/㎡'],
      ['消防等级', d.fire],
      ['月台', d.dock + ' 个'],
      ['电力容量', d.power],
      ['可入住', d.available],
      ['发布时间', d.published],
    ];

    $('sheetId').textContent = d.id + ' · ' + d.city + ' ' + d.district;
    $('sheetTitle').textContent = d.title;
    $('sheetBody').innerHTML =
      '<p class="card__addr">' +
      esc(d.address) +
      '</p>' +
      '<p style="margin-top:6px">' +
      esc((d.useLabels || []).join(' · ')) +
      ' · ' +
      (d.status === 'vacant' ? '空置可租' : '已租出') +
      '</p>' +
      '<dl class="specgrid">' +
      specs
        .map(
          (s) =>
            '<div class="specgrid__item"><div class="specgrid__k">' +
            esc(s[0]) +
            '</div><div class="specgrid__v">' +
            esc(s[1]) +
            '</div></div>'
        )
        .join('') +
      '</dl>' +
      '<h3>房源描述</h3><p>' +
      esc(d.desc) +
      '</p>' +
      '<h3>真实性认证</h3>' +
      (certified
        ? '<div class="certpanel certpanel--ok">' +
          '<div class="certpanel__no">' +
          esc(d.cert.no) +
          '</div>' +
          '<div>业主类型：' +
          esc(d.cert.ownerType) +
          ' · 有效期至 ' +
          esc(d.cert.validUntil) +
          '</div>' +
          '<div style="margin-top:6px">该认证为演示标注，不构成对业主身份或产权的真实对外核验。</div>' +
          '</div>'
        : '<div class="certpanel"><div>该房源未做认证。签约前请自行核实产权与业主身份信息。</div></div>') +
      '<h3>说明</h3>' +
      '<p>房源名称、地址、价格与技术参数均为演示虚构数据。轻应用版仅提供找仓浏览；咨询业主、提交认证与出租保证金能力见租个仓主站。租金由业主与租客线下自行结算，平台不代收任何资金。</p>';

    lastFocused = document.activeElement;
    $('sheet').hidden = false;
    $('sheetClose').focus();
  }

  function closeDetail() {
    $('sheet').hidden = true;
    if (lastFocused && lastFocused.focus) lastFocused.focus();
  }

  /* ---------- 交互 ---------- */
  function apply() {
    saveView();
    renderHeader();
    renderChips();
    void loadListings();
  }

  function setMode(mode) {
    state.mode = mode;
    if (mode === 'nearby' && !state.ref) {
      const c = cityObj(state.city);
      if (c) {
        state.ref = { lat: c.lat, lng: c.lng };
        state.refLabel = state.city + ' · 市中心';
      }
    }
    apply();
  }

  function setCity(name) {
    state.city = name;
    state.mode = 'city';
    state.selectedId = null;
    apply();
  }

  function resetAll() {
    state.q = '';
    state.uses = [];
    state.area = '';
    state.priceMax = null;
    state.certOnly = false;
    state.vacantOnly = true;
    state.sort = 'rec';
    state.selectedId = null;
    apply();
  }

  function bind() {
    document.querySelectorAll('.segmented__btn').forEach((btn) => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });

    $('cityChip').addEventListener('click', () => {
      const panel = $('cityPanel');
      const open = panel.hidden;
      panel.hidden = !open;
      $('cityChip').setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.citypicker')) {
        $('cityPanel').hidden = true;
        $('cityChip').setAttribute('aria-expanded', 'false');
      }
    });

    $('cityRail').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-city]');
      if (!btn) return;
      if (btn.dataset.city === '__nearby') setMode('nearby');
      else setCity(btn.dataset.city);
    });

    $('cityPanel').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-city]');
      if (!btn) return;
      setCity(btn.dataset.city);
      $('cityPanel').hidden = true;
      $('cityChip').setAttribute('aria-expanded', 'false');
    });

    $('useChips').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-use]');
      if (!btn) return;
      const id = btn.dataset.use;
      const i = state.uses.indexOf(id);
      if (i >= 0) state.uses.splice(i, 1);
      else state.uses.push(id);
      apply();
    });

    $('areaChips').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-area]');
      if (!btn) return;
      state.area = btn.dataset.area;
      apply();
    });

    $('priceChips').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-price]');
      if (!btn) return;
      state.priceMax = btn.dataset.price === '' ? null : Number(btn.dataset.price);
      apply();
    });

    $('radiusChips').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-radius]');
      if (!btn) return;
      state.radiusKm = Number(btn.dataset.radius);
      apply();
    });

    $('certOnly').addEventListener('change', (e) => {
      state.certOnly = e.target.checked;
      apply();
    });
    $('vacantOnly').addEventListener('change', (e) => {
      state.vacantOnly = e.target.checked;
      apply();
    });
    $('sort').addEventListener('change', (e) => {
      state.sort = e.target.value;
      apply();
    });
    $('resetBtn').addEventListener('click', resetAll);

    $('resetRefBtn').addEventListener('click', () => {
      const c = cityObj(state.city);
      if (!c) return;
      state.ref = { lat: c.lat, lng: c.lng };
      state.refLabel = state.city + ' · 市中心';
      apply();
    });

    $('q').addEventListener('input', (e) => {
      state.q = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        saveView();
        void loadListings();
      }, 220);
    });
    $('searchForm').addEventListener('submit', (e) => e.preventDefault());

    $('cards').addEventListener('click', (e) => {
      const hit = e.target.closest('[data-open]');
      if (!hit) return;
      void openDetail(hit.dataset.open);
    });

    const svg = $('map');
    svg.addEventListener('click', (e) => {
      const node = e.target.closest('[data-id]');
      if (node) {
        state.selectedId = state.selectedId === node.dataset.id ? null : node.dataset.id;
        renderCards();
        renderMap();
        if (state.selectedId) {
          const card = document.querySelector('.card[data-id="' + state.selectedId + '"]');
          if (card) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        return;
      }
      if (state.mode === 'nearby' && projection) {
        const rect = svg.getBoundingClientRect();
        const x = ((e.clientX - rect.left) * MAP_W) / rect.width;
        const y = ((e.clientY - rect.top) * MAP_H) / rect.height;
        const p = projection;
        const lng = p.minLng + (x - p.offX) / (p.kmPerLng * p.scale);
        const lat = p.maxLat - (y - p.offY) / (110.574 * p.scale);
        state.ref = { lat: Number(lat.toFixed(4)), lng: Number(lng.toFixed(4)) };
        state.refLabel = '手动参照点';
        apply();
      }
    });
    svg.addEventListener('keydown', (e) => {
      const node = e.target.closest('[data-id]');
      if (!node) return;
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      }
    });

    $('sheetClose').addEventListener('click', closeDetail);
    $('sheet').addEventListener('click', (e) => {
      if (e.target === $('sheet')) closeDetail();
    });
    document.addEventListener('keydown', (e) => {
      if ($('sheet').hidden) return;
      if (e.key === 'Escape') {
        closeDetail();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = $('sheet').querySelectorAll('button, [href], input, select, textarea');
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveView();
    });
  }

  async function init() {
    loadView();
    bind();
    try {
      const res = await fetch('/api/catalog');
      const data = await res.json();
      state.catalog = data;
    } catch (err) {
      $('resultCount').textContent = '房源目录载入失败：' + err.message;
      return;
    }
    if (state.mode === 'nearby' && !state.ref) {
      const c = cityObj(state.city);
      if (c) {
        state.ref = { lat: c.lat, lng: c.lng };
        state.refLabel = state.city + ' · 市中心';
      }
    }
    render();
    await loadListings();
  }

  init();
})();

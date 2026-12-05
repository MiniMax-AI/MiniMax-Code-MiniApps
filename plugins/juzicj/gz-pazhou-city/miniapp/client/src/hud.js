import { TIME_LABELS } from './time-of-day.js';

export function createHud() {
  const root = document.getElementById('hud');
  root.insertAdjacentHTML('beforeend', `
    <div class="hud-top">
      <header class="status-bar panel">
        <h1>广州琶洲—广州塔</h1>
        <div id="hud-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true" aria-label="时段、推测建筑状态与碰撞提示"></div>
        <div id="telemetry" class="instrument-readings" aria-live="off">
          <div class="reading"><span class="reading-label">当前道路</span><span id="reading-road" class="reading-value reading-road">—</span></div>
          <div class="reading"><span class="reading-label">经纬度</span><span class="reading-value"><span id="reading-lon">—</span><br><span id="reading-lat">—</span></span></div>
          <div class="reading"><span class="reading-label">速度</span><span id="reading-speed" class="reading-value">—</span><span class="reading-unit">km/h</span></div>
          <div class="reading"><span class="reading-label">帧率</span><span id="reading-fps" class="reading-value">—</span><span class="reading-unit">FPS</span></div>
        </div>
        <p id="status-note" class="status-note" aria-hidden="true" hidden>（当前位置与推测建筑重叠，推测建筑碰撞暂未启用）</p>
      </header>
      <div class="top-actions">
        <button id="time-toggle" type="button" aria-label="切换时段，当前白天">白天 · T</button>
        <button id="infill-toggle" type="button" aria-label="隐藏推测建筑" aria-pressed="true">隐藏推测建筑</button>
      </div>
    </div>
    <section class="map-panel" aria-label="小地图">
      <header class="panel"><span>周边地图</span><button id="map-toggle" type="button" aria-label="隐藏小地图" aria-expanded="true" aria-controls="minimap">隐藏 · M</button></header>
      <div class="map-dial panel">
        <canvas id="minimap" width="220" height="220" role="img" aria-label="以角色为中心的道路、水体、建筑与指北针，比例约一比四千"></canvas>
        <div class="compass-ring" aria-hidden="true"><span class="compass-n">N</span><span class="compass-e">E</span><span class="compass-s">S</span><span class="compass-w">W</span></div>
        <div class="map-scale" aria-hidden="true"><span>100 m</span></div>
      </div>
    </section>
    <aside class="side-panels" aria-label="漫游说明">
      <section class="fold panel">
        <button type="button" aria-label="展开或折叠操作说明" aria-expanded="true" aria-controls="controls-content">操作说明</button>
        <div id="controls-content" class="fold-content is-open"><div><p><kbd>WASD / 方向键</kbd> 移动，<kbd>Shift</kbd> 跑，<kbd>空格</kbd> 跳。点击画面锁定鼠标并转动视角，<kbd>Esc</kbd> 释放鼠标，滚轮调整相机距离。<kbd>M</kbd> 切换小地图，<kbd>T</kbd> 切换白天、黄昏、夜晚。水中移动速度减半。</p></div></div>
      </section>
      <section class="fold panel">
        <button type="button" aria-label="展开或折叠关于数据" aria-expanded="false" aria-controls="data-content">关于数据</button>
        <div id="data-content" class="fold-content" hidden><div><p>地图数据 © OpenStreetMap contributors，ODbL 1.0。广州塔（600m）、广州国际金融中心（440.2m）、广州周大福金融中心（530m）的高度为公开资料近似值。推测建筑不是真实数据，仅用于场景补全。</p></div></div>
      </section>
    </aside>
  `);
  const loading = document.getElementById('loading');
  const status = document.getElementById('hud-status');
  const statusNote = document.getElementById('status-note');
  const readings = Object.fromEntries(['road', 'lon', 'lat', 'speed', 'fps'].map(key =>
    [key, document.getElementById(`reading-${key}`)]));
  const mapCanvas = document.getElementById('minimap');
  const mapButton = document.getElementById('map-toggle');
  const infillButton = document.getElementById('infill-toggle');
  const timeButton = document.getElementById('time-toggle');
  const toggleMap = () => {
    mapCanvas.hidden = !mapCanvas.hidden;
    mapButton.setAttribute('aria-expanded', String(!mapCanvas.hidden));
    mapButton.setAttribute('aria-label', mapCanvas.hidden ? '显示小地图' : '隐藏小地图');
    mapButton.textContent = mapCanvas.hidden ? '显示 · M' : '隐藏 · M';
  };
  mapButton.addEventListener('click', toggleMap);
  window.addEventListener('keydown', event => {
    if (event.code === 'KeyM' && !event.repeat && !/INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) toggleMap();
  });
  for (const button of root.querySelectorAll('.fold > button')) {
    const content = document.getElementById(button.getAttribute('aria-controls'));
    content.addEventListener('transitionend', event => {
      if (event.target === content && event.propertyName === 'grid-template-rows' &&
          button.getAttribute('aria-expanded') === 'false') content.hidden = true;
    });
    button.addEventListener('click', () => {
      const expanded = button.getAttribute('aria-expanded') !== 'true';
      button.setAttribute('aria-expanded', String(expanded));
      if (expanded) {
        content.hidden = false;
        // Commit the collapsed grid before starting the opening transition.
        void content.offsetHeight;
        content.classList.add('is-open');
      } else {
        content.classList.remove('is-open');
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) content.hidden = true;
      }
    });
  }
  return {
    mapCanvas,
    bindInfill(callback) { infillButton.addEventListener('click', callback); },
    bindTimeOfDay(callback) {
      timeButton.addEventListener('click', callback);
      window.addEventListener('keydown', event => {
        if (event.code !== 'KeyT' || event.repeat || /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
        event.preventDefault();
        callback();
      });
    },
    setInfillVisible(visible) {
      infillButton.setAttribute('aria-pressed', String(visible));
      const label = visible ? '隐藏推测建筑' : '显示推测建筑';
      infillButton.textContent = label;
      infillButton.setAttribute('aria-label', label);
    },
    update(state) {
      const p = state.player;
      const timeLabel = TIME_LABELS[state.timeOfDay];
      timeButton.textContent = `${timeLabel} · T`;
      timeButton.setAttribute('aria-label', `切换时段，当前${timeLabel}`);
      readings.road.textContent = p.road;
      readings.lon.textContent = `${p.lon.toFixed(5)}°E`;
      readings.lat.textContent = `${p.lat.toFixed(5)}°N`;
      readings.speed.textContent = p.speedKmh.toFixed(1);
      readings.fps.textContent = String(Math.round(state.fps));
      statusNote.hidden = !state.infillCollisionDeferred;
      const announcement = `${timeLabel}　推测建筑：${state.infillVisible ? '显示' : '隐藏'}` +
        (state.infillCollisionDeferred ? '（当前位置与推测建筑重叠，推测建筑碰撞暂未启用）' : '');
      if (status.textContent !== announcement) status.textContent = announcement;
    },
    ready() { loading.hidden = true; },
    error(error) {
      loading.hidden = false;
      loading.setAttribute('role', 'alert');
      loading.textContent = '场景加载失败，请刷新重试。';
      console.error(error);
    },
  };
}

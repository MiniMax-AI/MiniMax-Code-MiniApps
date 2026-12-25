(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MinimaxCallGraph = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* 修改备注：2026-12-19，Mavis，
     调用图配色固定为白底黑字：SVG 呈现属性不解析 CSS 变量，主题切换会导致底色和文字失效 */
  const CALL_GRAPH_COLORS = {
    surface: '#ffffff',
    text: '#1d1d1f',
    border: '#d1d1d6',
    edge: '#6b7280',
    external: '#9ca3af',
    highlight: '#c2410c',
  };

  const NODE_WIDTH = 200;
  const NODE_HEIGHT = 38;
  const GAP_X = 24;
  const GAP_Y = 18;
  const LAYER_GAP = 54;
  const MARGIN = 32;
  /** 每层并排节点数按总量动态决定，避免大项目画幅失衡（过宽或过窄）。 */
  const nodesPerRow = (count) => Math.max(3, Math.min(12, Math.round(Math.sqrt(count * 0.35))));

  /**
   * 按调用深度分层排布节点，并生成连线路径。
   * @param {{ nodes: object[], edges: object[] }} model 调用图模型
   * @returns {{ nodes: object[], edges: object[], width: number, height: number }} 布局结果
   */
  function layoutCallGraph(model) {
    const nodes = (model && model.nodes ? model.nodes : []).slice();
    const byDepth = new Map();
    for (const node of nodes) {
      const depth = Number.isFinite(node.depth) ? node.depth : 0;
      if (!byDepth.has(depth)) byDepth.set(depth, []);
      byDepth.get(depth).push(node);
    }
    const depths = [...byDepth.keys()].sort((a, b) => a - b);

    const positions = new Map();
    const rows = [];
    const perRow = nodesPerRow(nodes.length);
    let y = MARGIN;
    let lastRowY = MARGIN;
    for (const depth of depths) {
      const layer = byDepth
        .get(depth)
        .slice()
        .sort((a, b) => String(a.label || '').localeCompare(String(b.label || '')));
      for (let i = 0; i < layer.length; i += perRow) {
        const chunk = layer.slice(i, i + perRow);
        const rowWidth = chunk.length * NODE_WIDTH + Math.max(0, chunk.length - 1) * GAP_X;
        rows.push({ items: chunk, width: rowWidth });
        for (const node of chunk) {
          positions.set(node.id, { node, x: MARGIN, y, width: NODE_WIDTH, height: NODE_HEIGHT });
        }
        lastRowY = y;
        y += NODE_HEIGHT + GAP_Y;
      }
      y += LAYER_GAP;
    }

    let maxWidth = 0;
    for (const row of rows) maxWidth = Math.max(maxWidth, row.width);
    for (const row of rows) {
      let x = MARGIN + Math.max(0, (maxWidth - row.width) / 2);
      for (const node of row.items) {
        const position = positions.get(node.id);
        if (!position) continue;
        position.x = x;
        x += NODE_WIDTH + GAP_X;
      }
    }

    /* 修改备注：2026-12-20，Mavis，层级自下而上：根节点（入口）在底部，被调用方在上方，箭头由下向上 */
    const height = Math.max(360, lastRowY + NODE_HEIGHT + MARGIN);
    for (const position of positions.values()) {
      position.y = MARGIN + (lastRowY - position.y);
    }

    const edges = [];
    for (const edge of (model && model.edges ? model.edges : [])) {
      const from = positions.get(edge.from);
      const to = positions.get(edge.to);
      if (!from || !to) continue;
      /* 从调用方上边缘出发、到被调用方下边缘结束：箭头方向为从下往上、从左往右 */
      const fromX = from.x + from.width / 2;
      const toX = to.x + to.width / 2;
      const startY = from.y;
      const endY = to.y + to.height;
      const rise = endY - startY;
      const forward = toX >= fromX;
      const bend = Math.max(24, Math.abs(toX - fromX) * 0.45);
      const c1x = forward ? fromX + bend : fromX - bend;
      const c2x = toX - bend;
      edges.push({
        ...edge,
        path: `M ${fromX} ${startY} C ${c1x} ${startY + rise * 0.35}, ${c2x} ${endY - rise * 0.35}, ${toX} ${endY}`,
      });
    }

    const width = Math.max(640, maxWidth + MARGIN * 2);
    return { nodes: [...positions.values()], edges, width, height };
  }

  /**
   * 取文件路径的最后一段作为显示名。
   * @param {string} file 文件路径
   * @returns {string} 文件名
   */
  function basenameOf(file) {
    const parts = String(file || '').split('/');
    return parts[parts.length - 1] || String(file || '');
  }

  /**
   * 对子图重新计算「距根节点深度」（Kahn 拓扑最长路径）。
   * @param {object[]} nodes 节点
   * @param {object[]} edges 边
   */
  function applyDepths(nodes, edges) {
    const successors = new Map();
    const indegree = new Map();
    for (const node of nodes) {
      successors.set(node.id, []);
      indegree.set(node.id, 0);
    }
    const seen = new Set();
    for (const edge of edges) {
      if (edge.from === edge.to || !successors.has(edge.from) || !indegree.has(edge.to)) continue;
      const key = `${edge.from}\u0000${edge.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      successors.get(edge.from).push(edge.to);
      indegree.set(edge.to, indegree.get(edge.to) + 1);
    }
    const depth = new Map();
    const queue = [];
    for (const node of nodes) {
      if (indegree.get(node.id) === 0) {
        depth.set(node.id, 0);
        queue.push(node.id);
      }
    }
    while (queue.length > 0) {
      const id = queue.shift();
      const next = depth.get(id) + 1;
      for (const to of successors.get(id) || []) {
        if (!depth.has(to) || depth.get(to) < next) depth.set(to, next);
        indegree.set(to, indegree.get(to) - 1);
        if (indegree.get(to) === 0) queue.push(to);
      }
    }
    for (const node of nodes) node.depth = depth.get(node.id) || 0;
  }

  /**
   * 按文件聚合调用图：文件内调用折叠，跨文件边按调用次数加权，外部调用折叠为一个灰色节点。
   * @param {object} model 原始调用图
   * @returns {object} 文件级调用图
   */
  function aggregateByFile(model) {
    const sourceNodes = (model && model.nodes) || [];
    const sourceEdges = (model && model.edges) || [];
    const nodeById = new Map(sourceNodes.map((node) => [node.id, node]));

    const fileNodes = new Map();
    for (const node of sourceNodes) {
      if (node.external) continue;
      const file = node.file || '(unknown)';
      if (!fileNodes.has(file)) {
        fileNodes.set(file, {
          id: `file:${file}`,
          label: basenameOf(file),
          file,
          line: 1,
          external: false,
          depth: 0,
          methodCount: 0,
        });
      }
      fileNodes.get(file).methodCount += 1;
    }

    const crossFile = new Map();
    const externalByFile = new Map();
    for (const edge of sourceEdges) {
      const from = nodeById.get(edge.from);
      const to = nodeById.get(edge.to);
      if (!from || !to || from.external) continue;
      const fromFile = from.file || '(unknown)';
      if (to.external) {
        externalByFile.set(fromFile, (externalByFile.get(fromFile) || 0) + 1);
        continue;
      }
      const toFile = to.file || '(unknown)';
      if (fromFile === toFile) continue;
      const key = `${fromFile}\u0000${toFile}`;
      const row = crossFile.get(key) || { from: fromFile, to: toFile, count: 0 };
      row.count += 1;
      crossFile.set(key, row);
    }

    const nodes = [...fileNodes.values()];
    const edges = [];
    for (const row of crossFile.values()) {
      edges.push({ from: `file:${row.from}`, to: `file:${row.to}`, external: false, count: row.count });
    }
    let externalTotal = 0;
    for (const count of externalByFile.values()) externalTotal += count;
    if (externalTotal > 0) {
      nodes.push({
        id: 'file:__external__',
        label: '外部调用',
        file: '',
        line: 0,
        external: true,
        depth: 0,
        callCount: externalTotal,
      });
      for (const [file, count] of externalByFile) {
        edges.push({ from: `file:${file}`, to: 'file:__external__', external: true, count });
      }
    }

    applyDepths(nodes, edges);
    return { nodes, edges, stats: model && model.stats, level: 'file' };
  }

  /**
   * 取若干中心节点的邻域子图（向上追溯调用者、向下追溯被调用者）。
   * @param {object} model 原始调用图
   * @param {string[]} centerIds 中心节点 ID
   * @param {number} upDepth 向上层数
   * @param {number} downDepth 向下层数
   * @returns {object} 邻域子图
   */
  function buildNeighborhood(model, centerIds, upDepth, downDepth) {
    const sourceNodes = (model && model.nodes) || [];
    const sourceEdges = (model && model.edges) || [];
    const nodeById = new Map(sourceNodes.map((node) => [node.id, node]));
    const outgoing = new Map();
    const incoming = new Map();
    for (const node of sourceNodes) {
      outgoing.set(node.id, []);
      incoming.set(node.id, []);
    }
    for (const edge of sourceEdges) {
      if (!outgoing.has(edge.from) || !incoming.has(edge.to)) continue;
      outgoing.get(edge.from).push(edge.to);
      incoming.get(edge.to).push(edge.from);
    }

    const centers = (centerIds || []).filter((id) => nodeById.has(id));
    const included = new Set(centers);
    const walk = (seeds, depth, adjacency) => {
      let frontier = seeds;
      for (let d = 0; d < depth && frontier.length; d += 1) {
        const next = [];
        for (const id of frontier) {
          for (const neighbor of adjacency.get(id) || []) {
            if (included.has(neighbor)) continue;
            included.add(neighbor);
            next.push(neighbor);
          }
        }
        frontier = next;
      }
    };
    walk(centers, upDepth, incoming);
    walk(centers, downDepth, outgoing);

    const centerSet = new Set(centers);
    const nodes = sourceNodes
      .filter((node) => included.has(node.id))
      .map((node) => ({
        ...node,
        focus: centerSet.has(node.id),
        context: !centerSet.has(node.id),
      }));
    const edges = sourceEdges.filter((edge) => included.has(edge.from) && included.has(edge.to));
    applyDepths(nodes, edges);
    return { nodes, edges, stats: model && model.stats, level: 'focus' };
  }

  /**
   * 选一个代表性入口：无调用者的函数中下游最多的那个；没有入口时选出度最大的。
   * @param {object} model 调用图
   * @returns {string|null} 节点 ID
   */
  function pickDefaultFocus(model) {
    const nodes = (model && model.nodes) || [];
    const edges = (model && model.edges) || [];
    const internal = nodes.filter((node) => !node.external);
    if (!internal.length) return null;
    const outDegree = new Map(internal.map((node) => [node.id, 0]));
    const inDegree = new Map(internal.map((node) => [node.id, 0]));
    for (const edge of edges) {
      if (outDegree.has(edge.from)) outDegree.set(edge.from, outDegree.get(edge.from) + 1);
      if (inDegree.has(edge.to)) inDegree.set(edge.to, inDegree.get(edge.to) + 1);
    }
    const roots = internal.filter((node) => inDegree.get(node.id) === 0);
    const pool = roots.length ? roots : internal;
    return pool.reduce((best, node) => (outDegree.get(node.id) > outDegree.get(best.id) ? node : best), pool[0]).id;
  }

  /**
   * 根据视图模式把原始调用图变换为当前要渲染的子图。
   * @param {object} model 原始调用图
   * @param {object} options 视图选项 { mode, focusId, drillFile }
   * @returns {object} 待渲染的调用图
   */
  function prepareModel(model, options) {
    const mode = options && options.mode;
    if (mode === 'file') return aggregateByFile(model);
    if (mode === 'focus') {
      const nodes = (model && model.nodes) || [];
      const focusId = options.focusId && nodes.some((node) => node.id === options.focusId)
        ? options.focusId
        : pickDefaultFocus(model);
      if (!focusId) return { nodes: [], edges: [], stats: model && model.stats, level: 'focus' };
      const result = buildNeighborhood(model, [focusId], 2, 2);
      result.focusId = focusId;
      return result;
    }
    if (options && options.drillFile) {
      const centers = ((model && model.nodes) || [])
        .filter((node) => !node.external && node.file === options.drillFile)
        .map((node) => node.id);
      if (centers.length) return buildNeighborhood(model, centers, 1, 1);
    }
    return model;
  }

  /**
   * 截断过长文本，避免节点文字溢出边框。
   * @param {string} text 原文
   * @param {number} max 最大长度
   * @returns {string} 截断后的文本
   */
  function truncate(text, max) {
    const value = String(text || '');
    return value.length > max ? `${value.slice(0, Math.max(1, max - 1))}…` : value;
  }

  /**
   * 创建 SVG 元素。
   * @param {string} name 标签名
   * @param {object} attributes 属性
   * @returns {SVGElement} 元素
   */
  function svgElement(name, attributes) {    const element = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes || {})) element.setAttribute(key, String(value));
    return element;
  }

  /**
   * 触发浏览器下载。
   * @param {Blob} blob 文件内容
   * @param {string} filename 文件名
   */
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /**
   * 构建调用图视图。
   * @param {object} model 调用图模型
   * @param {{ onClose: Function, onRefresh: Function, onJump: Function }} handlers 交互回调
   * @returns {HTMLElement} 视图元素
   */
  function buildCallGraphView(model, handlers, options) {
    const graph = prepareModel(model, options);
    const mode = (options && options.mode) || 'method';
    const nodes = graph.nodes || [];
    const root = document.createElement('div');
    root.className = 'call-graph-view';

    const toolbar = document.createElement('div');
    toolbar.className = 'call-graph-tools';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', '调用层次图操作');

    const addButton = (label, title, action) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-small';
      button.textContent = label;
      button.title = title;
      button.dataset.action = action;
      toolbar.appendChild(button);
      return button;
    };

    addButton('关闭', '关闭调用层次图', 'close');
    for (const [label, title, value] of [
      ['文件级', '按文件聚合显示调用关系，可点击文件下钻', 'file'],
      ['方法级', '显示所有方法的调用关系', 'method'],
      ['聚焦', '从入口函数开始，只看上下游调用链', 'focus'],
    ]) {
      const button = addButton(label, title, `mode-${value}`);
      if (mode === value) button.dataset.active = '1';
    }
    const resetFocusButton = addButton('重置焦点', '回到代表性入口函数', 'reset-focus');
    if (mode !== 'focus') resetFocusButton.hidden = true;
    const refreshButton = addButton('刷新', '重新扫描项目并重建调用图', 'refresh');
    addButton('导出SVG', '下载当前调用图为 SVG', 'export-svg');
    addButton('导出PNG', '下载当前调用图为 PNG', 'export-png');
    addButton('缩放+', '放大调用图', 'zoom-in');
    addButton('缩放-', '缩小调用图', 'zoom-out');
    addButton('适应窗口', '恢复完整视图', 'fit');

    const filterInput = document.createElement('input');
    filterInput.type = 'search';
    filterInput.className = 'call-graph-filter';
    filterInput.placeholder = '按函数名或文件名过滤';
    filterInput.setAttribute('aria-label', '按函数名或文件名过滤');
    toolbar.appendChild(filterInput);
    root.appendChild(toolbar);

    const notice = document.createElement('p');
    notice.className = 'call-graph-notice';
    notice.setAttribute('role', 'status');
    notice.hidden = true;
    root.appendChild(notice);

    const stats = (model && model.stats) || {};
    const modeLabels = { file: '文件级', method: '方法级', focus: '聚焦' };
    const parts = [`当前：${modeLabels[mode] || '方法级'}`];
    if (mode === 'file' && graph.level === 'file') parts.push('点击文件可下钻到它的方法');
    if (mode === 'focus' && graph.focusId) {
      const focusNode = nodes.find((node) => node.id === graph.focusId);
      parts.push(`焦点：${focusNode ? focusNode.label : basenameOf(graph.focusId)}`);
    }
    if (stats.scannedFiles) parts.push(`已扫描 ${stats.scannedFiles} 个文件`);
    if (stats.nodeCount) parts.push(`共 ${stats.nodeCount} 个方法节点`);
    parts.push(`本视图 ${nodes.length} 个节点`);
    if (stats.ambiguousCount) parts.push(`${stats.ambiguousCount} 处同名歧义未连线`);
    if (stats.truncated) parts.push('已触发扫描上限，节点被截断');
    if (stats.externalTruncated) parts.push(`${stats.externalDroppedCount} 个外部调用因超出上限未展示`);
    if (stats.depthTruncated) parts.push('调用层级过深，已截断');
    if (parts.length) {
      notice.textContent = parts.join(' · ');
      notice.hidden = false;
    }

    const canvas = document.createElement('div');
    canvas.className = 'call-graph-canvas';
    root.appendChild(canvas);

    if (!nodes.length) {
      for (const button of toolbar.querySelectorAll('button[data-action]')) {
        const action = button.dataset.action;
        if (action !== 'close' && action !== 'refresh') button.disabled = true;
      }
      const empty = document.createElement('div');
      empty.className = 'call-graph-empty';
      const emptyTitle = document.createElement('h2');
      emptyTitle.textContent = '未在项目中识别到函数定义';
      const emptyText = document.createElement('p');
      emptyText.textContent = '当前项目里没有可分析的函数调用关系。可以先确认项目根目录是否正确，或换用包含函数定义的项目。';
      empty.append(emptyTitle, emptyText);
      canvas.appendChild(empty);
      toolbar.addEventListener('click', async (event) => {
        const button = event.target.closest('button[data-action]');
        if (!button) return;
        const action = button.dataset.action;
        if (action === 'close') {
          handlers.onClose();
          return;
        }
        if (action === 'refresh') {
          refreshButton.disabled = true;
          try {
            await handlers.onRefresh();
          } finally {
            refreshButton.disabled = false;
          }
        }
      });
      return root;
    }

    const layout = layoutCallGraph(graph);
    const svg = svgElement('svg', {
      viewBox: `0 0 ${layout.width} ${layout.height}`,
      width: '100%',
      height: '100%',
      role: 'img',
      'aria-label': '代码调用层次图',
    });
    const defs = svgElement('defs');
    const marker = svgElement('marker', { id: 'call-arrow', markerWidth: 8, markerHeight: 8, refX: 7, refY: 4, orient: 'auto' });
    marker.appendChild(svgElement('path', { d: 'M 0 0 L 8 4 L 0 8 z', fill: CALL_GRAPH_COLORS.edge }));
    defs.appendChild(marker);
    svg.appendChild(defs);

    const edgeGroup = svgElement('g', { class: 'call-graph-edges' });
    for (const edge of layout.edges) {
      const path = svgElement('path', {
        d: edge.path,
        fill: 'none',
        stroke: edge.external ? CALL_GRAPH_COLORS.external : CALL_GRAPH_COLORS.edge,
        'stroke-width': edge.count ? Math.min(4.5, 1.2 + Math.log2(edge.count + 1) * 0.8) : 1.6,
        'marker-end': 'url(#call-arrow)',
      });
      path.dataset.from = edge.from;
      path.dataset.to = edge.to;
      if (edge.count) path.dataset.count = String(edge.count);
      edgeGroup.appendChild(path);
    }
    svg.appendChild(edgeGroup);

    const nodeGroup = svgElement('g', { class: 'call-graph-nodes' });
    const nodeElements = new Map();
    for (const item of layout.nodes) {
      const node = item.node;
      const group = svgElement('g', { transform: `translate(${item.x} ${item.y})`, tabindex: 0 });
      group.dataset.id = node.id;
      group.dataset.label = String(node.label || '');
      group.dataset.file = node.file || '';
      if (node.focus) group.dataset.focus = '1';
      if (node.context) group.dataset.context = '1';
      group.appendChild(
        svgElement('rect', {
          width: item.width,
          height: item.height,
          rx: 8,
          fill: CALL_GRAPH_COLORS.surface,
          stroke: node.focus ? CALL_GRAPH_COLORS.highlight : node.external ? CALL_GRAPH_COLORS.external : CALL_GRAPH_COLORS.border,
          'stroke-width': node.focus ? 2 : 1,
        }),
      );
      const title = svgElement('text', { x: 12, y: 17, fill: CALL_GRAPH_COLORS.text, 'font-size': 13, 'font-weight': 600 });
      title.textContent = truncate(String(node.label || ''), 20);
      group.appendChild(title);
      const subtitle = svgElement('text', { x: 12, y: 31, fill: node.external ? CALL_GRAPH_COLORS.external : CALL_GRAPH_COLORS.text, 'font-size': 11 });
      subtitle.textContent = node.external
        ? `外部调用 · ${node.callCount || 0} 次`
        : node.methodCount
          ? `${node.methodCount} 个方法 · ${truncate(node.file || '', 14)}`
          : truncate(`${node.file || ''}${node.line ? `:${node.line}` : ''}`, 26);
      group.appendChild(subtitle);
      nodeElements.set(node.id, group);
      nodeGroup.appendChild(group);
    }
    svg.appendChild(nodeGroup);
    canvas.appendChild(svg);

    /* 视图变换统一用「缩放比例 + 画布宽高比」描述：
       viewBox 始终与画布同宽高比，SVG 的 meet 适配不会把大图压缩成一条细线 */
    const canvasWidth = () => Math.max(1, canvas.clientWidth || 960);
    const canvasHeight = () => Math.max(1, canvas.clientHeight || 640);
    const fitScale = () => Math.min(canvasWidth() / layout.width, canvasHeight() / layout.height);
    const view = { x: 0, y: 0, scale: 1 };
    const applyView = () => {
      const width = canvasWidth() / view.scale;
      const height = canvasHeight() / view.scale;
      svg.setAttribute('viewBox', `${view.x} ${view.y} ${width} ${height}`);
    };
    const clampScale = (value) => Math.max(fitScale() * 0.4, Math.min(4, value));
    const zoom = (factor) => {
      const centerX = view.x + canvasWidth() / view.scale / 2;
      const centerY = view.y + canvasHeight() / view.scale / 2;
      view.scale = clampScale(view.scale * factor);
      view.x = centerX - canvasWidth() / view.scale / 2;
      view.y = centerY - canvasHeight() / view.scale / 2;
      applyView();
    };
    const fitView = () => {
      view.scale = fitScale();
      view.x = (layout.width - canvasWidth() / view.scale) / 2;
      view.y = (layout.height - canvasHeight() / view.scale) / 2;
      applyView();
    };
    /* 初始视图：根节点在底部，从底部开始展示；「适应窗口」可切换到全图概览 */
    view.scale = Math.max(0.75, Math.min(1, canvasWidth() / layout.width));
    view.x = 0;
    view.y = Math.max(0, layout.height - canvasHeight() / view.scale);
    applyView();
    canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        zoom(event.deltaY < 0 ? 0.9 : 1.1);
      },
      { passive: false },
    );

    let drag = null;
    canvas.addEventListener('mousedown', (event) => {
      drag = { x: event.clientX, y: event.clientY, viewX: view.x, viewY: view.y };
    });
    window.addEventListener('mousemove', (event) => {
      if (!drag) return;
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      view.x = drag.viewX - ((event.clientX - drag.x) / rect.width) * (canvasWidth() / view.scale);
      view.y = drag.viewY - ((event.clientY - drag.y) / rect.height) * (canvasHeight() / view.scale);
      applyView();
    });
    window.addEventListener('mouseup', () => {
      drag = null;
    });

    const clearHighlight = () => {
      for (const group of nodeElements.values()) group.removeAttribute('data-dim');
      for (const path of edgeGroup.querySelectorAll('path')) path.removeAttribute('data-dim');
    };

    const highlightChain = (id) => {
      clearHighlight();
      const related = new Set([id]);
      for (const path of edgeGroup.querySelectorAll('path')) {
        if (path.dataset.from === id) related.add(path.dataset.to);
        if (path.dataset.to === id) related.add(path.dataset.from);
      }
      for (const [nodeId, group] of nodeElements) {
        if (!related.has(nodeId)) group.setAttribute('data-dim', '1');
      }
      for (const path of edgeGroup.querySelectorAll('path')) {
        if (path.dataset.from !== id && path.dataset.to !== id) path.setAttribute('data-dim', '1');
      }
    };

    const applyFilter = () => {
      const keyword = filterInput.value.trim().toLowerCase();
      clearHighlight();
      if (!keyword) return;
      for (const [nodeId, group] of nodeElements) {
        const label = String(group.dataset.label || '').toLowerCase();
        const file = String(group.dataset.file || '').toLowerCase();
        if (!label.includes(keyword) && !file.includes(keyword)) group.setAttribute('data-dim', '1');
      }
    };

    filterInput.addEventListener('input', applyFilter);

    nodeGroup.addEventListener('click', (event) => {
      const group = event.target.closest('g[data-id]');
      if (!group) {
        clearHighlight();
        return;
      }
      const id = group.dataset.id;
      const node = nodes.find((item) => item.id === id);
      if (mode === 'file' && node && !node.external && handlers.onDrillDown) {
        handlers.onDrillDown(node.file);
        return;
      }
      if (mode === 'focus' && handlers.onFocusChange) {
        handlers.onFocusChange(id);
        return;
      }
      highlightChain(id);
    });

    nodeGroup.addEventListener('dblclick', (event) => {
      const group = event.target.closest('g[data-id]');
      if (!group) return;
      const node = nodes.find((item) => item.id === group.dataset.id);
      if (!node || !node.file) return;
      handlers.onJump(node.file, node.line);
    });

    const serializeSvg = () => new XMLSerializer().serializeToString(svg);
    toolbar.addEventListener('click', async (event) => {
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      const action = button.dataset.action;
      if (action === 'close') {
        handlers.onClose();
        return;
      }
      if (action.startsWith('mode-') && handlers.onModeChange) {
        handlers.onModeChange(action.slice(5));
        return;
      }
      if (action === 'reset-focus' && handlers.onFocusChange) {
        handlers.onFocusChange(null);
        return;
      }
      if (action === 'refresh') {
        refreshButton.disabled = true;
        try {
          await handlers.onRefresh();
        } finally {
          refreshButton.disabled = false;
        }
        return;
      }
      if (action === 'zoom-in') return zoom(0.85);
      if (action === 'zoom-out') return zoom(1.18);
      if (action === 'fit') {
        fitView();
        return;
      }
      if (action === 'export-svg') {
        downloadBlob(new Blob([serializeSvg()], { type: 'image/svg+xml;charset=utf-8' }), 'call-graph.svg');
        return;
      }
      if (action === 'export-png') {
        const url = URL.createObjectURL(new Blob([serializeSvg()], { type: 'image/svg+xml;charset=utf-8' }));
        const image = new Image();
        image.onload = () => {
          const scale = 2;
          const canvasEl = document.createElement('canvas');
          canvasEl.width = layout.width * scale;
          canvasEl.height = layout.height * scale;
          const context = canvasEl.getContext('2d');
          context.fillStyle = CALL_GRAPH_COLORS.surface;
          context.fillRect(0, 0, canvasEl.width, canvasEl.height);
          context.drawImage(image, 0, 0, canvasEl.width, canvasEl.height);
          canvasEl.toBlob((blob) => {
            if (blob) downloadBlob(blob, 'call-graph.png');
            URL.revokeObjectURL(url);
          }, 'image/png');
        };
        image.onerror = () => URL.revokeObjectURL(url);
        image.src = url;
      }
    });

    return root;
  }

  /**
   * 修改备注：2026-12-24 18:20，Mavis，
   * 提取单个文件的调用流：左侧为调用本文件的其他文件，右侧为本文件调用的其他文件，
   * 并保留这些文件之间（含左/右两侧内部）的直接调用边，供「调用流」面板画曲线箭头。
   * @param {object} model 原始调用图模型
   * @param {string} currentFile 当前文件相对路径
   * @returns {{ current: object, callers: object[], callees: object[], edges: object[], analyzed: boolean }}
   */
  function buildFileFlow(model, currentFile) {
    const nodes = (model && model.nodes) || [];
    const edges = (model && model.edges) || [];
    const fileByNode = new Map();
    const functionCounts = new Map();
    for (const node of nodes) {
      if (node.external || !node.file) continue;
      fileByNode.set(node.id, node.file);
      functionCounts.set(node.file, (functionCounts.get(node.file) || 0) + 1);
    }
    const fileEdges = new Map();
    for (const edge of edges) {
      const fromFile = fileByNode.get(edge.from);
      const toFile = fileByNode.get(edge.to);
      if (!fromFile || !toFile || fromFile === toFile) continue;
      const key = `${fromFile}\u0000${toFile}`;
      fileEdges.set(key, (fileEdges.get(key) || 0) + 1);
    }
    const callers = [];
    const callees = [];
    for (const [key, count] of fileEdges) {
      const [fromFile, toFile] = key.split('\u0000');
      if (toFile === currentFile) callers.push({ file: fromFile, count });
      if (fromFile === currentFile) callees.push({ file: toFile, count });
    }
    const byCountThenFile = (a, b) => b.count - a.count || a.file.localeCompare(b.file);
    const toEntry = (item) => ({
      file: item.file,
      label: basenameOf(item.file),
      count: item.count,
      methodCount: functionCounts.get(item.file) || 0,
    });
    const callerList = callers.sort(byCountThenFile).map(toEntry);
    const calleeList = callees.sort(byCountThenFile).map(toEntry);
    const visible = new Set([currentFile, ...callerList.map((item) => item.file), ...calleeList.map((item) => item.file)]);
    const flowEdges = [];
    for (const [key, count] of fileEdges) {
      const [fromFile, toFile] = key.split('\u0000');
      if (visible.has(fromFile) && visible.has(toFile)) flowEdges.push({ from: fromFile, to: toFile, count });
    }
    return {
      current: {
        file: currentFile,
        label: basenameOf(currentFile),
        count: functionCounts.get(currentFile) || 0,
        methodCount: functionCounts.get(currentFile) || 0,
      },
      callers: callerList,
      callees: calleeList,
      edges: flowEdges,
      analyzed: functionCounts.has(currentFile),
    };
  }

  return {
    layoutCallGraph,
    buildCallGraphView,
    aggregateByFile,
    buildNeighborhood,
    pickDefaultFocus,
    prepareModel,
    buildFileFlow,
    CALL_GRAPH_COLORS,
  };
});

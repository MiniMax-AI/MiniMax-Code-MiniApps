(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MinimaxErDiagram = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* 修改备注：2026-12-19，Mavis，
     ER 图配色固定为白底黑字：SVG 呈现属性不解析 CSS 变量，主题切换会导致底色和文字失效 */
  const DIAGRAM_COLORS = {
    surface: '#ffffff',
    text: '#1d1d1f',
    border: '#d1d1d6',
    edge: '#6b7280',
    missing: '#c2410c',
  };

  function stripSqlNoise(sql) {
    let out = '';
    let i = 0;
    while (i < sql.length) {
      if (sql.startsWith('--', i)) {
        while (i < sql.length && sql[i] !== '\n') {
          out += ' ';
          i += 1;
        }
        continue;
      }
      if (sql.startsWith('/*', i)) {
        out += '  ';
        i += 2;
        while (i < sql.length && !sql.startsWith('*/', i)) {
          out += sql[i] === '\n' ? '\n' : ' ';
          i += 1;
        }
        if (i < sql.length) {
          out += '  ';
          i += 2;
        }
        continue;
      }
      if (sql[i] === "'") {
        out += ' ';
        i += 1;
        while (i < sql.length) {
          if (sql[i] === "'") {
            if (sql[i + 1] === "'") {
              out += '  ';
              i += 2;
              continue;
            }
            out += ' ';
            i += 1;
            break;
          }
          out += sql[i] === '\n' ? '\n' : ' ';
          i += 1;
        }
        continue;
      }
      out += sql[i];
      i += 1;
    }
    return out;
  }

  function splitTopLevel(text, delimiter) {
    const parts = [];
    let current = '';
    let depth = 0;
    let quote = null;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote) {
        current += ch;
        if ((quote === '`' && ch === '`') || (quote === '"' && ch === '"') || (quote === ']' && ch === ']')) quote = null;
        continue;
      }
      if (ch === '`' || ch === '"') {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === '[') {
        quote = ']';
        current += ch;
        continue;
      }
      if (ch === '(') depth += 1;
      if (ch === ')') depth = Math.max(0, depth - 1);
      if (ch === delimiter && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
      current += ch;
    }
    if (current.trim()) parts.push(current.trim());
    return parts.filter(Boolean);
  }

  function splitStatements(sql) {
    const cleaned = stripSqlNoise(sql);
    const statements = [];
    let current = '';
    let depth = 0;
    let quote = null;
    for (let i = 0; i < cleaned.length; i += 1) {
      const ch = cleaned[i];
      if (quote) {
        current += ch;
        if ((quote === '`' && ch === '`') || (quote === '"' && ch === '"') || (quote === ']' && ch === ']')) quote = null;
        continue;
      }
      if (ch === '`' || ch === '"') {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === '[') {
        quote = ']';
        current += ch;
        continue;
      }
      if (ch === '(') depth += 1;
      if (ch === ')') depth = Math.max(0, depth - 1);
      if (ch === ';' && depth === 0) {
        if (current.trim()) statements.push(current.trim());
        current = '';
        continue;
      }
      current += ch;
    }
    if (current.trim()) statements.push(current.trim());
    return statements;
  }

  function unquote(value) {
    const raw = String(value || '').trim();
    const match = raw.match(/^(?:`([^`]+)`|"([^"]+)"|\[([^\]]+)\]|([A-Za-z_][\w$]*))$/);
    if (!match) return raw;
    return match[1] || match[2] || match[3] || match[4];
  }

  function splitName(raw) {
    const parts = splitTopLevel(raw, '.');
    return parts.map(unquote).filter(Boolean);
  }

  function tableKey(name) {
    return splitName(name).join('.').toLowerCase();
  }

  function displayName(name) {
    const parts = splitName(name);
    return parts[parts.length - 1] || '';
  }

  function columnKey(name) {
    return String(name || '').trim().toLowerCase();
  }

  function statementType(statement) {
    const match = statement.match(/^([A-Za-z]+)/);
    return match ? match[1].toUpperCase() : 'UNKNOWN';
  }

  function stripConstraintPrefix(item) {
    return item.replace(/^CONSTRAINT\s+(?:[`"\[\]\w.]+)\s+/i, '').trim();
  }

  function parseType(rest) {
    const stop = rest.search(/\s+(?:NOT\s+NULL|NULL|DEFAULT|UNIQUE|REFERENCES|CHECK|COMMENT|COLLATE|GENERATED)\b/i);
    let type = stop >= 0 ? rest.slice(0, stop) : rest;
    type = type.replace(/\s+PRIMARY\s+KEY\b/i, ' ');
    return type.replace(/\s+/g, ' ').trim();
  }

  function parseTableForeignKey(item) {
    const match = item.match(
      /^FOREIGN\s+KEY\s*\(([\s\S]*)\)\s+REFERENCES\s+([^\s(]+)\s*\(([^)]*)\)(?:\s+ON\s+(?:DELETE|UPDATE)\s+\w+(?:\s+\w+)*)*$/i,
    );
    if (!match) return null;
    return {
      localColumns: splitTopLevel(match[1], ',').map(unquote),
      targetTable: displayName(match[2]),
      targetColumns: splitTopLevel(match[3], ',').map(unquote),
    };
  }

  function parseCreateTable(statement) {
    const match = statement.match(
      /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\s\S]+?)\s*\(([\s\S]*)\)\s*(?:ENGINE\s*=[^;]*|DEFAULT\s+CHARSET\s*=[^;]*|COLLATE\s*=[^;]*|COMMENT\s*=[^;]*|;)?$/i,
    );
    if (!match) return null;

    const name = displayName(match[1]);
    if (!name) return null;
    const columns = [];
    const relationships = [];
    const deferredForeignKeys = [];
    const declaredPrimaryKeys = [];

    for (const rawItem of splitTopLevel(match[2], ',')) {
      const item = stripConstraintPrefix(rawItem);
      const primaryMatch = item.match(/^PRIMARY\s+KEY\s*\(([\s\S]*)\)$/i);
      if (primaryMatch) {
        splitTopLevel(primaryMatch[1], ',').map(unquote).forEach((columnName) => declaredPrimaryKeys.push(columnName));
        continue;
      }

      const tableForeignKey = parseTableForeignKey(item);
      if (tableForeignKey) {
        deferredForeignKeys.push(tableForeignKey);
        continue;
      }

      const columnMatch = item.match(/^([`"\[\]\w.$]+)\s+([\s\S]+)$/);
      if (!columnMatch) continue;
      const columnName = unquote(columnMatch[1]);
      const rest = columnMatch[2].trim();
      const reference = rest.match(/\bREFERENCES\s+([\s\S]+?)\s*\(([^)]*)\)/i);
      const primaryKey = /\bPRIMARY\s+KEY\b/i.test(rest);
      columns.push({
        name: columnName,
        type: parseType(rest),
        primaryKey,
        foreignKey: !!reference,
      });
      if (primaryKey) declaredPrimaryKeys.push(columnName);
      if (reference) {
        relationships.push({
          from: { table: name, column: columnName },
          to: { table: displayName(reference[1]), column: splitTopLevel(reference[2], ',').map(unquote)[0] || '' },
          targetMissing: false,
        });
      }
    }

    for (const columnName of declaredPrimaryKeys) {
      const column = columns.find((candidate) => columnKey(candidate.name) === columnKey(columnName));
      if (column) column.primaryKey = true;
    }

    for (const foreignKey of deferredForeignKeys) {
      const targetColumn = foreignKey.targetColumns[0] || '';
      foreignKey.localColumns.forEach((localColumn) => {
        const column = columns.find((candidate) => columnKey(candidate.name) === columnKey(localColumn));
        if (column) column.foreignKey = true;
        relationships.push({
          from: { table: name, column: localColumn },
          to: { table: foreignKey.targetTable, column: targetColumn },
          targetMissing: false,
        });
      });
    }

    return { table: { name, columns }, relationships };
  }

  function parseSqlEr(sql) {
    const tables = [];
    const relationships = [];
    const skipped = [];

    for (const statement of splitStatements(sql)) {
      const parsed = parseCreateTable(statement);
      if (parsed) {
        tables.push(parsed.table);
        relationships.push(...parsed.relationships);
      } else {
        skipped.push({ type: statementType(statement), reason: 'unsupported statement' });
      }
    }

    const knownTables = new Set(tables.map((table) => tableKey(table.name)));
    for (const relationship of relationships) {
      relationship.targetMissing = !knownTables.has(tableKey(relationship.to.table));
      if (relationship.targetMissing) {
        skipped.push({ type: 'FOREIGN KEY', reason: `未找到目标表 ${relationship.to.table}` });
      }
    }

    return { tables, relationships, skipped };
  }

  function layoutErDiagram(model) {
    const tables = model.tables.slice();
    const rank = new Map(tables.map((table) => [tableKey(table.name), 0]));
    for (const relationship of model.relationships) {
      const fromKey = tableKey(relationship.from.table);
      const toKey = tableKey(relationship.to.table);
      if (!rank.has(fromKey) || !rank.has(toKey)) continue;
      rank.set(fromKey, Math.max(rank.get(fromKey), rank.get(toKey) + 1));
    }
    tables.sort((a, b) => {
      const delta = rank.get(tableKey(a.name)) - rank.get(tableKey(b.name));
      return delta || a.name.localeCompare(b.name);
    });

    const nodeWidth = 240;
    const rowHeight = 24;
    const headerHeight = 38;
    const paddingBottom = 12;
    const gapX = 72;
    const gapY = 56;
    const columns = Math.max(1, Math.ceil(Math.sqrt(tables.length || 1)));
    const rows = [];

    for (let i = 0; i < tables.length; i += columns) {
      const rowTables = tables.slice(i, i + columns);
      const rowNodes = rowTables.map((table) => ({
        table,
        width: nodeWidth,
        height: headerHeight + Math.max(1, table.columns.length) * rowHeight + paddingBottom,
      }));
      rows.push(rowNodes);
    }

    let offsetY = 40;
    const nodes = [];
    const nodeByKey = new Map();
    for (const row of rows) {
      let offsetX = 40;
      for (const rowNode of row) {
        const node = {
          ...rowNode,
          x: offsetX,
          y: offsetY,
          key: tableKey(rowNode.table.name),
        };
        nodes.push(node);
        nodeByKey.set(node.key, node);
        offsetX += nodeWidth + gapX;
      }
      offsetY += Math.max(...row.map((node) => node.height)) + gapY;
    }

    const edges = model.relationships.map((relationship, index) => {
      const from = nodeByKey.get(tableKey(relationship.from.table));
      const to = nodeByKey.get(tableKey(relationship.to.table));
      if (!from) return null;
      const startX = from.x + from.width;
      const startY = from.y + headerHeight;
      if (!to) {
        return {
          relationship,
          path: `M ${startX} ${startY} L ${startX + 36} ${startY - 18} L ${startX + 60} ${startY + 18}`,
          midX: startX + 40,
          midY: startY,
        };
      }
      const endX = relationship.targetMissing ? to.x - 38 : to.x;
      const endY = to.y + headerHeight;
      const bend = Math.max(40, Math.abs(endX - startX) / 2);
      const path = `M ${startX} ${startY} C ${startX + bend} ${startY}, ${endX - bend} ${endY}, ${endX} ${endY}`;
      return {
        relationship,
        path,
        midX: (startX + endX) / 2,
        midY: (startY + endY) / 2,
        index,
      };
    }).filter(Boolean);

    const width = Math.max(640, ...nodes.map((node) => node.x + node.width + 80));
    const height = Math.max(360, ...nodes.map((node) => node.y + node.height + 80));
    return { nodes, edges, width, height };
  }

  function svgElement(name, attributes) {
    const element = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes || {})) element.setAttribute(key, String(value));
    return element;
  }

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

  function buildErDiagramView(data, model, handlers) {
    const root = document.createElement('div');
    root.className = 'er-diagram-view';

    const toolbar = document.createElement('div');
    toolbar.className = 'file-tools er-diagram-tools';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'ER 图操作');

    const addButton = (label, title, action, primary) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = primary ? 'btn btn-primary' : 'btn';
      button.textContent = label;
      button.title = title;
      button.dataset.action = action;
      toolbar.appendChild(button);
      return button;
    };

    addButton('返回代码', '返回 SQL 源码视图', 'back', true);
    const refreshButton = addButton('刷新', '重新读取磁盘上的当前文件', 'refresh', false);
    addButton('导出SVG', '下载当前 ER 图为 SVG', 'export-svg', false);
    addButton('导出PNG', '下载当前 ER 图为 PNG', 'export-png', false);
    addButton('缩放+', '放大 ER 图', 'zoom-in', false);
    addButton('缩放-', '缩小 ER 图', 'zoom-out', false);
    addButton('适应窗口', '恢复完整视图', 'fit', false);
    root.appendChild(toolbar);

    if (model.skipped.length) {
      const notice = document.createElement('details');
      notice.className = 'er-diagram-notice';
      const summary = document.createElement('summary');
      summary.textContent = `已跳过 ${model.skipped.length} 条语句`;
      notice.appendChild(summary);
      const list = document.createElement('ul');
      for (const item of model.skipped) {
        const li = document.createElement('li');
        li.textContent = `${item.type}：${item.reason}`;
        list.appendChild(li);
      }
      notice.appendChild(list);
      root.appendChild(notice);
    }

    const body = document.createElement('div');
    body.className = 'er-diagram-body';
    root.appendChild(body);

    if (!model.tables.length) {
      const empty = document.createElement('div');
      empty.className = 'er-diagram-empty';
      const emptyTitle = document.createElement('h2');
      emptyTitle.textContent = '未识别到 CREATE TABLE';
      const emptyText = document.createElement('p');
      emptyText.textContent = '当前文件没有可绘制的表结构。请检查 SQL 是否包含 CREATE TABLE 语句，或返回代码查看原文。';
      empty.append(emptyTitle, emptyText);
      body.appendChild(empty);
      toolbar.querySelector('[data-action="back"]').addEventListener('click', handlers.onBack);
      toolbar.querySelector('[data-action="refresh"]').addEventListener('click', async () => {
        try {
          await handlers.onRefresh();
        } catch (error) {
          handlers.onError(error);
        }
      });
    } else {
      const canvas = document.createElement('div');
      canvas.className = 'er-diagram-canvas';
      const details = document.createElement('aside');
      details.className = 'er-diagram-details';
      const detailsTitle = document.createElement('h2');
      detailsTitle.textContent = '字段详情';
      const detailsHint = document.createElement('p');
      detailsHint.className = 'er-diagram-details-hint';
      detailsHint.textContent = '点击表节点查看字段与关系。';
      details.append(detailsTitle, detailsHint);
      body.appendChild(canvas);
      body.appendChild(details);

      const layout = layoutErDiagram(model);
      const svg = svgElement('svg', {
        viewBox: `0 0 ${layout.width} ${layout.height}`,
        width: '100%',
        height: '100%',
        role: 'img',
        'aria-label': 'SQL ER 图',
      });
      const defs = svgElement('defs');
      const marker = svgElement('marker', {
        id: 'er-arrow',
        markerWidth: 8,
        markerHeight: 8,
        refX: 7,
        refY: 4,
        orient: 'auto',
      });
      marker.appendChild(svgElement('path', { d: 'M 0 0 L 8 4 L 0 8 z', fill: DIAGRAM_COLORS.edge }));
      defs.appendChild(marker);
      svg.appendChild(defs);

      const edgeGroup = svgElement('g', { class: 'er-edges' });
      for (const edge of layout.edges) {
        const path = svgElement('path', {
          d: edge.path,
          fill: 'none',
          stroke: edge.relationship.targetMissing ? DIAGRAM_COLORS.missing : DIAGRAM_COLORS.edge,
          'stroke-width': 1.6,
          'marker-end': 'url(#er-arrow)',
        });
        path.dataset.from = `${edge.relationship.from.table}.${edge.relationship.from.column}`;
        path.dataset.to = `${edge.relationship.to.table}.${edge.relationship.to.column}`;
        edgeGroup.appendChild(path);
        if (edge.relationship.targetMissing) {
          const text = svgElement('text', { x: edge.midX, y: edge.midY - 6, fill: DIAGRAM_COLORS.missing, 'font-size': 11 });
          text.textContent = '目标表缺失';
          edgeGroup.appendChild(text);
        }
      }
      svg.appendChild(edgeGroup);

      const nodeGroup = svgElement('g', { class: 'er-nodes' });
      for (const node of layout.nodes) {
        const group = svgElement('g', { transform: `translate(${node.x} ${node.y})`, tabindex: 0 });
        group.dataset.table = node.table.name;
        group.appendChild(svgElement('rect', {
          width: node.width,
          height: node.height,
          rx: 8,
          fill: DIAGRAM_COLORS.surface,
          stroke: DIAGRAM_COLORS.border,
        }));
        const title = svgElement('text', { x: 12, y: 24, fill: DIAGRAM_COLORS.text, 'font-size': 14, 'font-weight': 600 });
        title.textContent = node.table.name;
        group.appendChild(title);
        node.table.columns.forEach((column, index) => {
          const y = 38 + index * 24 + 16;
          const text = svgElement('text', { x: 12, y, fill: DIAGRAM_COLORS.text, 'font-size': 12 });
          text.textContent = `${column.primaryKey ? 'PK ' : ''}${column.foreignKey ? 'FK ' : ''}${column.name} : ${column.type}`;
          group.appendChild(text);
        });
        const select = () => {
          nodeGroup.querySelectorAll('rect').forEach((rect) => rect.setAttribute('stroke-width', 1));
          group.querySelector('rect').setAttribute('stroke-width', 2.5);
          edgeGroup.querySelectorAll('path').forEach((path) => {
            const active = path.dataset.from.startsWith(`${node.table.name}.`) || path.dataset.to.startsWith(`${node.table.name}.`);
            path.setAttribute('stroke-width', active ? 3 : 1.6);
          });
          details.replaceChildren();
          const heading = document.createElement('h2');
          heading.textContent = node.table.name;
          details.appendChild(heading);
          const table = document.createElement('table');
          table.className = 'er-diagram-field-table';
          const tbody = document.createElement('tbody');
          for (const column of node.table.columns) {
            const tr = document.createElement('tr');
            const name = document.createElement('td');
            name.textContent = `${column.primaryKey ? 'PK ' : ''}${column.foreignKey ? 'FK ' : ''}${column.name}`;
            const type = document.createElement('td');
            type.textContent = column.type;
            tr.append(name, type);
            tbody.appendChild(tr);
          }
          table.appendChild(tbody);
          details.appendChild(table);
        };
        group.addEventListener('click', select);
        group.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            select();
          }
        });
        nodeGroup.appendChild(group);
      }
      svg.appendChild(nodeGroup);
      canvas.appendChild(svg);

      const view = { x: 0, y: 0, width: layout.width, height: layout.height };
      const applyView = () => svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.width} ${view.height}`);
      const zoom = (factor) => {
        const centerX = view.x + view.width / 2;
        const centerY = view.y + view.height / 2;
        const nextWidth = Math.max(160, Math.min(layout.width * 2, view.width * factor));
        const nextHeight = nextWidth * (layout.height / layout.width);
        view.x = centerX - nextWidth / 2;
        view.y = centerY - nextHeight / 2;
        view.width = nextWidth;
        view.height = nextHeight;
        applyView();
      };
      canvas.addEventListener('wheel', (event) => {
        event.preventDefault();
        zoom(event.deltaY < 0 ? 0.9 : 1.1);
      }, { passive: false });

      let drag = null;
      canvas.addEventListener('mousedown', (event) => {
        drag = { x: event.clientX, y: event.clientY, viewX: view.x, viewY: view.y };
      });
      window.addEventListener('mousemove', (event) => {
        if (!drag) return;
        const rect = svg.getBoundingClientRect();
        view.x = drag.viewX - ((event.clientX - drag.x) / rect.width) * view.width;
        view.y = drag.viewY - ((event.clientY - drag.y) / rect.height) * view.height;
        applyView();
      });
      window.addEventListener('mouseup', () => {
        drag = null;
      });

      const serializeSvg = () => new XMLSerializer().serializeToString(svg);
      const filename = `${data.name || data.path.split('/').pop() || 'diagram'}`;
      toolbar.addEventListener('click', async (event) => {
        const button = event.target.closest('button[data-action]');
        if (!button) return;
        const action = button.dataset.action;
        if (action === 'back') {
          handlers.onBack();
          return;
        }
        if (action === 'refresh') {
          refreshButton.disabled = true;
          try {
            await handlers.onRefresh();
          } catch (error) {
            handlers.onError(error);
          } finally {
            refreshButton.disabled = false;
          }
          return;
        }
        if (action === 'zoom-in') return zoom(0.85);
        if (action === 'zoom-out') return zoom(1.18);
        if (action === 'fit') {
          view.x = 0;
          view.y = 0;
          view.width = layout.width;
          view.height = layout.height;
          applyView();
          return;
        }
        if (action === 'export-svg') {
          downloadBlob(new Blob([serializeSvg()], { type: 'image/svg+xml;charset=utf-8' }), `${filename}.er.svg`);
          return;
        }
        if (action === 'export-png') {
          const source = serializeSvg();
          const url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml;charset=utf-8' }));
          const image = new Image();
          image.onload = () => {
            const scale = 2;
            const canvasEl = document.createElement('canvas');
            canvasEl.width = layout.width * scale;
            canvasEl.height = layout.height * scale;
            const context = canvasEl.getContext('2d');
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvasEl.width, canvasEl.height);
            context.drawImage(image, 0, 0, canvasEl.width, canvasEl.height);
            canvasEl.toBlob((blob) => {
              if (blob) downloadBlob(blob, `${filename}.er.png`);
              URL.revokeObjectURL(url);
            }, 'image/png');
          };
          image.onerror = () => {
            URL.revokeObjectURL(url);
            handlers.onError(new Error('svg_to_png_failed'));
          };
          image.src = url;
        }
      });
    }

    return root;
  }

  return { parseSqlEr, layoutErDiagram, buildErDiagramView, splitStatements, stripSqlNoise, DIAGRAM_COLORS };
});

/* 项目文件树 Mini App 前端：只读浏览当前项目的目录树与文件内容。 */
(() => {
  'use strict';

  /* 界面缩放：范围与步长，⌘+/⌘-（Windows/Linux 为 Ctrl+/Ctrl-）按步长调整整体界面 */
  const MIN_UI_SCALE = 0.6;
  const MAX_UI_SCALE = 2;
  const DEFAULT_UI_SCALE = 1;
  const UI_SCALE_STEP = 0.1;

  const LANGUAGE_LABELS = {
    javascript: 'JavaScript',
    typescript: 'TypeScript',
    json: 'JSON',
    java: 'Java',
    kotlin: 'Kotlin',
    groovy: 'Groovy',
    c: 'C',
    cpp: 'C++',
    csharp: 'C#',
    go: 'Go',
    rust: 'Rust',
    php: 'PHP',
    ruby: 'Ruby',
    swift: 'Swift',
    python: 'Python',
    shell: 'Shell',
    /* 修改备注：2026-12-17 20:35，Mavis，新增 Windows 批处理脚本语言标签，便于正确显示 .bat/.cmd 文件 */
    batch: 'Batch',
    yaml: 'YAML',
    properties: '配置',
    xml: 'XML',
    html: 'HTML',
    css: 'CSS',
    sql: 'SQL',
    markdown: 'Markdown',
    docker: 'Dockerfile',
    make: 'Makefile',
    text: '纯文本',
  };

  /* 修改备注：2026-12-19，Mavis，一键加注释：各语言注释语法提示，并据此确定可加注释的程序文件类型 */
  const COMMENT_SYNTAX_HINTS = {
    javascript: '// 或 /* */',
    typescript: '// 或 /* */',
    java: '// 或 /* */',
    kotlin: '// 或 /* */',
    groovy: '// 或 /* */',
    c: '// 或 /* */',
    cpp: '// 或 /* */',
    csharp: '// 或 /* */',
    go: '// 或 /* */',
    rust: '// 或 /* */',
    php: '// 或 /* */',
    swift: '// 或 /* */',
    python: '#',
    shell: '#',
    yaml: '#',
    properties: '# 或 !',
    docker: '#',
    make: '#',
    html: '<!-- -->',
    xml: '<!-- -->',
    css: '/* */',
    sql: '-- 或 /* */',
    batch: 'rem 或 ::',
  };
  const COMMENTABLE_LANGUAGES = new Set(Object.keys(COMMENT_SYNTAX_HINTS));

  const BRACE_KEYWORDS = new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
    'delete', 'do', 'else', 'enum', 'export', 'extends', 'finally', 'for', 'from', 'function', 'get',
    'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'namespace', 'new', 'of',
    'private', 'protected', 'public', 'readonly', 'return', 'satisfies', 'set', 'static', 'super',
    'switch', 'this', 'throw', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'with',
    'yield', 'abstract', 'assert', 'boolean', 'byte', 'char', 'double', 'final', 'float', 'int', 'long',
    'native', 'package', 'record', 'sealed', 'short', 'synchronized', 'throws', 'transient', 'volatile',
    'permits', 'fun', 'val', 'when', 'object', 'override', 'internal', 'open', 'data', 'bool', 'chan',
    'defer', 'fallthrough', 'func', 'go', 'map', 'range', 'select', 'struct', 'fn', 'impl', 'mut', 'pub',
    'trait', 'use', 'crate', 'mod', 'match', 'loop', 'unsafe', 'using', 'ref', 'out', 'string', 'decimal',
    'virtual', 'partial', 'true', 'false', 'null', 'nil', 'True', 'False', 'None',
  ]);

  const HASH_KEYWORDS = new Set([
    'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'import', 'from', 'as', 'with',
    'try', 'except', 'finally', 'raise', 'pass', 'break', 'continue', 'lambda', 'and', 'or', 'not', 'in',
    'is', 'None', 'True', 'False', 'async', 'await', 'yield', 'global', 'nonlocal', 'assert', 'del',
    'self', 'then', 'fi', 'do', 'done', 'case', 'esac', 'function', 'export', 'local', 'readonly',
    'echo', 'exit', 'set', 'unset', 'source', 'until', 'select', 'time',
  ]);

  const SQL_KEYWORDS = new Set([
    'select', 'from', 'where', 'insert', 'update', 'delete', 'create', 'table', 'index', 'view', 'drop',
    'alter', 'add', 'column', 'primary', 'key', 'foreign', 'references', 'default', 'not', 'null', 'and',
    'or', 'in', 'is', 'like', 'between', 'join', 'left', 'right', 'inner', 'outer', 'on', 'group', 'by',
    'order', 'having', 'limit', 'offset', 'as', 'distinct', 'union', 'all', 'values', 'into', 'set',
    'exists', 'constraint', 'unique', 'check', 'case', 'when', 'then', 'else', 'end', 'count', 'sum',
    'avg', 'min', 'max', 'desc', 'asc',
  ]);

  /* 修改备注：2026-12-17 20:35，Mavis，新增 Windows 批处理关键字集合，用于 .bat/.cmd 高亮 */
  const BATCH_KEYWORDS = new Set([
    'rem', 'echo', 'set', 'setlocal', 'endlocal', 'if', 'else', 'for', 'in', 'do', 'goto', 'call',
    'exit', 'start', 'pause', 'shift', 'not', 'exist', 'defined', 'errorlevel', 'off', 'on', 'title',
    'cd', 'pushd', 'popd', 'copy', 'xcopy', 'del', 'erase', 'mkdir', 'rmdir', 'ren', 'type', 'find',
    'findstr', 'dir', 'attrib', 'chcp', 'timeout',
  ]);

  const JSON_KEYWORDS = new Set(['true', 'false', 'null']);
  const YAML_KEYWORDS = new Set(['true', 'false', 'null', 'yes', 'no']);

  const ICONS = {
    chevron:
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>',
    folder:
      '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.9 4.2c0-.7.5-1.2 1.2-1.2h3L7.4 4.5H13c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H3.1c-.7 0-1.2-.5-1.2-1.2V4.2Z"/></svg>',
    file:
      '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 1.9h5l3.2 3.2V14a.8.8 0 0 1-.8.8H4.1a.8.8 0 0 1-.8-.8V2.7a.8.8 0 0 1 .8-.8Z"/><path d="M9 1.9v3.2h3.2"/></svg>',
    link:
      '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 9.5a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.8.8"/><path d="M9.5 6.5a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.8-.8"/></svg>',
    emptyFile:
      '<svg viewBox="0 0 16 16" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 1.9h5l3.2 3.2V14a.8.8 0 0 1-.8.8H4.1a.8.8 0 0 1-.8-.8V2.7a.8.8 0 0 1 .8-.8Z"/><path d="M9 1.9v3.2h3.2"/><path d="M5.5 8.5h5M5.5 11h3.5"/></svg>',
    warn:
      '<svg viewBox="0 0 16 16" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8 14.6 13H1.4L8 1.8Z"/><path d="M8 6v3.4"/><path d="M8 11.6h.01"/></svg>',
  };

  const MAX_VISIBLE_ROWS = 6000;
  const MAX_LINES_HINT = 4000;

  const els = {
    /* 修改备注：2026-12-18 15:30，Mavis，新增头部标题元素引用，用于显示当前项目目录名称 */
    appTitle: document.getElementById('app-title'),
    /* 修改备注：2026-12-19，Mavis，新增项目名称右侧 ▶️ 一键运行按钮与状态提示元素引用 */
    btnRunProject: document.getElementById('btn-run-project'),
    runProjectStatus: document.getElementById('run-project-status'),
    rootPath: document.getElementById('root-path'),
    btnPreviewHtml: document.getElementById('btn-preview-html'),
    btnRefresh: document.getElementById('btn-refresh'),
    /* 修改备注：2026-12-19，Mavis，新增顶栏「代码调用层次图」按钮与弹窗元素引用 */
    btnCallGraph: document.getElementById('btn-call-graph'),
    callGraphModal: document.getElementById('call-graph-modal'),
    callGraphClose: document.getElementById('call-graph-close'),
    callGraphBackdrop: document.getElementById('call-graph-backdrop'),
    callGraphBody: document.getElementById('call-graph-body'),
    callGraphError: document.getElementById('call-graph-error'),
    btnSettings: document.getElementById('btn-settings'),
    btnOpenFolder: document.getElementById('btn-open-folder'),
    chkHidden: document.getElementById('chk-hidden'),
    tabFiles: document.getElementById('tab-files'),
    tabGit: document.getElementById('tab-git'),
    gitBadge: document.getElementById('git-badge'),
    sidebarSearch: document.getElementById('sidebar-search'),
    searchInput: document.getElementById('search-input'),
    tree: document.getElementById('tree'),
    treeScroll: document.getElementById('tree-scroll'),
    treeCount: document.getElementById('tree-count'),
    viewer: document.getElementById('viewer'),
    aiPanel: document.getElementById('ai-panel'),
    aiContext: document.getElementById('ai-context'),
    aiNew: document.getElementById('ai-new'),
    aiOpenChat: document.getElementById('ai-open-chat'),
    aiClose: document.getElementById('ai-close'),
    aiLog: document.getElementById('ai-log'),
    aiInteractions: document.getElementById('ai-interactions'),
    aiForm: document.getElementById('ai-form'),
    aiInput: document.getElementById('ai-input'),
    aiNote: document.getElementById('ai-note'),
    aiCancel: document.getElementById('ai-cancel'),
    aiSend: document.getElementById('ai-send'),
    settingsModal: document.getElementById('settings-modal'),
    settingsBackdrop: document.getElementById('settings-backdrop'),
    settingsClose: document.getElementById('settings-close'),
    prefWrites: document.getElementById('pref-writes'),
    prefScripts: document.getElementById('pref-scripts'),
    prefRoot: document.getElementById('pref-root'),
    prefExport: document.getElementById('pref-export'),
    settingsError: document.getElementById('settings-error'),
    folderModal: document.getElementById('folder-modal'),
    folderBackdrop: document.getElementById('folder-backdrop'),
    folderClose: document.getElementById('folder-close'),
    folderGate: document.getElementById('folder-gate'),
    folderBrowser: document.getElementById('folder-browser'),
    folderGateOpenSettings: document.getElementById('folder-gate-open-settings'),
    folderGateCancel: document.getElementById('folder-gate-cancel'),
    folderUp: document.getElementById('folder-up'),
    folderCurrent: document.getElementById('folder-current'),
    folderPathForm: document.getElementById('folder-path-form'),
    folderPathInput: document.getElementById('folder-path-input'),
    folderList: document.getElementById('folder-list'),
    folderError: document.getElementById('folder-error'),
    folderSelect: document.getElementById('folder-select'),
    folderCancel: document.getElementById('folder-cancel'),
  };

  /* 修改备注：2026-12-24，Mavis，
     调用流面板状态工厂：open 是否打开、path 当前文件、loading/error/model 调用图加载状态、
     selected 选中的方框文件、preview 图下方的文件内容预览（path/status/data/error/seq） */
  const CALL_FLOW_EMPTY = () => ({
    open: false,
    path: null,
    loading: false,
    error: null,
    model: null,
    selected: null,
    preview: { path: null, status: 'idle', data: null, error: null, seq: 0 },
  });

  const state = {
    root: null,
    rootNote: null,
    preferences: { allowFileWrites: false, allowScriptExecution: false, allowCustomRoot: false, allowExportSave: false },
    /* 修改备注：2026-12-19，Mavis，项目一键运行状态：服务端识别结果、加载/启动中标记与状态提示定时器 */
    /* 修改备注：2026-12-20，Mavis，新增 reason 保存未就绪原因（no_root / unrecognized / lookup_failed），用于禁用态悬浮提示 */
    runProject: { info: null, runnable: false, loading: false, busy: false, reason: null, seq: 0, statusTimer: null },
    folder: { seq: 0, path: null, parent: null, dirs: [], truncated: false },
    expanded: new Set(),
    selectedFile: null,
    showHidden: false,
    uiScale: DEFAULT_UI_SCALE,
    sidebarTab: 'files',
    tree: new Map(),
    dirLoading: new Set(),
    dirErrors: new Map(),
    dirTruncated: new Set(),
    file: null,
    viewMode: 'file',
    htmlPreviewPath: null,
    /* 修改备注：2026-12-24，Mavis，新增 Markdown 渲染预览状态：当前处于预览视图的 .md 文件路径（不持久化） */
    mdPreviewPath: null,
    erDiagram: null,
    /* 修改备注：2026-12-24 18:30，Mavis，新增文件「调用流」面板状态（是否打开、目标文件、加载中、错误、调用图模型） */
    /* 修改备注：2026-12-24，Mavis，补充选中方框与下方文件内容预览状态，由 CALL_FLOW_EMPTY 统一构造 */
    callFlow: CALL_FLOW_EMPTY(),
    /* 修改备注：2026-12-19，Mavis，新增调用图状态（打开状态、模型、加载中与错误） */
    callGraph: { open: false, model: null, loading: false, error: null, mode: 'file', focusId: null, drillFile: null },
    diff: { status: 'idle', path: null, staged: false, untracked: false, data: null, error: null, seq: 0 },
    compare: null,
    editor: null,
    editorUi: null,
    outlineOpen: true,
    search: { query: '', status: 'idle', files: [], matches: [], truncated: false, error: null, seq: 0 },
    selection: null,
    git: {
      status: 'idle',
      available: null,
      reason: null,
      branch: '',
      files: [],
      truncated: false,
      error: null,
      seq: 0,
      selected: null,
    },
    ai: {
      open: false,
      running: false,
      requestId: null,
      sessionId: null,
      approvals: new Map(),
      questionSeq: 0,
      questionResolve: null,
    },
  };

  let saveTimer = null;
  let searchTimer = null;
  let selectionTimer = null;
  let aiSaveTimer = null;
  let aiSaveChain = Promise.resolve();

  // ---------- 基础工具 ----------

  /**
   * HTML 转义。
   * @param {string} text 原始文本
   * @returns {string} 转义后的文本
   */
  function esc(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /**
   * 创建图标元素（仅使用内置静态 SVG 字符串）。
   * @param {string} kind 图标名
   * @param {string} className 附加类名
   * @returns {HTMLSpanElement} 图标外层元素
   */
  function iconEl(kind, className) {
    const span = document.createElement('span');
    span.className = className;
    span.innerHTML = ICONS[kind] || '';
    return span;
  }

  /**
   * 格式化字节数。
   * @param {number} bytes 字节数
   * @returns {string} 可读大小
   */
  function formatSize(bytes) {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) {
      const kb = bytes / 1024;
      return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  /**
   * 语言标识转展示名称。
   * @param {string} language 语言标识
   * @returns {string} 展示名称
   */
  function languageLabel(language) {
    return LANGUAGE_LABELS[language] || '纯文本';
  }

  /** 图片 MIME → 展示格式名。 */
  const IMAGE_FORMAT_LABELS = {
    'image/png': 'PNG',
    'image/jpeg': 'JPEG',
    'image/gif': 'GIF',
    'image/webp': 'WebP',
    'image/bmp': 'BMP',
    'image/x-icon': 'ICO',
    'image/avif': 'AVIF',
    'image/tiff': 'TIFF',
  };

  /**
   * 图片格式展示名称。
   * @param {string} mime 图片 MIME 类型
   * @returns {string} 展示名称
   */
  function imageFormatLabel(mime) {
    return IMAGE_FORMAT_LABELS[mime] || '图片';
  }

  /**
   * 路径层级深度。
   * @param {string} dirPath 相对路径
   * @returns {number} 层级数
   */
  function depthOf(dirPath) {
    return dirPath === '' ? 0 : dirPath.split('/').length;
  }

  // ---------- 轻量语法高亮 ----------

  /**
   * 根据语言返回高亮配置；返回 null 表示纯文本。
   * @param {string} language 语言标识
   * @returns {object | null} 高亮配置
   */
  function highlightConfig(language) {
    switch (language) {
      case 'javascript':
      case 'typescript':
      case 'java':
      case 'kotlin':
      case 'groovy':
      case 'c':
      case 'cpp':
      case 'csharp':
      case 'go':
      case 'rust':
      case 'php':
      case 'ruby':
      case 'swift':
        return { line: ['//'], block: [['/*', '*/']], strings: ['"', "'", '`'], kw: BRACE_KEYWORDS, ci: false };
      case 'python':
        return { line: ['#'], block: [], strings: ['"', "'"], kw: HASH_KEYWORDS, ci: false };
      case 'shell':
      case 'docker':
      case 'make':
        return { line: ['#'], block: [], strings: ['"', "'"], kw: HASH_KEYWORDS, ci: false };
      /* 修改备注：2026-12-17 20:35，Mavis，新增批处理脚本高亮配置（:: 注释、关键字大小写不敏感） */
      case 'batch':
        return { line: ['::'], block: [], strings: ['"'], kw: BATCH_KEYWORDS, ci: true };
      case 'yaml':
        return { line: ['#'], block: [], strings: ['"', "'"], kw: YAML_KEYWORDS, ci: true };
      case 'properties':
        return { line: ['#', '!'], block: [], strings: ['"', "'"], kw: new Set(), ci: false };
      case 'sql':
        return { line: ['--'], block: [['/*', '*/']], strings: ["'", '"'], kw: SQL_KEYWORDS, ci: true };
      case 'json':
        return { line: [], block: [], strings: ['"'], kw: JSON_KEYWORDS, ci: false };
      case 'css':
        return { line: [], block: [['/*', '*/']], strings: ['"', "'"], kw: new Set(), ci: false };
      case 'xml':
      case 'html':
        return { markup: true };
      default:
        return null;
    }
  }

  /**
   * 把文本包成带语法类名的 span。
   * @param {string} cls 类名后缀
   * @param {string} text 原始文本
   * @returns {string} HTML 片段（已转义）
   */
  function tok(cls, text) {
    return `<span class="tok-${cls}">${esc(text)}</span>`;
  }

  /**
   * XML/HTML 标记语言高亮。
   * @param {string} code 源码
   * @returns {string} HTML 片段（已转义）
   */
  function highlightMarkup(code) {
    const out = [];
    let i = 0;
    const n = code.length;
    while (i < n) {
      if (code.startsWith('<!--', i)) {
        const end = code.indexOf('-->', i + 4);
        const j = end === -1 ? n : end + 3;
        out.push(tok('com', code.slice(i, j)));
        i = j;
        continue;
      }
      const ch = code[i];
      if (ch === '<') {
        const slice = code.slice(i, i + 200);
        const match = /^<\/?[A-Za-z][\w:.-]*/.exec(slice);
        if (match) {
          out.push(tok('kw', match[0]));
          i += match[0].length;
          while (i < n && code[i] !== '>') {
            const c = code[i];
            if (c === '"' || c === "'") {
              const end = code.indexOf(c, i + 1);
              const j = end === -1 ? n : end + 1;
              out.push(tok('str', code.slice(i, j)));
              i = j;
              continue;
            }
            const attr = /^[A-Za-z_:][\w:.-]*/.exec(code.slice(i, i + 200));
            if (attr) {
              out.push(tok('attr', attr[0]));
              i += attr[0].length;
              continue;
            }
            out.push(esc(c));
            i += 1;
          }
          if (i < n && code[i] === '>') {
            out.push(esc('>'));
            i += 1;
          }
          continue;
        }
      }
      out.push(esc(ch));
      i += 1;
    }
    return out.join('');
  }

  /**
   * 通用类 C / 脚本语言高亮。
   * @param {string} code 源码
   * @param {object} cfg 高亮配置
   * @returns {string} HTML 片段（已转义）
   */
  function highlightGeneric(code, cfg) {
    const out = [];
    let plain = '';
    const flush = () => {
      if (plain) {
        out.push(esc(plain));
        plain = '';
      }
    };
    const emit = (cls, text) => {
      flush();
      out.push(tok(cls, text));
    };
    const kwTest = (word) => (cfg.ci ? cfg.kw.has(word.toLowerCase()) : cfg.kw.has(word));
    const n = code.length;
    let i = 0;
    while (i < n) {
      const ch = code[i];
      let handled = false;

      if (cfg.block) {
        for (const pair of cfg.block) {
          if (code.startsWith(pair[0], i)) {
            const end = code.indexOf(pair[1], i + pair[0].length);
            const j = end === -1 ? n : end + pair[1].length;
            emit('com', code.slice(i, j));
            i = j;
            handled = true;
            break;
          }
        }
      }
      if (handled) continue;

      if (cfg.line) {
        for (const marker of cfg.line) {
          if (code.startsWith(marker, i)) {
            const end = code.indexOf('\n', i);
            const j = end === -1 ? n : end;
            emit('com', code.slice(i, j));
            i = j;
            handled = true;
            break;
          }
        }
      }
      if (handled) continue;

      if (cfg.strings && cfg.strings.includes(ch)) {
        let j = i + 1;
        while (j < n && code[j] !== ch) {
          if (code[j] === '\\') j += 2;
          else j += 1;
        }
        j = Math.min(j + 1, n);
        emit('str', code.slice(i, j));
        i = j;
        continue;
      }

      if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_$]/.test(code[j])) j += 1;
        const word = code.slice(i, j);
        if (kwTest(word)) emit('kw', word);
        else plain += word;
        i = j;
        continue;
      }

      if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(code[i + 1] || ''))) {
        let j = i + 1;
        while (j < n && /[0-9A-Za-z_.]/.test(code[j])) {
          if ((code[j] === 'e' || code[j] === 'E') && (code[j + 1] === '+' || code[j + 1] === '-')) {
            j += 1;
          }
          j += 1;
        }
        emit('num', code.slice(i, j));
        i = Math.min(j, n);
        continue;
      }

      plain += ch;
      i += 1;
    }
    flush();
    return out.join('');
  }

  /**
   * 按语言把源码转成高亮 HTML（所有文本均已转义）。
   * @param {string} code 源码
   * @param {string} language 语言标识
   * @returns {string} 高亮 HTML
   */
  function highlightCode(code, language) {
    const cfg = highlightConfig(language);
    if (!cfg) return esc(code);
    if (cfg.markup) return highlightMarkup(code);
    return highlightGeneric(code, cfg);
  }

  // ---------- HTTP 与错误描述 ----------

  /**
   * 调用本地 Node 接口并解析 JSON。
   * @param {string} url 请求地址
   * @param {object} [options] fetch 选项
   * @returns {Promise<object>} 响应 JSON
   */
  async function api(url, options) {
    const headers = {};
    if (options && options.body) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await fetch(url, { ...(options || {}), headers: { ...headers, ...((options && options.headers) || {}) } });
    } catch {
      const error = new Error('network_error');
      error.code = 'network';
      throw error;
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const error = new Error((data && data.error) || `http_${response.status}`);
      error.code = data && data.error ? data.error : `http_${response.status}`;
      error.status = response.status;
      error.data = data || null;
      throw error;
    }
    return data || {};
  }

  /**
   * 把接口错误翻译成用户可读文本。
   * @param {object} error 错误对象
   * @returns {string} 提示文本
   */
  function describeError(error) {
    const code = error && error.code;
    switch (code) {
      case 'network':
        return '无法连接到本地服务，请重试。';
      case 'invalid_path':
        return '路径无效。';
      case 'outside_root':
        return '路径超出项目目录范围。';
      case 'not_found':
        return '文件或目录不存在，可能已被移动或删除。';
      case 'forbidden':
        return '没有读取该内容的权限。';
      case 'not_directory':
        return '该路径不是目录。';
      case 'not_file':
        return '该条目不是普通文件，无法预览。';
      case 'unreadable':
        return '无法读取该内容。';
      case 'no_root':
        return '尚未选择项目目录。';
      case 'too_large':
        return '内容过大，无法处理。';
      case 'empty_query':
        return '请输入搜索关键词。';
      case 'query_too_long':
        return '搜索关键词过长，请缩短后重试。';
      case 'conflict':
        return '文件内容已被其他操作修改，请重新加载后再保存。';
      case 'not_editable':
        return '该文件不支持直接编辑。';
      case 'write_failed':
        return '写入文件失败，请稍后重试。';
      case 'writes_disabled':
        return '已禁用文件写入：请在顶部「权限设置」中开启「允许写入项目文件」。';
      case 'script_execution_disabled':
        return '已禁用脚本执行：请在顶部「权限设置」中开启「允许运行本地脚本」。';
      case 'custom_root_disabled':
        return '已禁用打开任意目录：请在顶部「权限设置」中开启「允许打开任意目录」，或从带项目的会话打开本应用。';
      /* 修改备注：2026-12-24，Mavis，新增导出保存开关与下载目录不可用的错误文案 */
      case 'export_save_disabled':
        return '已禁用导出文档保存：请在顶部「权限设置」中开启「允许保存导出文档」。';
      case 'downloads_unavailable':
        return '下载目录（~/Downloads）不可用，无法保存导出的文档。';
      case 'forbidden_origin':
        return '请求来源校验未通过。';
      case 'invalid_preferences':
        return '权限设置参数无效。';
      default:
        return '请求失败，请稍后重试。';
    }
  }

  /**
   * 把保存文件的错误翻译成用户可读文本。
   * @param {object} error 错误对象
   * @returns {string} 提示文本
   */
  function describeSaveError(error) {
    const code = error && error.code;
    const reason = error && error.data && error.data.reason;
    switch (code) {
      case 'conflict':
        return '文件在打开后已被其他操作修改，保存已取消以避免覆盖。请复制你的修改，再重新加载最新内容。';
      case 'not_editable':
        if (reason === 'encoding') {
          return '该文件不是 UTF-8 编码，为避免损坏文件，暂不支持保存。';
        }
        if (reason === 'too_large') return '文件超过 256 KB，无法保存。';
        if (reason === 'too_many_lines') return '文件超过 4000 行，无法保存。';
        if (reason === 'binary') return '二进制文件不支持编辑。';
        return '该文件不支持直接编辑。';
      case 'too_large':
        return '内容超过大小上限（256 KB 或 4000 行），无法保存。';
      case 'forbidden':
        return '没有写入该文件的权限（文件可能是只读的）。';
      case 'not_found':
        return '文件不存在，可能已被移动或删除。';
      case 'outside_root':
        return '路径超出项目目录范围。';
      case 'invalid_body':
        return '内容包含无效字符，无法保存。';
      case 'write_failed':
        return '写入文件失败，请检查磁盘空间或权限后重试。';
      case 'writes_disabled':
        return '已禁用文件写入：请在顶部「权限设置」中开启「允许写入项目文件」。';
      case 'forbidden_origin':
        return '请求来源校验未通过，无法保存。';
      case 'network':
        return '无法连接到本地服务，请重试。';
      default:
        return '保存失败，请稍后重试。';
    }
  }

  /**
   * 把打开根目录的错误翻译成用户可读文本。
   * @param {object} error 错误对象
   * @returns {string} 提示文本
   */
  function describeRootError(error) {
    const code = error && error.code;
    switch (code) {
      case 'not_absolute':
        return '请输入绝对路径（以 / 开头，或带盘符的完整路径）。';
      case 'invalid_path':
        return '请输入有效的目录绝对路径。';
      case 'not_found':
        return '目录不存在。';
      case 'not_directory':
        return '该路径不是目录。';
      case 'forbidden':
        return '没有权限访问该目录。';
      case 'unreadable':
        return '无法读取该目录的内容。';
      case 'custom_root_disabled':
        return '已禁用打开任意目录：请在顶部「权限设置」中开启「允许打开任意目录」，或从带项目的会话打开本应用。';
      case 'forbidden_origin':
        return '请求来源校验未通过。';
      default:
        return '无法打开该目录，请检查路径后重试。';
    }
  }

  // ---------- 全局搜索 ----------

  /**
   * 清空搜索状态（不清空输入框）。
   * @param {string} query 新的查询串
   */
  function resetSearchState(query) {
    state.search = {
      query: query || '',
      status: query ? 'loading' : 'idle',
      files: [],
      matches: [],
      truncated: false,
      error: null,
      seq: state.search.seq + 1,
    };
  }

  /**
   * 把命中的关键词包装成 <mark>，其余文本按文本节点插入。
   * @param {HTMLElement} container 容器
   * @param {string} text 原始文本
   * @param {string} query 查询串
   */
  function appendHighlightedText(container, text, query) {
    const source = String(text || '');
    const needle = String(query || '');
    if (!needle) {
      container.appendChild(document.createTextNode(source));
      return;
    }
    const lowerText = source.toLowerCase();
    const lowerNeedle = needle.toLowerCase();
    let cursor = 0;
    while (cursor < source.length) {
      const index = lowerText.indexOf(lowerNeedle, cursor);
      if (index === -1) break;
      if (index > cursor) container.appendChild(document.createTextNode(source.slice(cursor, index)));
      const mark = document.createElement('mark');
      mark.textContent = source.slice(index, index + needle.length);
      container.appendChild(mark);
      cursor = index + needle.length;
      if (lowerNeedle.length === 0) break;
    }
    if (cursor < source.length) container.appendChild(document.createTextNode(source.slice(cursor)));
  }

  /**
   * 创建一条搜索提示/状态行。
   * @param {string} className 类名
   * @param {string} text 文本
   * @returns {HTMLDivElement} 元素
   */
  function buildSearchNote(className, text) {
    const div = document.createElement('div');
    div.className = className;
    div.textContent = text;
    return div;
  }

  /**
   * 渲染搜索结果到左侧栏。
   */
  function renderSearchResults() {
    const search = state.search;
    els.tree.removeAttribute('role');
    els.tree.setAttribute('aria-label', '搜索结果');
    els.tree.setAttribute('role', 'region');

    if (search.status === 'loading') {
      els.treeCount.textContent = '搜索中…';
      const loading = buildSearchNote('tree-loading', '正在搜索…');
      const spinner = document.createElement('span');
      spinner.className = 'spinner';
      spinner.setAttribute('aria-hidden', 'true');
      loading.prepend(spinner);
      els.tree.replaceChildren(loading);
      return;
    }

    if (search.status === 'error') {
      els.treeCount.textContent = '';
      const wrap = document.createElement('div');
      const error = document.createElement('div');
      error.className = 'tree-error';
      error.setAttribute('role', 'alert');
      const message = document.createElement('span');
      message.textContent = `搜索失败：${search.error || '请稍后重试'}`;
      error.appendChild(message);
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn';
      retry.textContent = '重试';
      retry.addEventListener('click', () => {
        void startSearch(search.query);
      });
      error.appendChild(retry);
      wrap.appendChild(error);
      els.tree.replaceChildren(wrap);
      return;
    }

    const files = Array.isArray(search.files) ? search.files : [];
    const matches = Array.isArray(search.matches) ? search.matches : [];
    els.treeCount.textContent = `${files.length} 个文件 · ${matches.length} 处匹配`;

    const fragment = document.createDocumentFragment();
    if (files.length === 0 && matches.length === 0) {
      fragment.appendChild(buildSearchNote('tree-note', `没有找到与「${search.query}」匹配的文件或内容。`));
    }

    if (files.length > 0) {
      fragment.appendChild(buildSearchNote('search-section', `文件（${files.length}）`));
      for (const file of files) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'search-row';
        btn.title = file.path;
        const pathRow = document.createElement('span');
        pathRow.className = 'search-path';
        pathRow.appendChild(iconEl('file', 'tree-icon'));
        const pathText = document.createElement('span');
        pathText.className = 'search-path-text';
        pathText.textContent = file.path;
        pathRow.appendChild(pathText);
        btn.appendChild(pathRow);
        btn.addEventListener('click', () => {
          void openSearchHit(file.path, null);
        });
        fragment.appendChild(btn);
      }
    }

    if (matches.length > 0) {
      fragment.appendChild(buildSearchNote('search-section', `内容匹配（${matches.length}）`));
      for (const match of matches) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'search-row';
        btn.title = `${match.path}:${match.line}`;
        const pathRow = document.createElement('span');
        pathRow.className = 'search-path';
        const lineEl = document.createElement('span');
        lineEl.className = 'search-line';
        lineEl.textContent = `L${match.line}`;
        pathRow.appendChild(lineEl);
        const pathText = document.createElement('span');
        pathText.className = 'search-path-text';
        pathText.textContent = match.path;
        pathRow.appendChild(pathText);
        btn.appendChild(pathRow);
        const snippet = document.createElement('span');
        snippet.className = 'search-snippet';
        appendHighlightedText(snippet, match.text || '', search.query);
        btn.appendChild(snippet);
        btn.addEventListener('click', () => {
          void openSearchHit(match.path, match.line);
        });
        fragment.appendChild(btn);
      }
    }

    if (search.truncated) {
      fragment.appendChild(buildSearchNote('tree-note', '匹配较多，仅显示部分结果。请输入更具体的关键词。'));
    }
    els.tree.replaceChildren(fragment);
  }

  /**
   * 发起一次搜索请求。
   * @param {string} query 查询串
   */
  async function startSearch(query) {
    const trimmed = String(query || '').trim();
    if (!state.root || !trimmed) {
      resetSearchState('');
      renderTree();
      return;
    }
    resetSearchState(trimmed);
    const seq = state.search.seq;
    renderTree();
    try {
      const hidden = state.showHidden ? '1' : '0';
      const data = await api(`/api/search?q=${encodeURIComponent(trimmed)}&hidden=${hidden}`);
      if (seq !== state.search.seq) return;
      state.search.status = 'done';
      state.search.files = Array.isArray(data.files) ? data.files : [];
      state.search.matches = Array.isArray(data.matches) ? data.matches : [];
      state.search.truncated = !!data.truncated;
    } catch (error) {
      if (seq !== state.search.seq) return;
      state.search.status = 'error';
      state.search.error = describeError(error);
    }
    renderTree();
  }

  /**
   * 输入变化时延迟触发搜索。
   */
  function onSearchInputChange() {
    if (!state.root) return;
    const query = els.searchInput.value.trim();
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    if (!query) {
      resetSearchState('');
      renderTree();
      return;
    }
    resetSearchState(query);
    renderTree();
    const seq = state.search.seq;
    searchTimer = setTimeout(() => {
      searchTimer = null;
      if (seq !== state.search.seq) return;
      void startSearch(query);
    }, 280);
  }

  /**
   * 清空搜索框与搜索结果，回到目录树。
   */
  function clearSearch() {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    els.searchInput.value = '';
    resetSearchState('');
    renderTree();
  }

  /**
   * 点击搜索命中项：打开文件并在需要时定位到行。
   * @param {string} relPath 相对路径
   * @param {number | null} line 行号
   */
  async function openSearchHit(relPath, line) {
    if (state.editor && state.editor.active && state.editor.dirty) {
      warnEditorBlocking();
      return;
    }
    state.selectedFile = relPath;
    persistState(false);
    await loadFile(relPath, line);
  }

  // ---------- 视图状态持久化 ----------

  /**
   * 保存当前视图状态到 Node（展开项、选中文件、隐藏文件开关）。
   * @param {boolean} immediate 是否立即发送
   */
  function persistState(immediate) {
    if (!state.root) return;
    const payload = JSON.stringify({
      expanded: [...state.expanded],
      selectedFile: state.selectedFile,
      showHidden: state.showHidden,
      uiScale: state.uiScale,
    });
    const send = () => {
      fetch('/api/state', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
        keepalive: true,
      }).catch(() => undefined);
    };
    if (immediate) {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      send();
      return;
    }
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      send();
    }, 150);
  }

  /**
   * 规范化界面缩放比例：限制范围并保留两位小数。
   * @param {unknown} value 输入值
   * @returns {number} 规范化后的缩放比例
   */
  function normalizeUiScale(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_UI_SCALE;
    return Math.min(MAX_UI_SCALE, Math.max(MIN_UI_SCALE, Math.round(value * 100) / 100));
  }

  /**
   * 应用整体界面缩放比例，并按需持久化。
   * @param {unknown} value 缩放比例
   * @param {boolean} persist 是否立即保存
   */
  function applyUiScale(value, persist) {
    state.uiScale = normalizeUiScale(value);
    document.documentElement.style.zoom = String(state.uiScale);
    if (persist) persistState(true);
  }

  // ---------- 主题 ----------

  /**
   * 跟随宿主主题与界面语言；宿主不可用时退回 prefers-color-scheme。
   */
  function applyHostTheme() {
    const host = window.miniapp && window.miniapp.host;
    const hostUi = host && host.ui;
    if (hostUi && typeof hostUi.subscribe === 'function') {
      try {
        hostUi.subscribe(
          (snapshot) => {
            if (!snapshot) return;
            if (snapshot.theme === 'light' || snapshot.theme === 'dark') {
              document.documentElement.dataset.theme = snapshot.theme;
            }
            if (typeof snapshot.language === 'string' && snapshot.language) {
              document.documentElement.lang = snapshot.language;
            }
          },
          { onError: () => undefined },
        );
      } catch {
        // 退回系统配色
      }
    }
  }

  // ---------- 本地操作权限开关 ----------

  /**
   * 从本地服务读取权限开关；读取失败时保持默认的只读模式（全部关闭）。
   */
  async function loadPreferences() {
    try {
      const prefs = await api('/api/preferences');
      state.preferences = {
        allowFileWrites: prefs && prefs.allowFileWrites === true,
        allowScriptExecution: prefs && prefs.allowScriptExecution === true,
        allowCustomRoot: prefs && prefs.allowCustomRoot === true,
        allowExportSave: prefs && prefs.allowExportSave === true,
      };
    } catch {
      state.preferences = { allowFileWrites: false, allowScriptExecution: false, allowCustomRoot: false, allowExportSave: false };
    }
    syncPreferencesUi();
  }

  /**
   * 把当前权限开关同步到设置对话框中的复选框。
   */
  function syncPreferencesUi() {
    if (els.prefWrites) els.prefWrites.checked = state.preferences.allowFileWrites;
    if (els.prefScripts) els.prefScripts.checked = state.preferences.allowScriptExecution;
    if (els.prefRoot) els.prefRoot.checked = state.preferences.allowCustomRoot;
    if (els.prefExport) els.prefExport.checked = state.preferences.allowExportSave;
  }

  /**
   * 打开权限设置对话框。
   */
  function openSettingsModal() {
    if (!els.settingsModal) return;
    syncPreferencesUi();
    if (els.settingsError) {
      els.settingsError.hidden = true;
      els.settingsError.textContent = '';
    }
    els.settingsModal.hidden = false;
    if (els.settingsClose) els.settingsClose.focus();
  }

  /**
   * 关闭权限设置对话框。
   */
  function closeSettingsModal() {
    if (!els.settingsModal) return;
    els.settingsModal.hidden = true;
  }

  /**
   * 更新单个权限开关并持久化到本地服务；失败时回滚复选框并提示。
   * @param {'allowFileWrites' | 'allowScriptExecution' | 'allowCustomRoot' | 'allowExportSave'} key 开关字段
   * @param {boolean} value 新值
   * @param {HTMLInputElement | null} input 触发变更的复选框
   */
  async function updatePreference(key, value, input) {
    const previous = state.preferences[key];
    state.preferences = { ...state.preferences, [key]: value };
    if (els.settingsError) {
      els.settingsError.hidden = true;
      els.settingsError.textContent = '';
    }
    try {
      const prefs = await api('/api/preferences', {
        method: 'POST',
        body: JSON.stringify({ [key]: value }),
      });
      state.preferences = {
        allowFileWrites: prefs && prefs.allowFileWrites === true,
        allowScriptExecution: prefs && prefs.allowScriptExecution === true,
        allowCustomRoot: prefs && prefs.allowCustomRoot === true,
        allowExportSave: prefs && prefs.allowExportSave === true,
      };
    } catch (error) {
      state.preferences = { ...state.preferences, [key]: previous };
      if (input) input.checked = previous;
      if (els.settingsError) {
        els.settingsError.hidden = false;
        els.settingsError.textContent = describeError(error);
      }
      return;
    }
    syncPreferencesUi();
    renderViewer();
    /* 修改备注：2026-12-19，Mavis，权限开关变化后同步刷新 ▶️ 一键运行按钮的可用状态 */
    renderProjectRunButton();
  }

  // ---------- 目录选择器 ----------

  /**
   * 设置目录选择器的错误提示。
   * @param {string | null} message 错误文本；null 时隐藏
   */
  function setFolderError(message) {
    if (!els.folderError) return;
    if (!message) {
      els.folderError.hidden = true;
      els.folderError.textContent = '';
      return;
    }
    els.folderError.hidden = false;
    els.folderError.textContent = message;
  }

  /**
   * 关闭目录选择器并取消尚未完成的目录读取。
   */
  function closeFolderModal() {
    if (!els.folderModal) return;
    state.folder.seq += 1;
    els.folderModal.hidden = true;
    setFolderError(null);
  }

  /**
   * 渲染目录选择器中的子目录列表。
   */
  function renderFolderList() {
    if (!els.folderList) return;
    els.folderList.replaceChildren();
    if (state.folder.dirs.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'folder-list-empty';
      empty.textContent = '此目录下没有可进入的子目录，可直接选择当前目录。';
      els.folderList.appendChild(empty);
      return;
    }
    for (const dir of state.folder.dirs) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'folder-item';
      item.setAttribute('role', 'option');
      item.title = dir.path;
      const icon = document.createElement('span');
      icon.className = 'folder-item-icon';
      icon.textContent = '📁';
      icon.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.textContent = dir.name;
      item.append(icon, name);
      item.addEventListener('click', () => {
        void loadFolderDirectory(dir.path);
      });
      els.folderList.appendChild(item);
    }
    if (state.folder.truncated) {
      const note = document.createElement('p');
      note.className = 'folder-list-empty';
      note.textContent = '子目录较多，仅显示前 500 个；可输入绝对路径直接前往。';
      els.folderList.appendChild(note);
    }
  }

  /**
   * 读取并显示指定目录（空串表示从当前项目目录或用户主目录开始）。
   * @param {string} targetPath 目录绝对路径
   */
  async function loadFolderDirectory(targetPath) {
    const seq = state.folder.seq + 1;
    state.folder.seq = seq;
    setFolderError(null);
    if (!els.folderList) return;
    els.folderList.replaceChildren();
    const loading = document.createElement('p');
    loading.className = 'folder-list-empty';
    loading.textContent = '正在读取目录…';
    els.folderList.appendChild(loading);
    if (els.folderUp) els.folderUp.disabled = true;
    if (els.folderSelect) els.folderSelect.disabled = true;
    try {
      const query = targetPath ? `?path=${encodeURIComponent(targetPath)}` : '';
      const data = await api(`/api/dirs${query}`);
      if (state.folder.seq !== seq) return;
      state.folder.path = typeof data.path === 'string' ? data.path : null;
      state.folder.parent = typeof data.parent === 'string' ? data.parent : null;
      state.folder.dirs = Array.isArray(data.dirs)
        ? data.dirs.filter((item) => item && typeof item.path === 'string' && typeof item.name === 'string')
        : [];
      state.folder.truncated = !!data.truncated;
      if (els.folderCurrent) {
        els.folderCurrent.textContent = state.folder.path || '';
        els.folderCurrent.title = state.folder.path || '';
      }
      if (els.folderPathInput && state.folder.path) els.folderPathInput.value = state.folder.path;
      if (els.folderUp) els.folderUp.disabled = !state.folder.parent;
      if (els.folderSelect) els.folderSelect.disabled = !state.folder.path;
      renderFolderList();
    } catch (error) {
      if (state.folder.seq !== seq) return;
      state.folder.path = null;
      state.folder.parent = null;
      state.folder.dirs = [];
      if (els.folderList) {
        els.folderList.replaceChildren();
        const empty = document.createElement('p');
        empty.className = 'folder-list-empty';
        empty.textContent = '无法读取该目录';
        els.folderList.appendChild(empty);
      }
      if (els.folderUp) els.folderUp.disabled = true;
      if (els.folderSelect) els.folderSelect.disabled = true;
      setFolderError(describeRootError(error));
    }
  }

  /**
   * 打开目录选择器：未开启「允许打开任意目录」时显示门禁提示。
   */
  async function openFolderPicker() {
    if (!els.folderModal) return;
    if (state.editor && state.editor.active && state.editor.dirty) {
      warnEditorBlocking();
      return;
    }
    setFolderError(null);
    if (!state.preferences.allowCustomRoot) {
      if (els.folderGate) els.folderGate.hidden = false;
      if (els.folderBrowser) els.folderBrowser.hidden = true;
      els.folderModal.hidden = false;
      if (els.folderClose) els.folderClose.focus();
      return;
    }
    if (els.folderGate) els.folderGate.hidden = true;
    if (els.folderBrowser) els.folderBrowser.hidden = false;
    els.folderModal.hidden = false;
    if (els.folderClose) els.folderClose.focus();
    await loadFolderDirectory(state.root || '');
  }

  /**
   * 把目录选择器当前浏览的目录设为项目根目录并关闭弹窗。
   */
  async function selectFolderCurrent() {
    const target = state.folder.path;
    if (!target) return;
    if (els.folderSelect) els.folderSelect.disabled = true;
    setFolderError(null);
    try {
      const next = await api('/api/root', {
        method: 'POST',
        body: JSON.stringify({ path: target }),
      });
      state.rootNote = null;
      closeFolderModal();
      await applyRootState(next);
    } catch (error) {
      if (els.folderSelect) els.folderSelect.disabled = false;
      setFolderError(describeRootError(error));
    }
  }

  // ---------- 当前会话项目目录 ----------

  /* 修改备注：2026-12-18 15:30，Mavis，
     新增项目名称提取与头部标题渲染：当前项目目录名称替代固定应用名，随根目录切换同步更新 */
  /**
   * 提取项目目录名称（路径最后一段）。
   * @param {string | null} root 项目根目录
   * @returns {string} 项目名称；无目录或无法识别时回退为应用名
   */
  function projectDisplayName(root) {
    if (!root || typeof root !== 'string') return 'MiniMax-ide-tree';
    const trimmed = root.replace(/[\\/]+$/, '');
    if (!trimmed) return 'MiniMax-ide-tree';
    const parts = trimmed.split(/[\\/]/);
    const name = parts[parts.length - 1];
    if (!name || name === '.' || name === '..') return 'MiniMax-ide-tree';
    return name;
  }

  /**
   * 把页面头部标题更新为当前项目目录名称。
   * @param {string | null} root 当前项目根目录
   */
  function renderProjectTitle(root) {
    if (!els.appTitle) return;
    const name = projectDisplayName(root);
    els.appTitle.textContent = name;
    els.appTitle.title = root ? `${name}\n${root}` : '';
    document.title = root ? `${name} - MiniMax-ide-tree` : 'MiniMax-ide-tree';
  }

  /**
   * 比较两个路径去掉末尾分隔符后是否相同（用于判断会话项目是否变化）。
   * @param {string | null} a 路径一
   * @param {string | null} b 路径二
   * @returns {boolean} 是否视为同一路径
   */
  function sameRootPath(a, b) {
    if (!a || !b) return false;
    const norm = (value) => String(value).replace(/[\\/]+$/, '');
    return norm(a) === norm(b);
  }

  /* 修改备注：2026-12-19，Mavis，
     新增项目一键运行（▶️）：识别当前项目启动方式、在标题栏显示按钮与状态，点击后在系统终端窗口启动 */
  /**
   * 把一键运行项目的错误翻译成用户可读文本。
   * @param {object} error 错误对象
   * @returns {string} 提示文本
   */
  function describeProjectRunError(error) {
    const code = error && error.code;
    switch (code) {
      case 'script_execution_disabled':
        return '已禁用脚本执行：请在顶部「权限设置」中开启「允许运行本地脚本」。';
      case 'no_root':
        return '尚未选择项目目录。';
      case 'not_runnable':
        return '未识别到可运行的项目类型。';
      case 'no_terminal':
        return '未找到可用的终端程序，请在图形桌面环境中重试。';
      case 'unsupported_platform':
        return '当前系统不支持以这种方式运行项目。';
      case 'spawn_failed':
        return '无法启动终端窗口。';
      case 'unsupported_path':
        return '项目路径或启动命令包含不支持的字符，无法启动。';
      case 'network':
        return '无法连接到本地服务，请重试。';
      case 'forbidden_origin':
        return '请求来源校验未通过，无法运行。';
      default:
        return '启动项目失败，请稍后重试。';
    }
  }

  /**
   * 清除标题栏中的项目运行状态提示与定时器。
   */
  function clearRunProjectStatus() {
    const run = state.runProject;
    if (run.statusTimer) {
      clearTimeout(run.statusTimer);
      run.statusTimer = null;
    }
    const el = els.runProjectStatus;
    if (!el) return;
    el.hidden = true;
    el.textContent = '';
    el.title = '';
    el.className = 'run-project-status';
  }

  /**
   * 在标题栏显示项目运行状态提示。
   * @param {string} message 提示文本
   * @param {'success' | 'error' | null} tone 提示类型
   */
  function setRunProjectStatus(message, tone) {
    const el = els.runProjectStatus;
    const run = state.runProject;
    if (run.statusTimer) {
      clearTimeout(run.statusTimer);
      run.statusTimer = null;
    }
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      el.title = '';
      el.className = 'run-project-status';
      return;
    }
    el.hidden = false;
    el.textContent = message;
    el.title = message;
    el.className = `run-project-status${tone === 'success' ? ' is-success' : tone === 'error' ? ' is-error' : ''}`;
    if (tone === 'success') {
      run.statusTimer = setTimeout(() => {
        run.statusTimer = null;
        if (!els.runProjectStatus) return;
        els.runProjectStatus.hidden = true;
        els.runProjectStatus.textContent = '';
        els.runProjectStatus.title = '';
        els.runProjectStatus.className = 'run-project-status';
      }, 5000);
    }
  }

  /**
   * 构造 ▶️ 一键运行按钮的悬浮提示：禁用时说明不可点击的原因与启用条件，可用时显示将执行的命令。
   * @returns {string} 提示文本
   */
  /* 修改备注：2026-12-20，Mavis，补充禁用态 tooltip 文案：逐项说明不可点击原因与需要满足的条件 */
  function buildRunProjectTooltip() {
    const run = state.runProject;
    if (!state.root) return '';
    if (run.busy) {
      return run.info
        ? `正在启动项目：${run.info.command}…启动完成后可再次点击运行。`
        : '正在启动项目…请稍候。';
    }
    if (run.loading) {
      return '正在识别项目类型…识别完成后将显示启动命令，并在开启「允许运行本地脚本」后可点击运行。';
    }
    const info = run.info;
    if (run.runnable && info && info.runnable) {
      if (info.supported === false) {
        return `当前不可点击：已识别为${info.label || '可运行项目'}（${info.command}），但当前系统暂不支持以这种方式启动。`;
      }
      if (!state.preferences.allowScriptExecution) {
        return `当前不可点击：已识别为${info.label || '可运行项目'}（${info.command}），但「允许运行本地脚本」未开启。请点击右上角「权限设置」开启该开关，开启后即可点击 ▶️ 在系统终端中运行。`;
      }
      return `${info.label || '项目'}：${info.command}（点击在系统终端窗口启动）`;
    }
    if (run.reason === 'lookup_failed') {
      return '当前不可点击：无法获取项目的可运行状态（本地服务未响应）。请点击右上角「刷新」或确认插件服务正常后重试，恢复后即可点击运行。';
    }
    if (run.reason === 'no_root') {
      return '当前不可点击：没有可用的项目目录。请先打开或选择项目目录（📁），或点击右上角「刷新」重新读取当前会话项目目录。';
    }
    return '当前不可点击：未在当前项目根目录识别到可运行的启动入口。请在根目录提供 package.json（含 dev/start/serve/develop/preview 脚本）、manage.py/main.py/app.py/run.py、pom.xml 或 build.gradle、go.mod、Cargo.toml、*.csproj，或 start.sh/run.sh（Windows 为 start.bat/run.bat）；识别到后并开启「允许运行本地脚本」，即可点击 ▶️ 运行。';
  }

  /**
   * 根据识别结果与权限开关刷新 ▶️ 一键运行按钮的可见性、禁用态与悬停提示。
   */
  function renderProjectRunButton() {
    const btn = els.btnRunProject;
    if (!btn) return;
    const run = state.runProject;
    if (!state.root) {
      btn.hidden = true;
      btn.disabled = true;
      delete btn.dataset.tooltip;
      return;
    }
    btn.hidden = false;
    const info = run.info;
    const canRun = !run.busy
      && !run.loading
      && run.runnable
      && !!info
      && !!info.runnable
      && info.supported !== false
      && state.preferences.allowScriptExecution;
    btn.disabled = !canRun;
    const tooltip = buildRunProjectTooltip();
    if (tooltip) {
      btn.dataset.tooltip = tooltip;
    } else {
      delete btn.dataset.tooltip;
    }
  }

  /**
   * 从服务端读取当前项目的启动方式识别结果并刷新 ▶️ 按钮；切换项目时以序号丢弃过期响应。
   */
  async function loadProjectRunInfo() {
    const run = state.runProject;
    const seq = run.seq + 1;
    run.seq = seq;
    run.loading = false;
    run.runnable = false;
    run.info = null;
    run.reason = null;
    if (!state.root) {
      renderProjectRunButton();
      return;
    }
    run.loading = true;
    renderProjectRunButton();
    try {
      const info = await api('/api/run-project');
      if (seq !== run.seq) return;
      if (info && info.runnable) {
        run.info = info;
        run.runnable = true;
        run.reason = null;
      } else {
        run.info = null;
        run.runnable = false;
        run.reason = info && typeof info.reason === 'string' ? info.reason : 'unrecognized';
      }
    } catch {
      if (seq !== run.seq) return;
      run.info = null;
      run.runnable = false;
      run.reason = 'lookup_failed';
    } finally {
      if (seq === run.seq) {
        run.loading = false;
        renderProjectRunButton();
      }
    }
  }

  /**
   * 点击 ▶️ 按钮：调用本地接口按识别出的方式在系统终端窗口启动项目，并显示成功/失败提示。
   */
  async function handleRunProjectClick() {
    const btn = els.btnRunProject;
    const run = state.runProject;
    if (!btn || btn.disabled || run.busy) return;
    const info = run.info;
    if (!state.root || !info || !info.runnable) return;
    if (!state.preferences.allowScriptExecution) {
      setRunProjectStatus('已禁用脚本执行：请在顶部「权限设置」中开启「允许运行本地脚本」。', 'error');
      return;
    }
    run.busy = true;
    renderProjectRunButton();
    setRunProjectStatus(`正在启动：${info.command}`, null);
    try {
      const result = await api('/api/run-project', { method: 'POST' });
      if (!result || !result.started) {
        const error = new Error('run_failed');
        error.code = (result && result.error) || 'run_failed';
        throw error;
      }
      setRunProjectStatus(`已启动：${result.command || info.command}`, 'success');
    } catch (error) {
      setRunProjectStatus(describeProjectRunError(error), 'error');
    } finally {
      run.busy = false;
      renderProjectRunButton();
    }
  }

  /* 修改备注：2026-12-19 14:38，Mavis，
     补充非聊天标签页打开时的项目目录回退：session.get() 在轻应用页/独立窗口返回空时，改用最近更新的带项目会话 */
  /**
   * 尝试从宿主读取当前会话的项目目录；页面不在聊天标签页中时，回退到最近更新的带项目会话。
   * @returns {Promise<{ workspaceDir?: string, sessionId?: string | null, note?: string }>} 结果
   */
  async function tryCurrentSession() {
    const sessionApi = window.miniapp && window.miniapp.session;
    if (!sessionApi || typeof sessionApi.get !== 'function') {
      return { note: '当前环境无法读取会话信息，需在顶部「权限设置」中开启「允许打开任意目录」后手动输入路径。' };
    }
    try {
      const session = await sessionApi.get();
      if (session && typeof session.workspaceDir === 'string' && session.workspaceDir && !session.isDefaultWorkspace) {
        return {
          workspaceDir: session.workspaceDir,
          sessionId: typeof session.sessionId === 'string' && session.sessionId ? session.sessionId : null,
        };
      }
      if (session && Object.keys(session).length > 0) {
        // 页面在聊天标签页中，但该会话本身没有项目目录
        return { note: '当前会话没有关联项目目录。请先打开一个带项目的会话，或在顶部「权限设置」中开启「允许打开任意目录」后输入目录路径。' };
      }
      // 页面不在聊天标签页中（如从轻应用页或独立窗口打开）：跟随最近更新的带项目会话
      if (typeof sessionApi.list === 'function') {
        const data = await sessionApi.list();
        const sessions = data && Array.isArray(data.sessions) ? data.sessions : [];
        const latest = sessions.find(
          (item) =>
            item &&
            !item.isDefaultWorkspace &&
            typeof item.workspaceDir === 'string' &&
            item.workspaceDir.length > 0,
        );
        if (latest) {
          return {
            workspaceDir: latest.workspaceDir,
            sessionId: typeof latest.sessionId === 'string' && latest.sessionId ? latest.sessionId : null,
          };
        }
      }
      return { note: '当前会话没有关联项目目录。请先打开一个带项目的会话，或在顶部「权限设置」中开启「允许打开任意目录」后输入目录路径。' };
    } catch (error) {
      const code = error && error.code;
      if (code === 'PERMISSION_DENIED') {
        return { note: '未授权读取会话信息。可在插件详情中开启「读取会话」权限，或在顶部「权限设置」中开启「允许打开任意目录」后手动输入目录路径。' };
      }
      if (code === 'APPROVAL_REQUIRED') {
        return { note: '未能确认会话读取权限。请重试，或在顶部「权限设置」中开启「允许打开任意目录」后手动输入目录路径。' };
      }
      if (code === 'NOT_PERMITTED') {
        return { note: '当前未声明会话读取权限。可在顶部「权限设置」中开启「允许打开任意目录」后手动输入目录路径。' };
      }
      return { note: '读取当前会话项目目录失败。可在顶部「权限设置」中开启「允许打开任意目录」后手动输入目录路径。' };
    }
  }

  /**
   * 重试从当前会话解析项目目录。
   */
  async function retrySessionRoot() {
    const session = await tryCurrentSession();
    if (session.workspaceDir) {
      try {
        const next = await api('/api/root', {
          method: 'POST',
          body: JSON.stringify({ path: session.workspaceDir, sessionId: session.sessionId || null }),
        });
        state.rootNote = null;
        await applyRootState(next);
        return;
      } catch (error) {
        state.rootNote = `无法打开当前会话的项目目录：${describeRootError(error)}`;
      }
    } else if (session.note) {
      state.rootNote = session.note;
    }
    renderViewer();
  }

  // ---------- 根目录状态切换 ----------

  /**
   * 应用新的根目录状态并开始加载目录树。
   * @param {object} rootState 服务端返回的状态对象
   */
  async function applyRootState(rootState) {
    state.root = rootState.root || null;
    state.expanded = new Set(Array.isArray(rootState.expanded) ? rootState.expanded : []);
    state.selectedFile = typeof rootState.selectedFile === 'string' ? rootState.selectedFile : null;
    state.showHidden = !!rootState.showHidden;
    applyUiScale(rootState.uiScale, false);
    state.tree.clear();
    state.dirErrors.clear();
    state.dirLoading.clear();
    state.dirTruncated.clear();
    state.file = null;
    state.selection = null;
    /* 修改备注：2026-12-24 18:18，Mavis，切换项目根目录时保留调用流选中状态，调用图模型清空以便在新项目重新扫描 */
    /* 修改备注：2026-12-24，Mavis，切换根目录时清空调用流选中的方框与内容预览，仅保留面板开合状态 */
    state.callFlow = { ...CALL_FLOW_EMPTY(), open: state.callFlow.open };
    state.sidebarTab = 'files';
    state.viewMode = 'file';
    state.htmlPreviewPath = null;
    /* 修改备注：2026-12-24，Mavis，切换项目根目录时退出 Markdown 渲染预览 */
    state.mdPreviewPath = null;
    state.diff = { status: 'idle', path: null, staged: false, untracked: false, data: null, error: null, seq: 0 };
    state.compare = null;
    state.editor = null;
    state.editorUi = null;
    state.git = {
      status: 'idle',
      available: null,
      reason: null,
      branch: '',
      files: [],
      truncated: false,
      error: null,
      seq: state.git.seq + 1,
      selected: null,
    };
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    els.searchInput.value = '';
    els.searchInput.disabled = !state.root;
    resetSearchState('');

    els.chkHidden.checked = state.showHidden;
    els.rootPath.textContent = state.root || '未选择项目目录';
    els.rootPath.title = state.root || '';
    /* 修改备注：2026-12-18 15:30，Mavis，根目录变化时同步把头部标题更新为当前项目目录名称 */
    renderProjectTitle(state.root);
    /* 修改备注：2026-12-19，Mavis，切换项目或刷新后清除旧提示并重新识别项目启动方式，更新 ▶️ 按钮 */
    clearRunProjectStatus();
    void loadProjectRunInfo();
    els.btnRefresh.disabled = !state.root;

    renderSidebarTabs();
    renderTree();
    renderViewer();
    updateAiContextLabel();
    if (state.root) {
      await refreshTree();
      void loadGitStatus();
      await loadAiState();
    }
  }

  // ---------- 目录树 ----------

  /**
   * 加载某个目录的直接子项（'' 表示项目根）。
   * @param {string} dirPath 相对目录路径
   */
  async function loadDir(dirPath) {
    state.dirErrors.delete(dirPath);
    state.dirLoading.add(dirPath);
    if (dirPath !== '') renderTree();
    try {
      const data = await api(`/api/tree?dir=${encodeURIComponent(dirPath)}`);
      state.tree.set(dirPath, Array.isArray(data.entries) ? data.entries : []);
      if (data.truncated) state.dirTruncated.add(dirPath);
      else state.dirTruncated.delete(dirPath);
    } catch (error) {
      state.dirErrors.set(dirPath, describeError(error));
    } finally {
      state.dirLoading.delete(dirPath);
      renderTree();
    }
  }

  /**
   * 重新加载根目录与已展开目录，并恢复选中文件。
   * @param {{ keepView?: boolean }} [options] keepView 为 true 时保留当前 diff/compare 视图或编辑中的内容
   */
  async function refreshTree(options) {
    const keepView = !!(options && options.keepView);
    state.tree.clear();
    state.dirErrors.clear();
    state.dirLoading.clear();
    state.dirTruncated.clear();
    renderTree();
    await loadDir('');
    const expanded = [...state.expanded].sort((a, b) => depthOf(a) - depthOf(b));
    for (const dirPath of expanded) {
      if (state.tree.has(dirPath) || state.dirErrors.has(dirPath)) continue;
      const parent = dirPath.includes('/') ? dirPath.slice(0, dirPath.lastIndexOf('/')) : '';
      if (!state.tree.has(parent)) continue;
      await loadDir(dirPath);
    }
    if (!keepView) {
      if (state.selectedFile) await loadFile(state.selectedFile);
      else {
        state.file = null;
        renderViewer();
      }
    } else {
      if (state.viewMode === 'diff' && state.diff && state.diff.path) {
        void reloadGitDiff();
      } else if (state.viewMode === 'compare' && state.compare) {
        renderViewer();
      } else if (state.viewMode === 'file' && state.selectedFile) {
        if (!(state.editor && state.editor.active && state.editor.dirty)) {
          /* 修改备注：2026-12-24，Mavis，刷新当前文件时保留 Markdown 渲染预览状态并重新渲染 */
          await loadFile(state.selectedFile, null, { keepMdPreview: true });
        }
      } else if (!state.file) {
        renderViewer();
      }
      void loadGitStatus();
    }
    if (state.search.query) await startSearch(state.search.query);
  }

  /**
   * 收集当前可见的树行（按展开状态展开）。
   * @param {string} dirPath 当前目录
   * @param {number} depth 深度
   * @param {object[]} out 输出数组
   */
  function collectRows(dirPath, depth, out) {
    const entries = state.tree.get(dirPath) || [];
    for (const ent of entries) {
      if (out.length >= MAX_VISIBLE_ROWS) return;
      if (!state.showHidden && ent.name.startsWith('.')) continue;
      out.push({ kind: 'entry', ent, depth });
      if (ent.type === 'dir' && state.expanded.has(ent.path)) {
        if (state.dirErrors.has(ent.path)) {
          out.push({ kind: 'error', message: state.dirErrors.get(ent.path), retry: ent.path, depth: depth + 1 });
        } else if (state.tree.has(ent.path)) {
          if (state.dirTruncated.has(ent.path)) {
            out.push({ kind: 'note', text: '目录条目过多，仅显示前若干项。', depth: depth + 1 });
          }
          collectRows(ent.path, depth + 1, out);
        } else {
          out.push({ kind: 'loading', text: '正在读取…', depth: depth + 1 });
        }
      }
    }
  }

  /**
   * 构建一个目录/文件行元素。
   * @param {object} ent 条目
   * @param {number} depth 深度
   * @returns {HTMLButtonElement} 行按钮
   */
  function buildEntryRow(ent, depth) {
    const isDir = ent.type === 'dir';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tree-row';
    btn.dataset.path = ent.path;
    btn.setAttribute('role', 'treeitem');
    btn.setAttribute('aria-level', String(depth + 1));
    btn.style.setProperty('--depth', String(depth));
    if (isDir) {
      const isOpen = state.expanded.has(ent.path);
      btn.setAttribute('aria-expanded', String(isOpen));
      if (isOpen) btn.classList.add('is-expanded');
    }
    if (state.selectedFile === ent.path) btn.setAttribute('aria-current', 'true');

    const chevron = document.createElement('span');
    chevron.className = 'tree-chevron';
    if (isDir) chevron.innerHTML = ICONS.chevron;
    btn.appendChild(chevron);

    let iconKind = 'file';
    if (ent.type === 'dir') iconKind = 'folder';
    else if (ent.type === 'link') iconKind = 'link';
    btn.appendChild(iconEl(iconKind, 'tree-icon'));

    const name = document.createElement('span');
    name.className = 'tree-name';
    name.textContent = ent.name;
    btn.appendChild(name);

    if (ent.type === 'link') btn.title = '符号链接（暂不支持展开/预览）';
    btn.addEventListener('click', () => {
      void onEntryActivate(ent);
    });
    return btn;
  }

  /**
   * 构建一条占位行（加载中 / 错误 / 提示）。
   * @param {object} row 行描述
   * @returns {HTMLDivElement} 行元素
   */
  function buildAuxRow(row) {
    const div = document.createElement('div');
    div.style.setProperty('--depth', String(row.depth || 0));
    if (row.kind === 'loading') {
      div.className = 'tree-loading';
      div.setAttribute('role', 'status');
      const spinner = document.createElement('span');
      spinner.className = 'spinner';
      spinner.setAttribute('aria-hidden', 'true');
      div.appendChild(spinner);
      const text = document.createElement('span');
      text.textContent = row.text || '正在读取…';
      div.appendChild(text);
      return div;
    }
    if (row.kind === 'error') {
      div.className = 'tree-error';
      div.setAttribute('role', 'alert');
      const text = document.createElement('span');
      text.textContent = `加载失败：${row.message}`;
      div.appendChild(text);
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn';
      retry.textContent = '重试';
      retry.addEventListener('click', () => {
        if (typeof row.onRetry === 'function') row.onRetry();
        else void loadDir(row.retry);
      });
      div.appendChild(retry);
      return div;
    }
    div.className = 'tree-note';
    div.textContent = row.text || '';
    return div;
  }

  // ---------- 侧栏标签与 Git 改动 ----------

  const GIT_REASON_TEXT = {
    not_a_repo: '当前目录不在 Git 仓库中，或尚未初始化仓库。',
    git_unavailable: '未检测到 git 命令，无法显示 Git 改动。',
    too_large: 'Git 输出内容过大，无法显示。',
    timeout: 'Git 命令执行超时。',
    git_failed: '读取 Git 状态失败。',
  };

  const GIT_STATUS_LABELS = {
    modified: '修改',
    added: '新增',
    deleted: '删除',
    renamed: '重命名',
    untracked: '未跟踪',
    conflict: '冲突',
  };

  const GIT_STATUS_BADGES = {
    modified: 'M',
    added: 'A',
    deleted: 'D',
    renamed: 'R',
    untracked: 'U',
    conflict: 'C',
  };

  /**
   * 刷新侧栏标签、搜索框显隐与 Git 改动数量徽标。
   */
  function renderSidebarTabs() {
    const gitActive = !!state.root && state.sidebarTab === 'git';
    const filesActive = !gitActive;
    if (els.tabFiles) {
      els.tabFiles.classList.toggle('is-active', filesActive);
      els.tabFiles.setAttribute('aria-selected', String(filesActive));
      els.tabFiles.disabled = !state.root;
    }
    if (els.tabGit) {
      els.tabGit.classList.toggle('is-active', gitActive);
      els.tabGit.setAttribute('aria-selected', String(gitActive));
      els.tabGit.disabled = !state.root;
    }
    if (els.sidebarSearch) els.sidebarSearch.hidden = gitActive;
    if (els.gitBadge) {
      const git = state.git;
      if (state.root && git.available === true && git.files.length > 0) {
        els.gitBadge.hidden = false;
        els.gitBadge.textContent = git.truncated ? `${git.files.length}+` : String(git.files.length);
      } else {
        els.gitBadge.hidden = true;
        els.gitBadge.textContent = '';
      }
    }
  }

  /**
   * 切换侧栏标签（文件 / Git 改动）。
   * @param {'files' | 'git'} tab 标签
   */
  function switchSidebarTab(tab) {
    if (tab === 'git' && !state.root) return;
    if (state.sidebarTab === tab) return;
    state.sidebarTab = tab;
    renderTree();
    if (tab === 'git' && state.git.status !== 'loading') {
      void loadGitStatus();
    }
  }

  /**
   * 读取当前项目的 Git 改动状态（只读）。
   */
  async function loadGitStatus() {
    if (!state.root) return;
    const seq = state.git.seq + 1;
    state.git.seq = seq;
    if (state.git.status !== 'ready') state.git.status = 'loading';
    renderSidebarTabs();
    if (state.sidebarTab === 'git') renderTree();
    try {
      const data = await api('/api/git/status');
      if (seq !== state.git.seq) return;
      const available = data.available !== false;
      state.git = {
        ...state.git,
        status: 'ready',
        available,
        reason: available ? null : data.reason || 'not_a_repo',
        branch: available ? data.branch || '' : '',
        files: available && Array.isArray(data.files) ? data.files : [],
        truncated: !!data.truncated,
        error: null,
      };
    } catch (error) {
      if (seq !== state.git.seq) return;
      state.git = { ...state.git, status: 'error', error: describeError(error), files: [], available: null };
    }
    renderSidebarTabs();
    if (state.sidebarTab === 'git') renderTree();
  }

  /**
   * 构建一条 Git 改动行。
   * @param {object} entry Git 状态条目
   * @returns {HTMLButtonElement} 行按钮
   */
  function buildGitRow(entry) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'git-row';
    btn.dataset.path = entry.path;
    if (state.git.selected === entry.path && state.viewMode === 'diff') btn.classList.add('is-active');

    const badge = document.createElement('span');
    badge.className = `git-badge is-${entry.status}`;
    badge.textContent = GIT_STATUS_BADGES[entry.status] || 'M';
    badge.setAttribute('aria-hidden', 'true');
    btn.appendChild(badge);

    const body = document.createElement('span');
    body.className = 'git-row-body';
    const pathEl = document.createElement('span');
    pathEl.className = 'git-path';
    pathEl.textContent = entry.path;
    pathEl.title = entry.path;
    body.appendChild(pathEl);
    const metaParts = [GIT_STATUS_LABELS[entry.status] || '修改'];
    if (entry.untracked) metaParts.push('未暂存');
    else {
      if (entry.staged) metaParts.push('已暂存');
      if (entry.unstaged) metaParts.push('未暂存');
    }
    if (entry.origPath) metaParts.push(`← ${entry.origPath}`);
    const meta = document.createElement('span');
    meta.className = 'git-meta';
    meta.textContent = metaParts.join(' · ');
    body.appendChild(meta);
    btn.appendChild(body);

    btn.addEventListener('click', () => {
      if (state.editor && state.editor.active && state.editor.dirty) {
        warnEditorBlocking();
        return;
      }
      void openGitDiff(entry);
    });
    return btn;
  }

  /**
   * 渲染侧栏 Git 改动列表（空状态、非仓库与错误降级）。
   */
  function renderGitList() {
    els.tree.setAttribute('role', 'list');
    els.tree.setAttribute('aria-label', 'Git 改动');
    const git = state.git;
    const fragment = document.createDocumentFragment();

    if (git.status === 'idle' || git.status === 'loading') {
      fragment.appendChild(buildAuxRow({ kind: 'loading', text: '正在读取 Git 改动…', depth: 0 }));
      els.tree.replaceChildren(fragment);
      els.treeCount.textContent = '';
      return;
    }

    if (git.status === 'error') {
      fragment.appendChild(
        buildAuxRow({
          kind: 'error',
          message: git.error || '读取失败',
          depth: 0,
          onRetry: () => {
            void loadGitStatus();
          },
        }),
      );
      els.tree.replaceChildren(fragment);
      els.treeCount.textContent = '';
      return;
    }

    if (git.available === false) {
      const reason = GIT_REASON_TEXT[git.reason] || '当前目录无法读取 Git 改动。';
      fragment.appendChild(buildAuxRow({ kind: 'note', text: reason, depth: 0 }));
      els.tree.replaceChildren(fragment);
      els.treeCount.textContent = '';
      return;
    }

    if (git.files.length === 0) {
      const branchText = git.branch ? `当前分支：${git.branch}` : '';
      fragment.appendChild(
        buildAuxRow({ kind: 'note', text: branchText ? `${branchText}，工作区干净。` : '工作区干净，没有未提交的改动。', depth: 0 }),
      );
      els.tree.replaceChildren(fragment);
      els.treeCount.textContent = '';
      return;
    }

    fragment.appendChild(
      buildAuxRow({
        kind: 'note',
        text: `分支：${git.branch || '（未知）'}${git.truncated ? ' · 仅显示前 1000 项' : ''}`,
        depth: 0,
      }),
    );
    for (const entry of git.files) fragment.appendChild(buildGitRow(entry));
    els.tree.replaceChildren(fragment);
    els.treeCount.textContent = git.truncated ? `${git.files.length}+ 项` : `${git.files.length} 项`;
  }

  /**
   * 渲染整个目录树（或搜索结果、Git 改动列表）。
   */
  function renderTree() {
    renderSidebarTabs();
    if (!state.root) {
      els.tree.setAttribute('role', 'tree');
      els.tree.setAttribute('aria-label', '项目结构');
      els.tree.replaceChildren();
      els.treeCount.textContent = '';
      return;
    }
    if (state.sidebarTab === 'git') {
      renderGitList();
      return;
    }
    if (state.search.query) {
      renderSearchResults();
      return;
    }
    els.tree.setAttribute('role', 'tree');
    els.tree.setAttribute('aria-label', '项目结构');
    const rows = [];
    if (!state.tree.has('') && !state.dirErrors.has('')) {
      rows.push({ kind: 'loading', text: '正在读取目录…', depth: 0 });
    } else if (state.dirErrors.has('')) {
      rows.push({ kind: 'error', message: state.dirErrors.get(''), retry: '', depth: 0 });
    } else {
      collectRows('', 0, rows);
      if (rows.length === 0) {
        rows.push({ kind: 'note', text: '目录为空。', depth: 0 });
      }
    }

    const fragment = document.createDocumentFragment();
    let entryCount = 0;
    for (const row of rows) {
      if (row.kind === 'entry') {
        fragment.appendChild(buildEntryRow(row.ent, row.depth));
        entryCount += 1;
      } else {
        fragment.appendChild(buildAuxRow(row));
      }
    }
    els.tree.replaceChildren(fragment);
    els.treeCount.textContent = entryCount > 0 ? `${entryCount} 项` : '';
  }

  /**
   * 点击树节点：目录展开/折叠，文件读取内容。
   * @param {object} ent 条目
   */
  async function onEntryActivate(ent) {
    if (ent.type === 'dir') {
      if (state.expanded.has(ent.path)) {
        state.expanded.delete(ent.path);
        persistState(false);
        renderTree();
        return;
      }
      state.expanded.add(ent.path);
      persistState(false);
      renderTree();
      if (!state.tree.has(ent.path) && !state.dirLoading.has(ent.path)) {
        await loadDir(ent.path);
      }
      return;
    }
    if (state.editor && state.editor.active && state.editor.dirty) {
      warnEditorBlocking();
      return;
    }
    state.selectedFile = ent.path;
    persistState(false);
    renderTree();
    await loadFile(ent.path);
  }

  // ---------- 文件内容 ----------

  /**
   * 读取并展示一个文件。
   * @param {string} relPath 相对文件路径
   * @param {number | null} [targetLine] 需要定位的行号
   * @param {{ keepMdPreview?: boolean }} [options] keepMdPreview 为 true 且路径未变时保留 Markdown 渲染预览（用于刷新）
   */
  async function loadFile(relPath, targetLine, options) {
    if (state.editor && state.editor.active && state.editor.dirty) {
      warnEditorBlocking();
      return;
    }
    state.editor = null;
    state.editorUi = null;
    state.selection = null;
    state.viewMode = 'file';
    state.htmlPreviewPath = null;
    /* 修改备注：2026-12-24，Mavis，切换文件时退出 Markdown 渲染预览；刷新同一文件时保留预览并重新渲染 */
    state.mdPreviewPath =
      options && options.keepMdPreview && state.mdPreviewPath === relPath ? state.mdPreviewPath : null;
    state.erDiagram = null;
    /* 修改备注：2026-12-24 18:18，Mavis，调用流选中后切换文件保持开启并指向新文件，复用已加载的项目调用图模型自动展示 */
    /* 修改备注：2026-12-24，Mavis，切换主文件时清空调用流方框选中与内容预览，仅保留面板开合、目标文件与已加载模型 */
    state.callFlow = {
      ...CALL_FLOW_EMPTY(),
      open: state.callFlow.open,
      path: state.callFlow.open ? relPath : null,
      model: state.callFlow.open ? state.callFlow.model : null,
    };
    state.compare = null;
    state.diff = {
      status: 'idle',
      path: null,
      staged: false,
      untracked: false,
      data: null,
      error: null,
      seq: state.diff.seq + 1,
    };
    state.file = { status: 'loading', path: relPath, targetLine: null };
    renderViewer();
    updateAiContextLabel();
    try {
      const data = await api(`/api/file?path=${encodeURIComponent(relPath)}`);
      if (state.selectedFile !== relPath) return;
      const line = Number.isInteger(targetLine) && targetLine > 0 ? targetLine : null;
      state.file = { status: 'ready', path: relPath, data, targetLine: line };
    } catch (error) {
      if (state.selectedFile !== relPath) return;
      state.file = { status: 'error', path: relPath, message: describeError(error), targetLine: null };
    }
    renderViewer();
    updateAiContextLabel();
    /* 修改备注：2026-12-24 18:18，Mavis，调用流选中状态下切换到新文件后自动加载调用关系并展示 */
    ensureCallFlowLoaded();
  }

  /**
   * 构建一个“状态视图”（空/加载/错误），保持页面结构。
   * @param {object} options 选项
   * @returns {HTMLDivElement} 元素
   */
  function buildStateView(options) {
    const wrap = document.createElement('div');
    wrap.className = `viewer-state${options.isError ? ' is-error' : ''}`;
    if (options.spinner) {
      const spinner = document.createElement('span');
      spinner.className = 'spinner';
      spinner.setAttribute('aria-hidden', 'true');
      wrap.appendChild(spinner);
    } else if (options.icon) {
      wrap.appendChild(iconEl(options.icon, 'state-icon'));
    }
    const heading = document.createElement('h2');
    heading.textContent = options.title || '';
    wrap.appendChild(heading);
    if (options.text) {
      const p = document.createElement('p');
      p.textContent = options.text;
      wrap.appendChild(p);
    }
    if (options.actionLabel) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = options.actionLabel;
      btn.addEventListener('click', () => {
        if (options.onAction) options.onAction();
      });
      wrap.appendChild(btn);
    }
    return wrap;
  }

  /**
   * 渲染“未连接项目目录”的设置视图。
   * @returns {HTMLDivElement} 元素
   */
  function buildRootSetup() {
    const scroller = document.createElement('div');
    scroller.className = 'viewer-scroll';
    const section = document.createElement('section');
    section.className = 'setup';

    const heading = document.createElement('h2');
    heading.textContent = '连接到项目目录';
    section.appendChild(heading);

    const desc = document.createElement('p');
    desc.className = 'setup-desc';
    desc.textContent = state.rootNote || '在带项目的会话中打开本应用会自动读取项目目录；也可以直接输入项目目录的绝对路径。';
    section.appendChild(desc);
    if (!state.preferences.allowCustomRoot) {
      const hint = document.createElement('p');
      hint.className = 'setup-desc';
      hint.textContent = '提示：手动打开会话项目目录以外的路径默认关闭，请先在顶部「权限设置」中开启「允许打开任意目录」。';
      section.appendChild(hint);
    }

    const form = document.createElement('form');
    form.className = 'setup-form';
    const label = document.createElement('label');
    label.htmlFor = 'root-input';
    label.textContent = '项目目录（绝对路径）';
    const input = document.createElement('input');
    input.id = 'root-input';
    input.type = 'text';
    input.placeholder = '/path/to/project';
    input.autocomplete = 'off';
    input.spellcheck = false;
    const error = document.createElement('p');
    error.className = 'field-error';
    error.id = 'root-error';
    error.setAttribute('role', 'alert');
    error.hidden = true;
    form.appendChild(label);
    form.appendChild(input);
    form.appendChild(error);
    section.appendChild(form);

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'btn btn-primary';
    submit.textContent = '打开目录';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn';
    retry.textContent = '重试读取当前会话项目';
    retry.addEventListener('click', () => {
      void retrySessionRoot();
    });
    const buttonRow = document.createElement('div');
    buttonRow.className = 'setup-actions';
    buttonRow.appendChild(submit);
    buttonRow.appendChild(retry);
    section.appendChild(buttonRow);

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void (async () => {
        const raw = input.value.trim();
        if (!raw) {
          error.hidden = false;
          error.textContent = '请输入项目目录的绝对路径。';
          input.focus();
          return;
        }
        try {
          const next = await api('/api/root', {
            method: 'POST',
            body: JSON.stringify({ path: raw }),
          });
          state.rootNote = null;
          await applyRootState(next);
        } catch (err) {
          error.hidden = false;
          error.textContent = describeRootError(err);
        }
      })();
    });

    scroller.appendChild(section);
    return scroller;
  }

  /**
   * 创建文件工具条上的 AI 预设按钮组。
   * @param {HTMLElement} container 工具条
   * @param {{ action: string, label: string }[]} presets 预设列表
   * @param {string} labelText 分组标签
   * @param {(spec: { action: string, label: string }) => string} [titleFor] 按钮提示文本生成器
   */
  function appendAiPresetButtons(container, presets, labelText, titleFor) {
    const label = document.createElement('span');
    label.className = 'file-tools-label';
    label.textContent = labelText;
    container.appendChild(label);
    for (const spec of presets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = spec.label;
      btn.title = titleFor ? titleFor(spec) : `让 AI ${spec.label}`;
      btn.addEventListener('mousedown', (event) => event.preventDefault());
      btn.addEventListener('click', () => runAiPreset(spec.action));
      container.appendChild(btn);
    }
  }

  /**
   * 在工具条右侧追加「AI 面板」按钮与弹性占位。
   * @param {HTMLElement} container 工具条
   * @param {boolean} [withSpacer] 是否在按钮前添加弹性占位
   */
  function appendAiPanelButton(container, withSpacer = true) {
    if (withSpacer) {
      const spacer = document.createElement('span');
      spacer.className = 'file-tools-spacer';
      container.appendChild(spacer);
    }
    const panelBtn = document.createElement('button');
    panelBtn.type = 'button';
    panelBtn.className = 'btn';
    panelBtn.textContent = 'AI 面板';
    panelBtn.setAttribute('aria-expanded', String(!!state.ai.open));
    panelBtn.addEventListener('click', () => {
      toggleAiPanel();
      panelBtn.setAttribute('aria-expanded', String(!!state.ai.open));
    });
    container.appendChild(panelBtn);
  }

  /**
   * 将二进制字节转换为 Base64 字符串（分块拼接，避免参数过多导致栈溢出）。
   * @param {Uint8Array} bytes 字节数组
   * @returns {string} Base64 文本
   */
  function bytesToBase64(bytes) {
    const chunkSize = 0x8000;
    const pieces = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      pieces.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
    }
    return btoa(pieces.join(''));
  }

  /**
   * 修改备注：2026-12-19，Mavis，通过服务端保存导出文件（Electron Mini App 内页面下载受限）。
   * 生成 Markdown 导出文件并保存到用户下载目录，更新按钮与状态提示。
   * @param {object} data 文件响应
   * @param {'pdf' | 'word'} format 导出格式
   * @param {HTMLButtonElement[]} buttons 导出按钮列表
   * @param {HTMLElement} status 状态提示元素
   */
  async function exportMarkdownFile(data, format, buttons, status) {
    const api = window.IdeTreeExport;
    if (!api) {
      status.className = 'run-script-status export-status is-error';
      status.textContent = '导出模块未加载，请重新打开插件';
      return;
    }
    const label = format === 'pdf' ? 'PDF' : 'Word';
    for (const btn of buttons) btn.disabled = true;
    status.className = 'run-script-status export-status';
    status.title = '';
    status.textContent = `正在生成 ${label}…`;
    // 让浏览器先绘制「正在生成」状态，再执行同步排版
    await new Promise((resolve) => setTimeout(resolve, 30));
    try {
      const content = String(data.content || '');
      const bytes = format === 'pdf' ? api.buildPdfBytes(content) : api.buildDocxBytes(content);
      const response = await fetch('/api/export-save', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: data.name || data.path,
          format,
          data: bytesToBase64(bytes),
        }),
      });
      let result = {};
      try {
        result = await response.json();
      } catch {
        result = {};
      }
      if (!response.ok) {
        const error = new Error(result.error || 'export_save_failed');
        error.code = result.error || 'export_save_failed';
        throw error;
      }
      let note = `已导出到：${result.path || result.name || '下载目录'}`;
      if (data.truncated) note += '（文件较大，仅包含当前已加载部分）';
      status.className = 'run-script-status export-status is-success';
      status.title = note;
      status.textContent = note;
    } catch (error) {
      const code = error && error.code;
      let message = `${label} 导出失败，请稍后重试`;
      if (code === 'forbidden') message = '导出失败：没有写入下载目录的权限';
      /* 修改备注：2026-12-24，Mavis，导出保存开关默认关闭，新增禁用与下载目录不可用的提示 */
      else if (code === 'export_save_disabled') message = '已禁用导出文档保存：请在顶部「权限设置」中开启「允许保存导出文档」';
      else if (code === 'downloads_unavailable') message = '导出失败：下载目录（~/Downloads）不可用';
      else if (code === 'too_large' || code === 'too_many_conflicts') message = `${label} 导出失败：文件过大或同名文件过多`;
      else if (code === 'invalid_format' || code === 'empty_data' || code === 'invalid_data') message = `${label} 导出失败：导出数据无效`;
      status.className = 'run-script-status export-status is-error';
      status.title = message;
      status.textContent = message;
    } finally {
      for (const btn of buttons) btn.disabled = false;
    }
  }

  /**
   * 修改备注：2026-12-24，Mavis，
   * 为 .md 文件工具条追加「预览Markdown」按钮，点击后整文件视图切换为渲染预览。
   * @param {HTMLElement} tools 工具条
   * @param {object} data 文件响应
   */
  function appendMarkdownPreviewButton(tools, data) {
    if (!window.MinimaxMarkdownPreview || !data || data.binary || data.language !== 'markdown') return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn';
    btn.textContent = '预览Markdown';
    btn.title = '渲染显示当前 Markdown 文档（标题、代码块、表格、目录与本地图片）';
    btn.addEventListener('click', () => {
      state.mdPreviewPath = data.path;
      renderViewer();
    });
    tools.appendChild(btn);
  }

  /**
   * 关闭 Markdown 渲染预览并返回源码视图。
   */
  function closeMarkdownPreview() {
    state.mdPreviewPath = null;
    renderViewer();
  }

  /**
   * 从 Markdown 预览的相对链接打开项目内文件。
   * @param {string} targetPath 项目相对路径
   */
  function openMarkdownLinkFile(targetPath) {
    if (!targetPath) return;
    if (state.editor && state.editor.active && state.editor.dirty) {
      warnEditorBlocking();
      return;
    }
    state.selectedFile = targetPath;
    persistState(false);
    renderTree();
    void loadFile(targetPath);
  }

  /**
   * 把 Markdown 代码围栏语言名映射为工作台语法高亮语言标识。
   * @param {string} lang 围栏语言名
   * @returns {string} 高亮语言标识
   */
  function markdownFenceLanguage(lang) {
    const key = String(lang || '').trim().toLowerCase();
    const map = {
      js: 'javascript',
      jsx: 'javascript',
      mjs: 'javascript',
      cjs: 'javascript',
      javascript: 'javascript',
      ts: 'typescript',
      tsx: 'typescript',
      typescript: 'typescript',
      py: 'python',
      python: 'python',
      sh: 'shell',
      bash: 'shell',
      zsh: 'shell',
      shell: 'shell',
      yml: 'yaml',
      yaml: 'yaml',
      json: 'json',
      jsonc: 'json',
      sql: 'sql',
      html: 'html',
      xml: 'xml',
      css: 'css',
      scss: 'css',
      less: 'css',
      java: 'java',
      kt: 'kotlin',
      kotlin: 'kotlin',
      groovy: 'groovy',
      c: 'c',
      h: 'c',
      cpp: 'cpp',
      'c++': 'cpp',
      hpp: 'cpp',
      cs: 'csharp',
      csharp: 'csharp',
      go: 'go',
      golang: 'go',
      rust: 'rust',
      rs: 'rust',
      php: 'php',
      rb: 'ruby',
      ruby: 'ruby',
      swift: 'swift',
      dockerfile: 'docker',
      docker: 'docker',
      makefile: 'make',
      make: 'make',
      bat: 'batch',
      cmd: 'batch',
      properties: 'properties',
    };
    return map[key] || key;
  }

  /**
   * 修改备注：2026-12-24，Mavis，构建 Markdown 渲染预览视图（工具条 + 渲染正文 + 目录）。
   * @param {object} data 文件响应
   * @returns {HTMLElement} 预览容器
   */
  function buildMarkdownPreview(data) {
    const wrap = document.createElement('div');
    wrap.className = 'md-preview';

    const preview = window.MinimaxMarkdownPreview.buildPreviewBody(data, {
      highlight: (code, lang) => highlightCode(code, markdownFenceLanguage(lang)),
      onOpenFile: (path) => openMarkdownLinkFile(path),
    });

    const tools = document.createElement('div');
    tools.className = 'file-tools';
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', 'Markdown 预览操作');
    const label = document.createElement('span');
    label.className = 'file-tools-label';
    label.textContent = 'Markdown 预览';
    tools.appendChild(label);
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'btn';
    backBtn.textContent = '返回源码';
    backBtn.title = '退出渲染预览并查看 Markdown 源码';
    backBtn.addEventListener('click', () => closeMarkdownPreview());
    tools.appendChild(backBtn);
    appendMarkdownExportButtons(tools, data);
    if (preview.toc) {
      const spacer = document.createElement('span');
      spacer.className = 'file-tools-spacer';
      tools.appendChild(spacer);
      const tocBtn = document.createElement('button');
      tocBtn.type = 'button';
      tocBtn.className = 'btn';
      tocBtn.textContent = '目录';
      tocBtn.title = '显示或隐藏文档目录';
      tocBtn.setAttribute('aria-pressed', 'true');
      tocBtn.addEventListener('click', () => {
        const hidden = !preview.toc.hidden;
        preview.setTocVisible(!hidden);
        tocBtn.setAttribute('aria-pressed', String(!hidden));
        tocBtn.title = hidden ? '显示文档目录' : '隐藏文档目录';
      });
      tools.appendChild(tocBtn);
    }
    wrap.appendChild(tools);
    wrap.appendChild(preview.element);
    return wrap;
  }

  /**
   * 为 .md 文件工具条追加「导出PDF格式」「导出Word格式」按钮。
   * @param {HTMLElement} tools 工具条
   * @param {object} data 文件响应
   */
  function appendMarkdownExportButtons(tools, data) {
    /* 修改备注：2026-12-19，Mavis，为 .md 文件新增导出 PDF / Word 按钮 */
    if (!data || data.binary || data.language !== 'markdown') return;
    const pdfBtn = document.createElement('button');
    pdfBtn.type = 'button';
    pdfBtn.className = 'btn';
    pdfBtn.textContent = '导出PDF格式';
    pdfBtn.title = '将当前 Markdown 文件导出为 PDF 文档';
    const wordBtn = document.createElement('button');
    wordBtn.type = 'button';
    wordBtn.className = 'btn';
    wordBtn.textContent = '导出Word格式';
    wordBtn.title = '将当前 Markdown 文件导出为 Word（.docx）文档';
    const status = document.createElement('span');
    status.className = 'run-script-status export-status';
    status.setAttribute('role', 'status');
    const buttons = [pdfBtn, wordBtn];
    pdfBtn.addEventListener('click', () => {
      void exportMarkdownFile(data, 'pdf', buttons, status);
    });
    wordBtn.addEventListener('click', () => {
      void exportMarkdownFile(data, 'word', buttons, status);
    });
    tools.appendChild(pdfBtn);
    tools.appendChild(wordBtn);
    tools.appendChild(status);
  }

  /**
   * 修改备注：2026-12-19，Mavis，判断文件是否可用于「一键加注释」。
   * @param {object} data 文件响应
   * @returns {boolean} 是否显示按钮
   */
  function isCommentableFile(data) {
    if (!data || data.binary || data.image) return false;
    const name = String(data.name || '');
    // .env 文件常含密钥，不主动提供一键加注释，避免将敏感配置交给 AI
    if (data.language === 'properties' && /(^|\/)\.env(\..*)?$/i.test(name)) return false;
    if (COMMENTABLE_LANGUAGES.has(data.language)) return true;
    return data.language === 'json' && /\.jsonc$/i.test(name);
  }

  /**
   * 修改备注：2026-12-19，Mavis，为程序文件工具条追加「一键加注释」按钮。
   * @param {HTMLElement} tools 工具条
   * @param {object} data 文件响应
   */
  function appendCodeCommentButton(tools, data) {
    if (!isCommentableFile(data)) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn';
    btn.textContent = '一键加注释';
    btn.title = '调用 AI 为当前文件的主要和关键位置添加简洁的中文注释（修改前会请求授权）';
    const status = document.createElement('span');
    status.className = 'run-script-status export-status';
    status.setAttribute('role', 'status');
    if (data.truncated) {
      btn.disabled = true;
      btn.title = '文件过大已被截断，暂不支持一键加注释';
      tools.appendChild(btn);
      tools.appendChild(status);
      return;
    }
    btn.addEventListener('click', () => {
      void runOneClickComment(data, btn, status);
    });
    tools.appendChild(btn);
    tools.appendChild(status);
  }

  /**
   * 将 Node 平台标识翻译成展示名称。
   * @param {string} platform 平台标识
   * @returns {string} 展示名称
   */
  function platformLabel(platform) {
    if (platform === 'win32') return 'Windows';
    if (platform === 'darwin') return 'macOS';
    if (platform === 'linux') return 'Linux';
    return platform || '当前系统';
  }

  /**
   * 把运行 BAT 的错误翻译成用户可读文本。
   * @param {object} error 错误对象
   * @returns {string} 提示文本
   */
  function describeBatRunError(error) {
    const code = error && error.code;
    switch (code) {
      case 'unsupported_platform':
        return '仅支持在 Windows 上运行 BAT 文件。';
      case 'not_bat':
        return '只有 .bat 文件可以运行。';
      case 'invalid_path':
        return '文件路径无效。';
      case 'outside_root':
        return '文件不在当前项目目录内，无法运行。';
      case 'not_found':
        return '文件不存在，可能已被移动或删除。';
      case 'forbidden':
        return '没有运行该文件的权限。';
      case 'not_file':
        return '只能运行 .bat 文件。';
      case 'unsupported_path':
        return '文件路径包含 cmd 不支持的字符，无法运行。';
      case 'spawn_failed':
        return '无法启动 Windows cmd。';
      case 'network':
        return '无法连接到本地服务，请重试。';
      case 'no_root':
        return '尚未选择项目目录。';
      case 'script_execution_disabled':
        return '已禁用脚本执行：请在顶部「权限设置」中开启「允许运行本地脚本」。';
      case 'forbidden_origin':
        return '请求来源校验未通过，无法运行。';
      default:
        return '运行失败，请稍后重试。';
    }
  }

  /**
   * 调用本地接口在 Windows cmd 中启动运行当前 BAT 文件。
   * @param {string} path 相对路径
   * @param {HTMLButtonElement} button 运行按钮
   * @param {HTMLElement} status 状态文本元素
   */
  async function runBatFile(path, button, status) {
    button.disabled = true;
    status.className = 'run-script-status';
    status.textContent = '正在启动 cmd…';
    try {
      const result = await api('/api/run-bat', {
        method: 'POST',
        body: JSON.stringify({ path }),
      });
      if (!result || !result.started) {
        const error = new Error('run_failed');
        error.code = (result && result.error) || 'run_failed';
        throw error;
      }
      status.className = 'run-script-status is-success';
      status.textContent = '已在新 cmd 窗口启动运行';
    } catch (error) {
      status.className = 'run-script-status is-error';
      status.textContent = describeBatRunError(error);
    } finally {
      button.disabled = false;
    }
  }

  /**
   * 为 .bat 文件追加「运行BAT」按钮（非 .bat 文件不显示）。
   * @param {HTMLElement} tools 工具条
   * @param {object} data 文件响应
   * @param {boolean} editing 是否处于编辑模式
   */
  function appendRunBatButton(tools, data, editing) {
    const runBat = data && data.runBat && typeof data.runBat === 'object' ? data.runBat : null;
    if (!runBat) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn';
    btn.textContent = '▶️ 运行BAT';
    if (editing) {
      btn.disabled = true;
      btn.title = '请先保存并退出编辑后再运行 BAT 文件';
      tools.appendChild(btn);
      return;
    }
    if (!state.preferences.allowScriptExecution) {
      btn.disabled = true;
      btn.title = '脚本执行已禁用：请在顶部「权限设置」中开启「允许运行本地脚本」';
      tools.appendChild(btn);
      return;
    }
    if (!runBat.supported) {
      btn.disabled = true;
      btn.title = `仅支持在 Windows 上运行（当前系统：${platformLabel(runBat.platform)}）`;
      tools.appendChild(btn);
      return;
    }
    btn.title = '在 Windows cmd 窗口中运行此 BAT 文件（工作目录为文件所在目录）';
    const status = document.createElement('span');
    status.className = 'run-script-status';
    status.setAttribute('role', 'status');
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      void runBatFile(data.path, btn, status);
    });
    tools.appendChild(btn);
    tools.appendChild(status);
  }

  /**
   * 把运行 Shell 脚本的错误翻译成用户可读文本。
   * @param {object} error 错误对象
   * @returns {string} 提示文本
   */
  function describeShellRunError(error) {
    const code = error && error.code;
    switch (code) {
      case 'unsupported_platform':
        return '仅支持在 macOS / Linux 上运行 Shell 脚本。';
      case 'not_shell':
        return '只有 shell 脚本（.sh / .bash / .zsh）可以运行。';
      case 'invalid_path':
        return '文件路径无效。';
      case 'outside_root':
        return '文件不在当前项目目录内，无法运行。';
      case 'not_found':
        return '文件不存在，可能已被移动或删除。';
      case 'forbidden':
        return '没有运行该文件的权限。';
      case 'not_file':
        return '只能运行 shell 脚本文件。';
      case 'unsupported_path':
        return '文件路径包含不支持的字符，无法运行。';
      case 'no_terminal':
        return '未找到可用的终端程序，请在图形桌面环境中重试。';
      case 'spawn_failed':
        return '无法启动终端窗口。';
      case 'network':
        return '无法连接到本地服务，请重试。';
      case 'no_root':
        return '尚未选择项目目录。';
      case 'script_execution_disabled':
        return '已禁用脚本执行：请在顶部「权限设置」中开启「允许运行本地脚本」。';
      case 'forbidden_origin':
        return '请求来源校验未通过，无法运行。';
      default:
        return '运行失败，请稍后重试。';
    }
  }

  /**
   * 调用本地接口在系统终端中启动运行当前 shell 脚本。
   * @param {string} path 相对路径
   * @param {HTMLButtonElement} button 运行按钮
   * @param {HTMLElement} status 状态文本元素
   */
  async function runShellFile(path, button, status) {
    button.disabled = true;
    status.className = 'run-script-status';
    status.textContent = '正在打开终端…';
    try {
      const result = await api('/api/run-shell', {
        method: 'POST',
        body: JSON.stringify({ path }),
      });
      if (!result || !result.started) {
        const error = new Error('run_failed');
        error.code = (result && result.error) || 'run_failed';
        throw error;
      }
      status.className = 'run-script-status is-success';
      status.textContent = '已在新终端窗口启动运行';
    } catch (error) {
      status.className = 'run-script-status is-error';
      status.textContent = describeShellRunError(error);
    } finally {
      button.disabled = false;
    }
  }

  /**
   * 为 shell 脚本文件追加「运行Shell脚本」按钮（非 shell 文件不显示）。
   * @param {HTMLElement} tools 工具条
   * @param {object} data 文件响应
   * @param {boolean} editing 是否处于编辑模式
   */
  function appendRunShellButton(tools, data, editing) {
    const runShell = data && data.runShell && typeof data.runShell === 'object' ? data.runShell : null;
    if (!runShell) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn';
    btn.textContent = '▶️ 运行Shell脚本';
    if (editing) {
      btn.disabled = true;
      btn.title = '请先保存并退出编辑后再运行 Shell 脚本';
      tools.appendChild(btn);
      return;
    }
    if (!state.preferences.allowScriptExecution) {
      btn.disabled = true;
      btn.title = '脚本执行已禁用：请在顶部「权限设置」中开启「允许运行本地脚本」';
      tools.appendChild(btn);
      return;
    }
    if (!runShell.supported) {
      btn.disabled = true;
      btn.title = `仅支持在 macOS / Linux 上运行（当前系统：${platformLabel(runShell.platform)}）`;
      tools.appendChild(btn);
      return;
    }
    btn.title = '在系统终端窗口中运行此 Shell 脚本（工作目录为文件所在目录）';
    const status = document.createElement('span');
    status.className = 'run-script-status';
    status.setAttribute('role', 'status');
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      void runShellFile(data.path, btn, status);
    });
    tools.appendChild(btn);
    tools.appendChild(status);
  }

  /**
   * 判断文件不可编辑的原因，可编辑时返回 null。
   * @param {object} data 文件响应
   * @returns {string | null} 原因文本
   */
  function describeEditBlock(data) {
    if (!data) return '文件尚未加载';
    if (!state.preferences.allowFileWrites) {
      return '文件写入已禁用：请在顶部「权限设置」中开启「允许写入项目文件」';
    }
    if (data.image) return '图片文件不支持编辑';
    if (data.binary) return '二进制文件不支持编辑';
    if (data.encoding && data.encoding !== 'utf8') {
      return `仅支持 UTF-8 文件编辑（当前编码：${data.encoding === 'gb18030' ? 'GB18030' : data.encoding}）`;
    }
    if (data.truncated) return '文件过大且内容被截断，不支持编辑';
    if (data.editable === false) return '该文件不支持直接编辑';
    return null;
  }

  /**
   * 渲染文件内容区域（头部元信息 + 大纲 + 代码/编辑/二进制占位）。
   * @param {HTMLElement} container 容器
   * @param {object} data 服务端文件响应
   * @param {number | null} [targetLineHint] 需要定位的行号
   */
  /**
   * 在 SQL 文件工具栏中追加“显示ER图”按钮。
   * @param {HTMLElement} tools 工具栏容器
   * @param {object} data 服务端文件响应
   */
  function appendErDiagramButton(tools, data) {
    if (!window.MinimaxErDiagram || data.language !== 'sql' || data.binary || data.truncated) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.textContent = '显示ER图';
    button.title = '根据当前 SQL 文件生成图形化 ER 图';
    button.addEventListener('click', () => {
      state.erDiagram = {
        path: data.path,
        model: window.MinimaxErDiagram.parseSqlEr(data.content || ''),
      };
      renderViewer();
    });
    tools.appendChild(button);
  }

  /**
   * 关闭 ER 图视图，返回源码。
   */
  function closeErDiagram() {
    state.erDiagram = null;
    renderViewer();
  }

  /**
   * 重新读取当前 SQL 文件并刷新 ER 图。
   */
  async function refreshErDiagram() {
    const active = state.erDiagram;
    if (!active) return;
    const data = await api(`/api/file?path=${encodeURIComponent(active.path)}`);
    if (!state.file || state.file.path !== active.path || !state.erDiagram) return;
    state.file = { ...state.file, data };
    state.erDiagram = {
      path: active.path,
      model: window.MinimaxErDiagram.parseSqlEr(data.content || ''),
    };
    renderViewer();
  }

  /* 修改备注：2026-12-24 18:25，Mavis，
     新增文件级「调用流」面板：位于文件工具条「生成测试」按钮之后，
     左侧显示调用本文件的文件、右侧显示本文件调用的文件，曲线箭头表示文件间调用关系，方框可拖动 */
  /* 修改备注：2026-12-24，Mavis，CALL_FLOW_EMPTY 已提升到 state 之前定义，便于统一重置面板与预览状态 */

  /**
   * 在文件工具条「生成测试」按钮后追加「调用流」按钮。
   * @param {HTMLElement} tools 文件工具条
   * @param {object} data 当前文件响应
   */
  function appendCallFlowButton(tools, data) {
    if (!window.MinimaxCallGraph || typeof window.MinimaxCallGraph.buildFileFlow !== 'function') return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.textContent = '调用流';
    button.title = '查看调用本文件的文件（左）与本文件调用的文件（右）';
    const active = state.callFlow.open && state.callFlow.path === data.path;
    button.setAttribute('aria-expanded', String(active));
    if (active) button.dataset.active = '1';
    button.addEventListener('click', () => {
      void toggleCallFlow(data);
    });
    tools.appendChild(button);
  }

  /**
   * 打开或收起当前文件的调用流面板。
   * @param {object} data 当前文件响应
   */
  async function toggleCallFlow(data) {
    if (state.callFlow.open && state.callFlow.path === data.path) {
      state.callFlow = CALL_FLOW_EMPTY();
      renderViewer();
      return;
    }
    /* 修改备注：2026-12-24，Mavis，打开调用流时初始化选中方框与预览状态为空 */
    state.callFlow = { ...CALL_FLOW_EMPTY(), open: true, path: data.path, loading: true };
    renderViewer();
    await loadCallFlow(false);
  }

  /**
   * 读取项目调用图并刷新调用流面板（复用 /api/call-graph 缓存，refresh=true 时重扫）。
   * @param {boolean} refresh 是否强制重新扫描
   */
  async function loadCallFlow(refresh) {
    const target = state.callFlow.path;
    if (!target) return;
    state.callFlow.loading = true;
    state.callFlow.error = null;
    refreshCallFlowPanel();
    try {
      const model = await api(`/api/call-graph${refresh ? '?refresh=1' : ''}`);
      if (!state.callFlow.open || state.callFlow.path !== target) return;
      state.callFlow.model = model;
    } catch (error) {
      if (!state.callFlow.open || state.callFlow.path !== target) return;
      state.callFlow.model = null;
      state.callFlow.error = describeError(error);
    }
    if (!state.callFlow.open || state.callFlow.path !== target) return;
    state.callFlow.loading = false;
    refreshCallFlowPanel();
    /* 修改备注：2026-12-24，Mavis，强制刷新调用图后，若仍有选中的方框则重新读取该文件内容 */
    if (refresh && state.callFlow.selected) void selectCallFlowFile(state.callFlow.selected, true);
  }

  /**
   * 调用流选中状态下，切换文件后若尚无调用图模型则自动请求加载。
   * 修改备注：2026-12-24 18:18，Mavis，支持「调用流」保持选中并随文件切换自动展示
   */
  function ensureCallFlowLoaded() {
    if (!state.callFlow.open) return;
    if (state.callFlow.loading || state.callFlow.model || state.callFlow.error) return;
    const file = state.file;
    if (!file || file.status !== 'ready' || !state.callFlow.path) return;
    void loadCallFlow(false);
  }

  /**
   * 原地替换调用流面板，避免刷新时重建整个文件视图与代码区。
   */
  function refreshCallFlowPanel() {
    const panel = document.getElementById('call-flow-panel');
    if (!panel) return;
    const file = state.file;
    if (!file || file.status !== 'ready' || !file.data || !state.callFlow.open || state.callFlow.path !== file.data.path) return;
    panel.replaceWith(buildCallFlowPanel(file.data));
  }

  /* 修改备注：2026-12-24，Mavis，
     调用流方框点击预览：点击左侧/当前/右侧方框时，在调用流图正下方展开只读文件内容（高亮 + 行号），
     预览只更新选中态与预览区，不重建图，避免已拖动的方框位置被重置 */

  /**
   * 点击调用流方框：选中该文件并在图下方加载只读内容预览。
   * 当前主文件直接复用 state.file.data，其它文件请求 /api/file。
   * @param {string} file 文件相对路径
   * @param {boolean} [force] 为 true 时忽略相同文件短路，强制重新读取（用于刷新调用图后）
   */
  function selectCallFlowFile(file, force) {
    if (!file || !state.callFlow.open) return;
    const preview = state.callFlow.preview || CALL_FLOW_EMPTY().preview;
    if (!force && state.callFlow.selected === file && preview.path === file && preview.status !== 'error') return;
    const currentData =
      state.file && state.file.status === 'ready' && state.file.data && state.file.data.path === file
        ? state.file.data
        : null;
    const seq = (preview.seq || 0) + 1;
    state.callFlow.selected = file;
    if (currentData) {
      state.callFlow.preview = { path: file, status: 'ready', data: currentData, error: null, seq };
      syncCallFlowSelection();
      return;
    }
    state.callFlow.preview = { path: file, status: 'loading', data: null, error: null, seq };
    syncCallFlowSelection();
    void loadCallFlowPreview(file, seq);
  }

  /**
   * 读取选中方框对应的文件内容并更新下方预览区。
   * @param {string} file 文件相对路径
   * @param {number} seq 请求序号，用于丢弃过期响应
   */
  async function loadCallFlowPreview(file, seq) {
    try {
      const data = await api(`/api/file?path=${encodeURIComponent(file)}`);
      if (!state.callFlow.open || state.callFlow.selected !== file || state.callFlow.preview.seq !== seq) return;
      state.callFlow.preview = { path: file, status: 'ready', data, error: null, seq };
    } catch (error) {
      if (!state.callFlow.open || state.callFlow.selected !== file || state.callFlow.preview.seq !== seq) return;
      state.callFlow.preview = { path: file, status: 'error', data: null, error: describeError(error), seq };
    }
    syncCallFlowSelection();
  }

  /**
   * 收起调用流下方的内容预览并取消方框选中态。
   */
  function closeCallFlowPreview() {
    const seq = ((state.callFlow.preview && state.callFlow.preview.seq) || 0) + 1;
    state.callFlow.selected = null;
    state.callFlow.preview = { path: null, status: 'idle', data: null, error: null, seq };
    syncCallFlowSelection();
  }

  /**
   * 「在主视图打开」：把调用流中选中的文件作为当前主文件打开（调用流随新文件重绘）。
   * @param {string} file 文件相对路径
   */
  function openCallFlowFile(file) {
    if (!file) return;
    if (state.editor && state.editor.active && state.editor.dirty) {
      warnEditorBlocking();
      return;
    }
    state.selectedFile = file;
    persistState(false);
    renderTree();
    void loadFile(file);
  }

  /**
   * 同步调用流方框选中态与图下方的内容预览区（局部更新，不重建调用图）。
   */
  function syncCallFlowSelection() {
    const panel = document.getElementById('call-flow-panel');
    if (!panel) return;
    for (const box of panel.querySelectorAll('.call-flow-box')) {
      box.classList.toggle('is-selected', box.dataset.file === state.callFlow.selected);
    }
    const old = document.getElementById('call-flow-preview');
    const next = buildCallFlowPreview();
    if (old && next) old.replaceWith(next);
    else if (old) old.remove();
    else if (next) panel.appendChild(next);
  }

  /**
   * 构建调用流图下方的文件内容预览区（只读代码高亮 + 行号，独立滚动）。
   * @returns {HTMLElement | null} 未选中方框时返回 null
   */
  function buildCallFlowPreview() {
    const selected = state.callFlow.selected;
    const preview = state.callFlow.preview || {};
    if (!selected || preview.path !== selected) return null;
    const section = document.createElement('section');
    section.className = 'call-flow-preview';
    section.id = 'call-flow-preview';
    section.setAttribute('aria-label', `${selected} 文件内容预览`);

    const head = document.createElement('div');
    head.className = 'call-flow-preview-head';
    const pathEl = document.createElement('span');
    pathEl.className = 'call-flow-preview-path';
    pathEl.textContent = selected;
    pathEl.title = selected;
    head.appendChild(pathEl);

    const meta = document.createElement('span');
    meta.className = 'call-flow-preview-meta';
    if (preview.status === 'ready' && preview.data) {
      const data = preview.data;
      const parts = [formatSize(data.size)];
      if (!data.binary) parts.push(`${data.lineCount} 行`);
      if (data.language) parts.push(languageLabel(data.language));
      meta.textContent = parts.join(' · ');
    } else if (preview.status === 'loading') {
      meta.textContent = '正在读取…';
    }
    head.appendChild(meta);

    const spacer = document.createElement('span');
    spacer.className = 'call-flow-spacer';
    head.appendChild(spacer);

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-small';
    openBtn.textContent = '在主视图打开';
    openBtn.title = '在主代码区打开该文件';
    openBtn.addEventListener('click', () => openCallFlowFile(selected));
    head.appendChild(openBtn);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn btn-small';
    closeBtn.textContent = '收起';
    closeBtn.title = '收起文件内容预览';
    closeBtn.addEventListener('click', () => closeCallFlowPreview());
    head.appendChild(closeBtn);
    section.appendChild(head);

    const body = document.createElement('div');
    body.className = 'call-flow-preview-body';
    const previewApi = window.MinimaxCallFlowPreview;
    if (preview.status === 'loading') {
      const notice = document.createElement('p');
      notice.className = 'call-flow-notice';
      notice.setAttribute('role', 'status');
      notice.textContent = '正在读取文件内容…';
      body.appendChild(notice);
    } else if (preview.status === 'error') {
      const error = document.createElement('p');
      error.className = 'call-flow-notice is-error';
      error.setAttribute('role', 'alert');
      error.textContent = `无法读取文件内容：${preview.error}`;
      body.appendChild(error);
    } else if (preview.status === 'ready' && preview.data) {
      const data = preview.data;
      const unavailable =
        previewApi && typeof previewApi.previewUnavailableReason === 'function'
          ? previewApi.previewUnavailableReason(data)
          : null;
      if (unavailable) {
        const notice = document.createElement('p');
        notice.className = 'call-flow-notice';
        notice.textContent = unavailable;
        body.appendChild(notice);
      } else {
        const truncated =
          previewApi && typeof previewApi.previewTruncationNotice === 'function'
            ? previewApi.previewTruncationNotice(data, MAX_LINES_HINT)
            : null;
        if (truncated) {
          const notice = document.createElement('p');
          notice.className = 'call-flow-notice';
          notice.textContent = truncated;
          body.appendChild(notice);
        }
        const content = String(data.content || '');
        const lines = content.split('\n');
        const codeBody = document.createElement('div');
        codeBody.className = 'call-flow-preview-code';
        const gutter = document.createElement('div');
        gutter.className = 'gutter';
        gutter.setAttribute('aria-hidden', 'true');
        const numbers = [];
        for (let i = 1; i <= lines.length; i += 1) numbers.push(String(i));
        gutter.textContent = numbers.join('\n');
        const pre = document.createElement('pre');
        pre.className = 'code';
        const code = document.createElement('code');
        code.innerHTML = highlightCode(content, data.language);
        pre.appendChild(code);
        codeBody.appendChild(gutter);
        codeBody.appendChild(pre);
        body.appendChild(codeBody);
      }
    }
    section.appendChild(body);
    return section;
  }

  /**
   * 构建「调用流」面板（标题栏 + 加载/错误提示 + 调用流图画布）。
   * @param {object} data 当前文件响应
   * @returns {HTMLElement} 面板元素
   */
  function buildCallFlowPanel(data) {
    const panel = document.createElement('section');
    panel.className = 'call-flow-panel';
    panel.id = 'call-flow-panel';
    panel.setAttribute('aria-label', `${data.path} 调用流`);

    const head = document.createElement('div');
    head.className = 'call-flow-head';
    const title = document.createElement('h2');
    title.className = 'call-flow-title';
    title.textContent = '调用流';
    head.appendChild(title);
    const hint = document.createElement('span');
    hint.className = 'call-flow-hint';
    /* 修改备注：2026-12-24，Mavis，提示补充「点击方框查看内容」 */
    hint.textContent = '左侧：调用本文件的文件 · 右侧：本文件调用的文件 · 点击方框查看内容 · 拖动可调整位置';
    head.appendChild(hint);
    const spacer = document.createElement('span');
    spacer.className = 'call-flow-spacer';
    head.appendChild(spacer);
    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'btn btn-small';
    refreshBtn.textContent = '刷新';
    refreshBtn.title = '重新扫描项目并更新调用关系';
    refreshBtn.disabled = state.callFlow.loading;
    refreshBtn.addEventListener('click', () => {
      void loadCallFlow(true);
    });
    head.appendChild(refreshBtn);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn btn-small';
    closeBtn.textContent = '关闭';
    closeBtn.title = '收起调用流面板';
    closeBtn.addEventListener('click', () => {
      state.callFlow = CALL_FLOW_EMPTY();
      renderViewer();
    });
    head.appendChild(closeBtn);
    panel.appendChild(head);

    if (state.callFlow.loading) {
      const loading = document.createElement('p');
      loading.className = 'call-flow-notice';
      loading.setAttribute('role', 'status');
      loading.textContent = '正在分析项目调用关系…';
      panel.appendChild(loading);
      return panel;
    }
    if (state.callFlow.error) {
      const error = document.createElement('p');
      error.className = 'call-flow-notice is-error';
      error.setAttribute('role', 'alert');
      error.textContent = `无法读取调用关系：${state.callFlow.error}`;
      panel.appendChild(error);
      return panel;
    }
    if (!state.callFlow.model) {
      /* 修改备注：2026-12-24 18:18，Mavis，模型尚未加载时也显示加载提示，避免切换文件瞬间出现空白面板 */
      const loading = document.createElement('p');
      loading.className = 'call-flow-notice';
      loading.setAttribute('role', 'status');
      loading.textContent = '正在分析项目调用关系…';
      panel.appendChild(loading);
      return panel;
    }
    const api = window.MinimaxCallGraph;
    if (!api || typeof api.buildFileFlow !== 'function') {
      const error = document.createElement('p');
      error.className = 'call-flow-notice is-error';
      error.setAttribute('role', 'alert');
      error.textContent = '调用图模块未加载，请重新打开插件。';
      panel.appendChild(error);
      return panel;
    }

    const flow = api.buildFileFlow(state.callFlow.model, data.path);
    /* 修改备注：2026-12-24，Mavis，若选中的方框已不在新的调用流中（文件被移动或调用关系变化），清空选中与预览 */
    if (state.callFlow.selected) {
      const selected = state.callFlow.selected;
      const inFlow = (item) => !!item && item.file === selected;
      const stillPresent = inFlow(flow.current) || flow.callers.some(inFlow) || flow.callees.some(inFlow);
      if (!stillPresent) {
        const seq = ((state.callFlow.preview && state.callFlow.preview.seq) || 0) + 1;
        state.callFlow.selected = null;
        state.callFlow.preview = { path: null, status: 'idle', data: null, error: null, seq };
      }
    }
    const notice = document.createElement('p');
    notice.className = 'call-flow-notice';
    const parts = [`调用本文件：${flow.callers.length} 个文件`, `本文件调用：${flow.callees.length} 个文件`];
    if (!flow.analyzed) parts.push('调用图中未识别到该文件的函数（可能不是代码文件，或函数定义未识别）');
    notice.textContent = parts.join(' · ');
    panel.appendChild(notice);
    panel.appendChild(buildCallFlowDiagram(flow));
    /* 修改备注：2026-12-24，Mavis，在调用流图正下方追加所选文件的内容预览区 */
    const preview = buildCallFlowPreview();
    if (preview) panel.appendChild(preview);
    return panel;
  }

  /**
   * 构建可拖动方框 + 曲线箭头的调用流图画布。
   * @param {{ current: object, callers: object[], callees: object[], edges: object[] }} flow 文件调用流
   * @returns {HTMLElement} 画布元素
   */
  function buildCallFlowDiagram(flow) {
    /* 修改备注：2026-12-24 18:40，Mavis，方框宽度改为 200 并放宽最小画布宽度到 640，适配侧栏展开后的查看区宽度 */
    const BOX_W = 200;
    const BOX_H = 54;
    const GAP_Y = 16;
    const PAD = 16;
    const TOP = 34;
    const viewerWidth = els.viewer && els.viewer.clientWidth ? els.viewer.clientWidth - 44 : 900;
    const width = Math.max(640, viewerWidth);
    const rows = Math.max(flow.callers.length, flow.callees.length, 1);
    const colHeight = rows * BOX_H + (rows - 1) * GAP_Y;
    const height = TOP + colHeight + PAD;

    const stage = document.createElement('div');
    stage.className = 'call-flow-stage';
    stage.style.width = `${width}px`;
    stage.style.height = `${height}px`;

    const addLabel = (text, side) => {
      const label = document.createElement('div');
      label.className = `call-flow-col-label is-${side}`;
      label.textContent = text;
      stage.appendChild(label);
    };
    addLabel(`调用本文件的文件（${flow.callers.length}）`, 'left');
    addLabel('当前文件', 'center');
    addLabel(`本文件调用的文件（${flow.callees.length}）`, 'right');

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'call-flow-svg');
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('aria-hidden', 'true');
    const defs = document.createElementNS(svgNS, 'defs');
    const marker = document.createElementNS(svgNS, 'marker');
    marker.setAttribute('id', 'call-flow-arrow');
    marker.setAttribute('markerWidth', '9');
    marker.setAttribute('markerHeight', '9');
    marker.setAttribute('refX', '8');
    marker.setAttribute('refY', '4.5');
    marker.setAttribute('orient', 'auto');
    const arrowHead = document.createElementNS(svgNS, 'path');
    arrowHead.setAttribute('d', 'M 0 0 L 9 4.5 L 0 9 z');
    arrowHead.setAttribute('class', 'call-flow-arrow-head');
    marker.appendChild(arrowHead);
    defs.appendChild(marker);
    svg.appendChild(defs);
    const edgeGroup = document.createElementNS(svgNS, 'g');
    svg.appendChild(edgeGroup);
    stage.appendChild(svg);

    const positions = new Map();
    const leftX = PAD;
    const rightX = width - PAD - BOX_W;
    const centerX = Math.round((width - BOX_W) / 2);
    const stack = (items, x) => {
      const columnHeight = items.length * BOX_H + Math.max(0, items.length - 1) * GAP_Y;
      const startY = TOP + Math.max(0, (colHeight - columnHeight) / 2);
      return items.map((item, index) => ({ item, x, y: startY + index * (BOX_H + GAP_Y) }));
    };
    const entries = [
      ...stack(flow.callers, leftX),
      { item: flow.current, x: centerX, y: Math.round(TOP + (colHeight - BOX_H) / 2), current: true },
      ...stack(flow.callees, rightX),
    ];
    for (const entry of entries) {
      const box = document.createElement('div');
      box.className = `call-flow-box${entry.current ? ' is-current' : ''}${state.callFlow.selected === entry.item.file ? ' is-selected' : ''}`;
      box.style.width = `${BOX_W}px`;
      box.style.height = `${BOX_H}px`;
      box.style.left = `${entry.x}px`;
      box.style.top = `${entry.y}px`;
      box.dataset.file = entry.item.file;
      /* 修改备注：2026-12-24，Mavis，方框提示补充点击查看内容 */
      box.title = `${entry.item.file}\n点击查看内容 · 拖动可调整位置`;
      const name = document.createElement('div');
      name.className = 'call-flow-box-name';
      name.textContent = entry.item.label;
      box.appendChild(name);
      const path = document.createElement('div');
      path.className = 'call-flow-box-path';
      path.textContent = entry.current
        ? `当前文件 · ${entry.item.file}`
        : entry.item.file === entry.item.label
          ? '项目根目录'
          : entry.item.file;
      box.appendChild(path);
      stage.appendChild(box);
      positions.set(entry.item.file, { x: entry.x, y: entry.y, el: box });
    }

    if (!flow.callers.length) {
      const empty = document.createElement('div');
      empty.className = 'call-flow-empty is-left';
      empty.textContent = '没有找到调用本文件的其他文件';
      stage.appendChild(empty);
    }
    if (!flow.callees.length) {
      const empty = document.createElement('div');
      empty.className = 'call-flow-empty is-right';
      empty.textContent = '本文件没有调用其他文件';
      stage.appendChild(empty);
    }

    /**
     * 计算两个方框之间的曲线箭头路径（水平相邻从左右边缘连，同列从上下边缘连）。
     * @param {string} from 调用方文件路径
     * @param {string} to 被调用方文件路径
     * @returns {string} SVG path d 属性
     */
    const edgePath = (from, to) => {
      const a = positions.get(from);
      const b = positions.get(to);
      if (!a || !b) return '';
      const aCx = a.x + BOX_W / 2;
      const aCy = a.y + BOX_H / 2;
      const bCx = b.x + BOX_W / 2;
      const bCy = b.y + BOX_H / 2;
      if (Math.abs(bCx - aCx) < 8) {
        const down = bCy >= aCy;
        const sy = down ? a.y + BOX_H : a.y;
        const ey = down ? b.y : b.y + BOX_H;
        const bend = Math.max(36, Math.abs(ey - sy) * 0.45) * (down ? 1 : -1);
        return `M ${aCx} ${sy} C ${aCx} ${sy + bend}, ${bCx} ${ey - bend}, ${bCx} ${ey}`;
      }
      const right = bCx > aCx;
      const sx = right ? a.x + BOX_W : a.x;
      const ex = right ? b.x : b.x + BOX_W;
      const sy = aCy;
      const ey = bCy;
      const dx = Math.max(28, Math.abs(ex - sx) * 0.5);
      const dir = right ? 1 : -1;
      return `M ${sx} ${sy} C ${sx + dx * dir} ${sy}, ${ex - dx * dir} ${ey}, ${ex} ${ey}`;
    };

    const edgeEls = [];
    for (const edge of flow.edges || []) {
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('class', 'call-flow-edge');
      path.setAttribute('marker-end', 'url(#call-flow-arrow)');
      path.dataset.from = edge.from;
      path.dataset.to = edge.to;
      if (edge.count > 1) path.dataset.count = String(edge.count);
      const tip = document.createElementNS(svgNS, 'title');
      tip.textContent = `${edge.from} → ${edge.to}（${edge.count || 1} 次调用）`;
      path.appendChild(tip);
      edgeGroup.appendChild(path);
      edgeEls.push({ edge, path });
    }
    const redraw = () => {
      for (const { edge, path } of edgeEls) path.setAttribute('d', edgePath(edge.from, edge.to));
    };
    redraw();

    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    /* 修改备注：2026-12-24，Mavis，点击与拖动共用指针手势：位移小于阈值视为点击（选中方框并预览内容），超过阈值才拖动方框 */
    const previewApi = window.MinimaxCallFlowPreview;
    const isClickGesture =
      previewApi && typeof previewApi.isClickGesture === 'function' ? previewApi.isClickGesture : null;
    let drag = null;
    for (const [file, pos] of positions) {
      const box = pos.el;
      box.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const rect = stage.getBoundingClientRect();
        drag = {
          file,
          pointerId: event.pointerId,
          grabX: event.clientX - rect.left - pos.x,
          grabY: event.clientY - rect.top - pos.y,
          startX: event.clientX,
          startY: event.clientY,
          moving: false,
        };
        try {
          box.setPointerCapture(event.pointerId);
        } catch {
          /* 忽略不支持指针捕获的环境 */
        }
      });
      box.addEventListener('pointermove', (event) => {
        if (!drag || drag.file !== file || drag.pointerId !== event.pointerId) return;
        if (!drag.moving) {
          if (isClickGesture && isClickGesture(drag.startX, drag.startY, event.clientX, event.clientY)) return;
          drag.moving = true;
          box.classList.add('is-dragging');
        }
        const rect = stage.getBoundingClientRect();
        const x = clamp(event.clientX - rect.left - drag.grabX, 0, width - BOX_W);
        const y = clamp(event.clientY - rect.top - drag.grabY, 0, height - BOX_H);
        pos.x = x;
        pos.y = y;
        box.style.left = `${x}px`;
        box.style.top = `${y}px`;
        redraw();
      });
      const endDrag = (event) => {
        if (!drag || drag.file !== file) return;
        try {
          box.releasePointerCapture(event.pointerId);
        } catch {
          /* 忽略指针捕获释放失败 */
        }
        box.classList.remove('is-dragging');
        const gesture = drag;
        drag = null;
        const clicked =
          event.type === 'pointerup' &&
          (!isClickGesture || isClickGesture(gesture.startX, gesture.startY, event.clientX, event.clientY));
        if (clicked) selectCallFlowFile(file);
      };
      box.addEventListener('pointerup', endDrag);
      box.addEventListener('pointercancel', endDrag);
    }
    return stage;
  }

  /* 修改备注：2026-12-19，Mavis，新增代码调用层次图的打开/关闭、加载与渲染逻辑 */

  /**
   * 同步顶栏「代码调用层次图」按钮的可用状态与文案。
   */
  function syncCallGraphButton() {
    const btn = els.btnCallGraph;
    if (!btn) return;
    const active = state.callGraph.open;
    btn.disabled = !state.root && !active;
    btn.textContent = active ? '关闭调用图' : '代码调用层次图';
    btn.title = active ? '关闭代码调用层次图' : '扫描项目并显示代码调用层次图';
  }

  /**
   * 关闭调用层次图弹窗。
   */
  function closeCallGraph() {
    state.callGraph.open = false;
    state.callGraph.model = null;
    state.callGraph.error = null;
    state.callGraph.focusId = null;
    state.callGraph.drillFile = null;
    if (els.callGraphModal) els.callGraphModal.hidden = true;
    if (els.callGraphBody) els.callGraphBody.replaceChildren();
    syncCallGraphButton();
  }

  /**
   * 渲染调用层次图弹窗内容。
   */
  function renderCallGraph() {
    if (!els.callGraphBody) return;
    els.callGraphBody.replaceChildren();
    if (els.callGraphError) {
      els.callGraphError.hidden = !state.callGraph.error;
      els.callGraphError.textContent = state.callGraph.error || '';
    }
    if (state.callGraph.loading) {
      const loading = document.createElement('p');
      loading.className = 'modal-desc';
      loading.setAttribute('role', 'status');
      loading.textContent = '正在扫描项目…';
      els.callGraphBody.appendChild(loading);
      return;
    }
    if (!state.callGraph.model) return;
    els.callGraphBody.appendChild(
      window.MinimaxCallGraph.buildCallGraphView(
        state.callGraph.model,
        {
          onClose: closeCallGraph,
          onRefresh: () => loadCallGraph(true),
          onJump: (file, line) => {
            closeCallGraph();
            void loadFile(file, line || null);
          },
          onModeChange: (mode) => {
            state.callGraph.mode = mode;
            if (mode !== 'file') state.callGraph.drillFile = null;
            if (mode !== 'focus') state.callGraph.focusId = null;
            renderCallGraph();
          },
          onFocusChange: (id) => {
            state.callGraph.focusId = id;
            renderCallGraph();
          },
          onDrillDown: (file) => {
            state.callGraph.mode = 'method';
            state.callGraph.focusId = null;
            state.callGraph.drillFile = file;
            renderCallGraph();
          },
        },
        {
          mode: state.callGraph.mode,
          focusId: state.callGraph.focusId,
          drillFile: state.callGraph.drillFile,
        },
      ),
    );
  }

  /**
   * 请求并展示调用层次图。
   */
  async function loadCallGraph(refresh) {
    state.callGraph.open = true;
    state.callGraph.loading = true;
    state.callGraph.error = null;
    syncCallGraphButton();
    if (els.callGraphModal) els.callGraphModal.hidden = false;
    renderCallGraph();
    try {
      const suffix = refresh ? '?refresh=1' : '';
      state.callGraph.model = await api(`/api/call-graph${suffix}`);
      state.callGraph.error = null;
    } catch (error) {
      state.callGraph.model = null;
      state.callGraph.error = describeError(error);
    } finally {
      state.callGraph.loading = false;
      renderCallGraph();
    }
  }

  /**
   * 打开或关闭调用层次图。
   */
  function toggleCallGraph() {
    if (state.callGraph.open) {
      closeCallGraph();
      return;
    }
    void loadCallGraph(false);
  }

  function renderFileView(container, data, targetLineHint) {
    const article = document.createElement('article');
    article.className = 'file-view';
    const image = data.image && typeof data.image === 'object' ? data.image : null;

    const head = document.createElement('div');
    head.className = 'file-head';
    const pathEl = document.createElement('div');
    pathEl.className = 'file-path';
    pathEl.textContent = data.path;
    pathEl.title = data.path;
    head.appendChild(pathEl);

    const meta = document.createElement('div');
    meta.className = 'file-meta';
    const sizeEl = document.createElement('span');
    sizeEl.textContent = formatSize(data.size);
    meta.appendChild(sizeEl);
    if (!data.binary) {
      const linesEl = document.createElement('span');
      linesEl.textContent = `${data.lineCount} 行`;
      meta.appendChild(linesEl);
    }
    let dimsEl = null;
    if (image) {
      dimsEl = document.createElement('span');
      dimsEl.className = 'file-image-dims';
      dimsEl.hidden = true;
      meta.appendChild(dimsEl);
    }
    if (data.encoding && data.encoding !== 'utf8') {
      const encEl = document.createElement('span');
      encEl.textContent =
        data.encoding === 'gb18030'
          ? 'GB18030'
          : data.encoding === 'utf16le' || data.encoding === 'utf16be'
            ? 'UTF-16'
            : data.encoding;
      meta.appendChild(encEl);
    }
    if (data.eol === 'crlf') {
      const eolEl = document.createElement('span');
      eolEl.textContent = 'CRLF';
      meta.appendChild(eolEl);
    }
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = image ? imageFormatLabel(image.mime) : data.binary ? '二进制' : languageLabel(data.language);
    meta.appendChild(tag);
    head.appendChild(meta);
    article.appendChild(head);

    if (!data.binary && data.truncated) {
      const parts = [];
      if (data.truncatedBytes) parts.push(`仅显示前 256 KB`);
      if (data.truncatedLines) parts.push(`仅显示前 ${MAX_LINES_HINT} 行`);
      const notice = document.createElement('p');
      notice.className = 'notice';
      notice.setAttribute('role', 'status');
      notice.textContent = `文件较大，${parts.join('，')}。`;
      article.appendChild(notice);
    }
    if (state.file && state.file.notice) {
      const notice = document.createElement('p');
      notice.className = 'notice notice-success';
      notice.setAttribute('role', 'status');
      notice.textContent = state.file.notice;
      article.appendChild(notice);
    }

    if (data.previewHtml && state.htmlPreviewPath === data.path) {
      article.appendChild(buildHtmlPreview(data));
      container.appendChild(article);
      return;
    }

    /* 修改备注：2026-12-24，Mavis，Markdown 渲染预览：处于预览状态时整文件视图切换为渲染文档 */
    if (state.mdPreviewPath === data.path && data.language === 'markdown' && !data.binary) {
      article.appendChild(buildMarkdownPreview(data));
      container.appendChild(article);
      return;
    }

    if (image) {
      article.appendChild(buildImagePreview(data, image, dimsEl));
      container.appendChild(article);
      return;
    }

    /* 修改备注：2026-12-20，Mavis，PDF/DOCX 在工作区只读预览 */
    const documentInfo = data.document && typeof data.document === 'object' ? data.document : null;
    if (documentInfo) {
      article.appendChild(buildDocumentPreview(data, documentInfo));
      container.appendChild(article);
      return;
    }

    if (data.binary) {
      const box = document.createElement('div');
      box.className = 'file-binary';
      const title = document.createElement('h2');
      title.textContent = '二进制文件';
      const text = document.createElement('p');
      text.textContent = '该文件不是文本内容，暂不支持预览。';
      box.appendChild(title);
      box.appendChild(text);
      article.appendChild(box);
      container.appendChild(article);
      return;
    }

    const isEditing = !!(state.editor && state.editor.active && state.editor.path === data.path);
    const tools = document.createElement('div');
    tools.className = 'file-tools';
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', isEditing ? '编辑文件操作' : '文件操作');
    if (isEditing) {
      const label = document.createElement('span');
      label.className = 'file-tools-label';
      label.textContent = '编辑';
      tools.appendChild(label);
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-primary';
      saveBtn.textContent = '保存';
      saveBtn.title = '保存到磁盘（Ctrl/⌘ + S）';
      saveBtn.addEventListener('click', () => {
        void saveEditedFile();
      });
      tools.appendChild(saveBtn);
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn';
      cancelBtn.textContent = state.editor.confirmCancel ? '放弃修改' : '取消';
      cancelBtn.title = '退出编辑（Esc）';
      cancelBtn.addEventListener('click', () => handleCancelEdit());
      tools.appendChild(cancelBtn);
      const ghostBtn = document.createElement('button');
      ghostBtn.type = 'button';
      ghostBtn.className = 'btn';
      ghostBtn.textContent = '还原';
      ghostBtn.title = '撤销尚未保存的修改';
      ghostBtn.addEventListener('click', () => {
        if (!state.editor || state.editor.saving) return;
        state.editor.draft = state.editor.original;
        state.editor.dirty = false;
        state.editor.confirmCancel = false;
        renderViewer();
        focusEditor();
      });
      tools.appendChild(ghostBtn);
      appendRunBatButton(tools, data, true);
      appendRunShellButton(tools, data, true);
      const status = document.createElement('span');
      status.className = 'editor-status';
      status.setAttribute('role', 'status');
      tools.appendChild(status);
      const spacer = document.createElement('span');
      spacer.className = 'file-tools-spacer';
      tools.appendChild(spacer);
      const hint = document.createElement('span');
      hint.className = 'editor-hint';
      hint.textContent = 'Ctrl/⌘+S 保存 · Esc 取消';
      tools.appendChild(hint);
      state.editorUi = { ...(state.editorUi || {}), save: saveBtn, cancel: cancelBtn, ghost: ghostBtn, status };
    } else {
      appendRunBatButton(tools, data, false);
      appendRunShellButton(tools, data, false);
      const blockReason = describeEditBlock(data);
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn';
      editBtn.textContent = '编辑';
      editBtn.disabled = !!blockReason;
      editBtn.title = blockReason || '直接编辑并保存该文件';
      editBtn.addEventListener('click', () => startEditing(data));
      tools.appendChild(editBtn);
      /* 修改备注：2026-12-24，Mavis，非编辑态下 .md 文件显示「预览Markdown」与导出 PDF / Word 按钮 */
      appendMarkdownPreviewButton(tools, data);
      appendMarkdownExportButtons(tools, data);
      /* 修改备注：2026-12-19，Mavis，SQL 文件显示「显示ER图」按钮 */
      appendErDiagramButton(tools, data);
      /* 修改备注：2026-12-19，Mavis，程序文件显示「一键加注释」按钮 */
      appendCodeCommentButton(tools, data);
      const sep = document.createElement('span');
      sep.className = 'file-tools-sep';
      sep.setAttribute('aria-hidden', 'true');
      tools.appendChild(sep);
      appendAiPresetButtons(
        tools,
        [
          { action: 'explain', label: '解释' },
          { action: 'review', label: '审查' },
          { action: 'tests', label: '生成测试' },
        ],
        'AI',
        (spec) => `让 AI ${spec.label}当前文件或选中代码`,
      );
      /* 修改备注：2026-12-24 18:30，Mavis，在「生成测试」按钮之后新增「调用流」按钮 */
      appendCallFlowButton(tools, data);
      appendAiPanelButton(tools);
    }
    article.appendChild(tools);
    /* 修改备注：2026-12-24 18:30，Mavis，调用流打开时在文件工具条下方插入可拖动调用关系面板 */
    if (!isEditing && state.callFlow.open && state.callFlow.path === data.path) {
      article.appendChild(buildCallFlowPanel(data));
    }

    if (isEditing) {
      const editorArea = buildEditorArea(data);
      article.appendChild(editorArea.banner);
      article.appendChild(editorArea.wrap);
      if (state.editorUi) {
        state.editorUi.banner = editorArea.banner;
        state.editorUi.textarea = editorArea.textarea;
        state.editorUi.gutter = editorArea.gutter;
      }
      container.appendChild(article);
      refreshEditorUi();
      renderEditorBanner();
      const ta = editorArea.textarea;
      requestAnimationFrame(() => {
        ta.focus();
        editorArea.gutter.scrollTop = ta.scrollTop;
      });
      return;
    }

    const selectionBar = document.createElement('div');
    selectionBar.className = 'selection-bar';
    selectionBar.id = 'selection-bar';
    selectionBar.hidden = true;
    const selectionInfo = document.createElement('span');
    selectionInfo.className = 'selection-info';
    selectionBar.appendChild(selectionInfo);
    const selectionExplain = document.createElement('button');
    selectionExplain.type = 'button';
    selectionExplain.className = 'btn';
    selectionExplain.textContent = '解释选中';
    selectionExplain.addEventListener('mousedown', (event) => event.preventDefault());
    selectionExplain.addEventListener('click', () => runAiPreset('explain'));
    selectionBar.appendChild(selectionExplain);
    const selectionReview = document.createElement('button');
    selectionReview.type = 'button';
    selectionReview.className = 'btn';
    selectionReview.textContent = '审查选中';
    selectionReview.addEventListener('mousedown', (event) => event.preventDefault());
    selectionReview.addEventListener('click', () => runAiPreset('review'));
    selectionBar.appendChild(selectionReview);
    const selectionQuote = document.createElement('button');
    selectionQuote.type = 'button';
    selectionQuote.className = 'btn';
    selectionQuote.textContent = '引用提问';
    selectionQuote.addEventListener('mousedown', (event) => event.preventDefault());
    selectionQuote.addEventListener('click', () => {
      openAiPanel();
      setAiNote('已引用选中行，输入问题后发送。');
      els.aiInput.focus();
    });
    selectionBar.appendChild(selectionQuote);
    const selectionSpacer = document.createElement('span');
    selectionSpacer.className = 'selection-bar-spacer';
    selectionBar.appendChild(selectionSpacer);
    const selectionClear = document.createElement('button');
    selectionClear.type = 'button';
    selectionClear.className = 'btn';
    selectionClear.textContent = '清除选择';
    selectionClear.addEventListener('mousedown', (event) => event.preventDefault());
    selectionClear.addEventListener('click', () => {
      state.selection = null;
      const selection = window.getSelection();
      if (selection) selection.removeAllRanges();
      updateSelectionUi();
    });
    selectionBar.appendChild(selectionClear);
    article.appendChild(selectionBar);
    article.appendChild(buildOutlinePanel(data));

    const wrap = document.createElement('div');
    wrap.className = 'code-wrap';
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', `${data.path} 文件内容`);

    const gutter = document.createElement('div');
    gutter.className = 'gutter';
    gutter.setAttribute('aria-hidden', 'true');
    const lines = String(data.content || '').split('\n');
    const numbers = [];
    for (let i = 1; i <= lines.length; i += 1) numbers.push(String(i));
    gutter.textContent = numbers.join('\n');

    const pre = document.createElement('pre');
    pre.className = 'code';
    const code = document.createElement('code');
    code.innerHTML = highlightCode(String(data.content || ''), data.language);
    pre.appendChild(code);

    wrap.appendChild(gutter);
    wrap.appendChild(pre);

    const targetLine =
      Number.isInteger(targetLineHint) && targetLineHint > 0 && targetLineHint <= lines.length ? targetLineHint : null;
    if (targetLine) {
      const highlight = document.createElement('div');
      highlight.className = 'code-line-highlight';
      highlight.style.top = `${12 + (targetLine - 1) * 20}px`;
      wrap.appendChild(highlight);
    }

    article.appendChild(wrap);
    container.appendChild(article);
    updateSelectionUi();
    if (targetLine) {
      requestAnimationFrame(() => {
        wrap.scrollTop = Math.max(0, (targetLine - 4) * 20);
      });
    }
  }

  /**
   * 构建文档预览区域（PDF 用 iframe 原生渲染，DOCX 用服务端解析出的 HTML 片段）。
   * @param {object} data 文件响应
   * @param {{ kind: string, tooLarge: boolean, url: string }} documentInfo 文档信息
   * @returns {HTMLElement} 预览容器
   */
  function buildDocumentPreview(data, documentInfo) {
    const box = document.createElement('div');
    box.className = 'file-document';
    if (documentInfo.tooLarge) {
      const notice = document.createElement('div');
      notice.className = 'file-binary';
      const title = document.createElement('h2');
      title.textContent = '文件过大';
      const text = document.createElement('p');
      text.textContent = '该文件超过 20 MB 预览上限，未加载内容。';
      notice.append(title, text);
      box.appendChild(notice);
      return box;
    }
    if (documentInfo.kind === 'pdf') {
      const frame = document.createElement('iframe');
      frame.className = 'file-document-frame';
      frame.src = documentInfo.url;
      frame.title = `预览 ${data.name}`;
      frame.setAttribute('loading', 'lazy');
      box.appendChild(frame);
      return box;
    }
    const content = document.createElement('div');
    content.className = 'file-document-content';
    content.textContent = '正在解析文档…';
    box.appendChild(content);
    void (async () => {
      try {
        const response = await fetch(documentInfo.url, { cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok) throw new Error(`http_${response.status}`);
        const result = await response.json();
        /* 内容来自服务端 escapeHtml 转义后的片段，只用 text 节点承载，避免注入 */
        const fragment = document.createElement('div');
        fragment.innerHTML = result.html || '';
        content.replaceChildren(fragment);
      } catch (error) {
        content.textContent = describeError(error);
      }
    })();
    return box;
  }

  /**
   * 构建图片预览区域（自适应/原始大小切换、尺寸回填与加载失败提示）。
   * @param {object} data 文件响应
   * @param {{ mime: string, tooLarge: boolean, url: string }} image 图片信息
   * @param {HTMLElement | null} dimsEl 头部用于显示图片尺寸的元素
   * @returns {HTMLElement} 预览容器
   */
  function buildImagePreview(data, image, dimsEl) {
    if (image.tooLarge) {
      const blocked = document.createElement('div');
      blocked.className = 'file-binary';
      const title = document.createElement('h2');
      title.textContent = '图片过大';
      const text = document.createElement('p');
      text.textContent = `图片大小 ${formatSize(data.size)}，超过 20 MB 预览上限，暂不支持预览。`;
      blocked.appendChild(title);
      blocked.appendChild(text);
      return blocked;
    }

    const box = document.createElement('div');
    box.className = 'file-image';
    const stage = document.createElement('div');
    stage.className = 'image-stage';
    stage.setAttribute('role', 'region');
    stage.setAttribute('aria-label', `${data.path} 图片预览`);
    stage.title = '点击图片切换适应窗口 / 原始大小';

    const caption = document.createElement('div');
    caption.className = 'image-caption';
    caption.textContent = '图片加载中…';

    const img = document.createElement('img');
    img.className = 'image-preview';
    img.alt = data.name;
    img.decoding = 'async';
    let loaded = false;
    img.addEventListener('load', () => {
      loaded = true;
      const dims = `${img.naturalWidth} × ${img.naturalHeight}`;
      if (dimsEl) {
        dimsEl.textContent = dims;
        dimsEl.hidden = false;
      }
      caption.textContent = `${dims} · 点击图片切换适应窗口 / 原始大小`;
    });
    img.addEventListener('error', () => {
      stage.classList.add('image-failed');
      stage.title = '';
      stage.replaceChildren();
      const errorBox = document.createElement('div');
      errorBox.className = 'image-error';
      const title = document.createElement('h2');
      title.textContent = '无法显示图片';
      const text = document.createElement('p');
      text.textContent = '图片数据可能已损坏，或当前浏览器不支持该图片格式。';
      errorBox.appendChild(title);
      errorBox.appendChild(text);
      stage.appendChild(errorBox);
      caption.textContent = '图片加载失败';
    });
    stage.addEventListener('click', () => {
      if (!loaded) return;
      const actual = stage.classList.toggle('is-actual');
      stage.title = actual ? '点击恢复适应窗口' : '点击图片切换适应窗口 / 原始大小';
    });
    img.src = image.url;
    stage.appendChild(img);
    box.appendChild(stage);
    box.appendChild(caption);
    return box;
  }

  /**
   * 构造 HTML 预览地址（按路径段编码，保留相对资源解析所需的目录结构）。
   * @param {string} path 相对文件路径
   * @returns {string} 预览 URL
   */
  function htmlPreviewUrl(path) {
    const encoded = String(path || '')
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return `/preview/${encoded}`;
  }

  /**
   * 同步顶部「预览HTML」按钮的显隐与文案（仅当前文件为 HTML 时显示）。
   */
  function syncHtmlPreviewButton() {
    const btn = els.btnPreviewHtml;
    if (!btn) return;
    if (state.viewMode !== 'file' || (state.editor && state.editor.active)) {
      btn.hidden = true;
      return;
    }
    const file = state.file;
    const canPreview = !!(file && file.status === 'ready' && file.data && file.data.previewHtml);
    if (!canPreview) {
      btn.hidden = true;
      btn.disabled = true;
      btn.textContent = '预览HTML';
      btn.title = '预览渲染后的 HTML';
      return;
    }
    const active = state.htmlPreviewPath === file.path;
    btn.hidden = false;
    btn.disabled = false;
    btn.textContent = active ? '退出预览' : '预览HTML';
    btn.title = active ? '退出预览并返回 HTML 源码' : '在隔离沙箱中预览 HTML 渲染结果';
  }

  /**
   * 切换当前 HTML 文件的预览视图。
   */
  function toggleHtmlPreview() {
    const file = state.file;
    if (state.viewMode !== 'file' || !file || file.status !== 'ready' || !file.data || !file.data.previewHtml) {
      return;
    }
    state.htmlPreviewPath = state.htmlPreviewPath === file.path ? null : file.path;
    renderViewer();
  }

  /** HTML 预览：内联资源时的限制与沙箱文档 CSP。 */
  const PREVIEW_MAX_HTML_DEPTH = 2;
  const PREVIEW_MAX_CSS_DEPTH = 4;
  const PREVIEW_MAX_ASSETS = 200;
  const PREVIEW_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
  const PREVIEW_INLINE_CSP =
    "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob: https: http:; " +
    "style-src 'unsafe-inline' data: blob: https: http:; img-src data: blob: https: http:; " +
    "font-src data: blob: https: http:; media-src data: blob: https: http:; " +
    "frame-src data: blob: https: http:; connect-src 'none'; form-action 'none'; " +
    "object-src 'none'; base-uri 'none'";
  const PREVIEW_BASE_NOTICE =
    'HTML 预览在隔离沙箱中运行：本地相对资源已自动内联，脚本可执行，外部 CDN 资源仍可加载；已禁用网络请求与表单提交，无法访问编辑器接口。';
  /** 预览构建序号：避免切换文件或退出预览后旧的异步构建结果继续写入。 */
  let htmlPreviewSeq = 0;

  /**
   * 判断资源引用是否为外部地址或特殊协议（不参与本地内联）。
   * @param {string} ref 引用值
   * @returns {boolean} 是否保持原样
   */
  function isPreviewSpecialRef(ref) {
    const value = String(ref || '').trim();
    if (!value || value.startsWith('#')) return true;
    if (value.startsWith('//')) return true;
    return /^[a-z][a-z0-9+.\-]*:/i.test(value);
  }

  /**
   * 取项目相对路径的目录部分（POSIX 分隔符）。
   * @param {string} path 路径
   * @returns {string} 目录路径
   */
  function previewDirname(path) {
    const index = String(path || '').lastIndexOf('/');
    return index < 0 ? '' : path.slice(0, index);
  }

  /**
   * 把页面里的本地相对引用解析为项目相对路径；外部地址返回 null。
   * @param {string} ref 引用值
   * @param {string} baseDir 当前文件所在目录（项目相对路径）
   * @returns {string|null} 项目相对路径
   */
  function resolvePreviewRef(ref, baseDir) {
    if (isPreviewSpecialRef(ref)) return null;
    const value = String(ref || '').trim();
    let clean = value.split('#')[0].split('?')[0].trim();
    if (!clean) return null;
    try {
      clean = decodeURIComponent(clean);
    } catch (error) {
      /* 保留原值继续解析 */
    }
    const base = baseDir ? `/${baseDir.replace(/^\/+|\/+$/g, '')}/` : '/';
    let resolved;
    try {
      resolved = new URL(clean.startsWith('/') ? clean : base + clean, 'http://preview.local');
    } catch (error) {
      return null;
    }
    return resolved.pathname
      .split('/')
      .filter(Boolean)
      .map((segment) => {
        try {
          return decodeURIComponent(segment);
        } catch (error) {
          return segment;
        }
      })
      .join('/');
  }

  /**
   * Uint8Array 转 Base64。
   * @param {Uint8Array} bytes 字节
   * @returns {string} Base64 文本
   */
  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  /**
   * 文本按指定 MIME 转为 data: URL。
   * @param {string} text 文本
   * @param {string} mime MIME
   * @returns {string} data: URL
   */
  function textToDataUrl(text, mime) {
    return `data:${mime};base64,${bytesToBase64(new TextEncoder().encode(text))}`;
  }

  /**
   * 字节按指定 MIME 转为 data: URL。
   * @param {Uint8Array} bytes 字节
   * @param {string} mime MIME
   * @returns {string} data: URL
   */
  function bytesToDataUrl(bytes, mime) {
    return `data:${mime || 'application/octet-stream'};base64,${bytesToBase64(bytes)}`;
  }

  /**
   * 创建一次预览构建的上下文（缓存已抓取的资源并统计数量/体积）。
   * @returns {object} 预览构建上下文
   */
  function createPreviewContext() {
    return { cache: new Map(), assets: 0, bytes: 0, failures: 0 };
  }

  /**
   * 通过同源 /preview/ 路由抓取本地资源（仅主框架请求携带宿主凭据）。
   * @param {string} path 项目相对路径
   * @param {object} ctx 预览构建上下文
   * @returns {Promise<{bytes: Uint8Array, type: string}>} 资源内容
   */
  async function fetchPreviewAsset(path, ctx) {
    if (ctx.cache.has(path)) return ctx.cache.get(path);
    const pending = (async () => {
      const response = await fetch(htmlPreviewUrl(path), { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (ctx.assets + 1 > PREVIEW_MAX_ASSETS) throw new Error('资源数量超限');
      if (ctx.bytes + bytes.length > PREVIEW_MAX_TOTAL_BYTES) throw new Error('资源体积超限');
      ctx.assets += 1;
      ctx.bytes += bytes.length;
      return { bytes, type: response.headers.get('content-type') || 'application/octet-stream' };
    })();
    ctx.cache.set(path, pending);
    return pending;
  }

  /**
   * 抓取并重写 CSS 文件，返回 data: URL。
   * @param {string} path CSS 文件路径
   * @param {object} ctx 预览构建上下文
   * @param {number} depth 嵌套深度
   * @returns {Promise<string>} data: URL
   */
  async function buildCssDataUrl(path, ctx, depth = 0) {
    const asset = await fetchPreviewAsset(path, ctx);
    const text = new TextDecoder('utf-8').decode(asset.bytes);
    const rewritten = await rewriteCssText(text, previewDirname(path), ctx, depth);
    return textToDataUrl(rewritten, 'text/css');
  }

  /**
   * 重写 CSS 文本：@import 与 url(...) 中的本地相对资源改为内联 data: URL。
   * @param {string} cssText CSS 文本
   * @param {string} baseDir 相对资源基准目录
   * @param {object} ctx 预览构建上下文
   * @param {number} depth 嵌套深度
   * @returns {Promise<string>} 重写后的 CSS 文本
   */
  async function rewriteCssText(cssText, baseDir, ctx, depth = 0) {
    const text = String(cssText || '');
    if (depth > PREVIEW_MAX_CSS_DEPTH) return text;

    let afterImport = '';
    let last = 0;
    const importRe = /@import\s+(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^)']+))\s*\)|"([^"]+)"|'([^']+)')\s*([^;]*);/gi;
    let match;
    while ((match = importRe.exec(text)) !== null) {
      const ref = (match[1] || match[2] || match[3] || match[4] || match[5] || '').trim();
      const rest = (match[6] || '').trim();
      let replacement = match[0];
      if (!isPreviewSpecialRef(ref)) {
        const targetPath = resolvePreviewRef(ref, baseDir);
        if (targetPath) {
          try {
            const dataUrl = await buildCssDataUrl(targetPath, ctx, depth + 1);
            replacement = `@import url("${dataUrl}")${rest ? ` ${rest}` : ''};`;
          } catch (error) {
            ctx.failures += 1;
            replacement = '';
          }
        }
      }
      afterImport += text.slice(last, match.index) + replacement;
      last = match.index + match[0].length;
    }
    afterImport += text.slice(last);

    let output = '';
    last = 0;
    const urlRe = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)/gi;
    while ((match = urlRe.exec(afterImport)) !== null) {
      const ref = (match[1] ?? match[2] ?? match[3] ?? '').trim();
      let replacement = match[0];
      if (ref && !isPreviewSpecialRef(ref)) {
        const targetPath = resolvePreviewRef(ref, baseDir);
        if (targetPath) {
          try {
            const asset = await fetchPreviewAsset(targetPath, ctx);
            replacement = `url("${bytesToDataUrl(asset.bytes, asset.type)}")`;
          } catch (error) {
            ctx.failures += 1;
            replacement = 'url("")';
          }
        }
      }
      output += afterImport.slice(last, match.index) + replacement;
      last = match.index + match[0].length;
    }
    output += afterImport.slice(last);
    return output;
  }

  /**
   * 把本地引用转为 data: URL；外部引用返回 null（保持原样），加载失败返回空串。
   * @param {string} ref 资源引用
   * @param {string} baseDir 基准目录
   * @param {object} ctx 预览构建上下文
   * @returns {Promise<string|null>} data: URL / null / ''
   */
  async function resolveLocalAssetUrl(ref, baseDir, ctx) {
    if (isPreviewSpecialRef(ref)) return null;
    const targetPath = resolvePreviewRef(ref, baseDir);
    if (!targetPath) return null;
    try {
      const asset = await fetchPreviewAsset(targetPath, ctx);
      return bytesToDataUrl(asset.bytes, asset.type);
    } catch (error) {
      ctx.failures += 1;
      return '';
    }
  }

  /**
   * 解码 HTML 字节：按 BOM / <meta charset> 选择解码器，兼容 GBK 等编码页面。
   * @param {Uint8Array} bytes HTML 字节
   * @returns {string} HTML 文本
   */
  function decodePreviewHtml(bytes) {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      return new TextDecoder('utf-8').decode(bytes.subarray(3));
    }
    let head = '';
    const limit = Math.min(bytes.length, 2048);
    for (let i = 0; i < limit; i += 1) head += String.fromCharCode(bytes[i]);
    const match = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_\-]+)/i);
    const label = match ? match[1].toLowerCase() : 'utf-8';
    try {
      return new TextDecoder(label).decode(bytes);
    } catch (error) {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }

  /**
   * 抓取 HTML 并把本地相对资源（样式、脚本、图片、字体、嵌套页面等）内联，生成可交给沙箱 srcdoc 的完整文档。
   * @param {string} htmlPath HTML 文件的项目相对路径
   * @param {object} ctx 预览构建上下文
   * @param {number} depth 嵌套深度
   * @returns {Promise<{html: string}>} 内联后的 HTML
   */
  async function buildInlinedHtmlDocument(htmlPath, ctx, depth = 0) {
    const response = await fetch(htmlPreviewUrl(htmlPath), { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const doc = new DOMParser().parseFromString(decodePreviewHtml(bytes), 'text/html');
    const baseDir = previewDirname(htmlPath);

    // 移除会干扰内联文档解析/加载的 meta 与 base：srcdoc 已按 Unicode 传入，无需 charset 声明。
    for (const meta of Array.from(doc.querySelectorAll('meta'))) {
      if (meta.hasAttribute('charset')) {
        meta.remove();
        continue;
      }
      const equiv = (meta.getAttribute('http-equiv') || '').trim().toLowerCase();
      if (equiv === 'content-type' || equiv === 'content-security-policy' || equiv === 'refresh') meta.remove();
    }
    for (const base of Array.from(doc.querySelectorAll('base'))) base.remove();

    // 注入沙箱文档 CSP（默认禁止所有加载，按需放开内联、data:/blob: 与外部 http(s) 资源，禁用网络请求与表单提交）。
    const head = doc.head || doc.documentElement;
    const cspMeta = doc.createElement('meta');
    cspMeta.setAttribute('http-equiv', 'Content-Security-Policy');
    cspMeta.setAttribute('content', PREVIEW_INLINE_CSP);
    head.insertBefore(cspMeta, head.firstChild);

    // 样式表与图标链接
    for (const link of Array.from(doc.querySelectorAll('link[href]'))) {
      const rel = (link.getAttribute('rel') || '').toLowerCase().split(/\s+/).filter(Boolean);
      const href = link.getAttribute('href') || '';
      if (isPreviewSpecialRef(href)) continue;
      const targetPath = resolvePreviewRef(href, baseDir);
      if (!targetPath) continue;
      if (rel.includes('stylesheet')) {
        try {
          const dataUrl = await buildCssDataUrl(targetPath, ctx, 0);
          link.setAttribute('href', dataUrl);
          link.removeAttribute('integrity');
          link.removeAttribute('crossorigin');
        } catch (error) {
          ctx.failures += 1;
          link.remove();
        }
      } else if (rel.some((item) => item === 'icon' || item === 'shortcut' || item === 'apple-touch-icon')) {
        const dataUrl = await resolveLocalAssetUrl(href, baseDir, ctx);
        if (dataUrl) link.setAttribute('href', dataUrl);
        else link.remove();
      }
    }

    // 外部脚本内联为 data: URL（保留 type/async/defer 等属性）
    for (const script of Array.from(doc.querySelectorAll('script[src]'))) {
      const src = script.getAttribute('src') || '';
      if (isPreviewSpecialRef(src)) continue;
      const dataUrl = await resolveLocalAssetUrl(src, baseDir, ctx);
      if (dataUrl) {
        script.setAttribute('src', dataUrl);
        script.removeAttribute('integrity');
        script.removeAttribute('crossorigin');
      } else {
        script.remove();
      }
    }

    // 图片、音视频、内嵌对象等媒体资源
    const mediaAttrs = [
      ['img[src]', 'src'],
      ['input[src]', 'src'],
      ['source[src]', 'src'],
      ['video[src]', 'src'],
      ['video[poster]', 'poster'],
      ['audio[src]', 'src'],
      ['track[src]', 'src'],
      ['embed[src]', 'src'],
      ['object[data]', 'data'],
    ];
    for (const [selector, attr] of mediaAttrs) {
      for (const el of Array.from(doc.querySelectorAll(selector))) {
        const ref = el.getAttribute(attr) || '';
        if (isPreviewSpecialRef(ref)) continue;
        const dataUrl = await resolveLocalAssetUrl(ref, baseDir, ctx);
        if (dataUrl) el.setAttribute(attr, dataUrl);
        else el.removeAttribute(attr);
      }
    }

    // srcset：data: URL 在 srcset 里易被逗号解析破坏，图片取首个候选为主图，<source> 本地候选移除后回退到 <img>。
    for (const img of Array.from(doc.querySelectorAll('img[srcset]'))) {
      const srcset = img.getAttribute('srcset') || '';
      if (!img.hasAttribute('src')) {
        const first = srcset.split(',')[0].trim().split(/\s+/)[0];
        if (first) {
          if (isPreviewSpecialRef(first)) img.setAttribute('src', first);
          else {
            const dataUrl = await resolveLocalAssetUrl(first, baseDir, ctx);
            if (dataUrl) img.setAttribute('src', dataUrl);
          }
        }
      }
      img.removeAttribute('srcset');
    }
    for (const source of Array.from(doc.querySelectorAll('picture source[srcset], video source[srcset], audio source[srcset]'))) {
      const srcset = source.getAttribute('srcset') || '';
      const hasLocal = srcset
        .split(',')
        .map((item) => item.trim().split(/\s+/)[0])
        .some((ref) => ref && !isPreviewSpecialRef(ref));
      if (hasLocal) source.remove();
    }

    // <style> 块与 style 属性里的 url() / @import
    for (const styleEl of Array.from(doc.querySelectorAll('style'))) {
      if (styleEl.textContent && /url\(|@import/i.test(styleEl.textContent)) {
        styleEl.textContent = await rewriteCssText(styleEl.textContent, baseDir, ctx, 0);
      }
    }
    for (const el of Array.from(doc.querySelectorAll('[style]'))) {
      const inlineStyle = el.getAttribute('style') || '';
      if (/url\(/i.test(inlineStyle)) {
        el.setAttribute('style', await rewriteCssText(inlineStyle, baseDir, ctx, 0));
      }
    }

    // 嵌套的本地 HTML iframe 递归内联为 srcdoc
    for (const frameEl of Array.from(doc.querySelectorAll('iframe[src]'))) {
      const src = frameEl.getAttribute('src') || '';
      if (isPreviewSpecialRef(src)) continue;
      const targetPath = resolvePreviewRef(src, baseDir);
      if (!targetPath || !/\.html?$/i.test(targetPath) || depth >= PREVIEW_MAX_HTML_DEPTH || targetPath === htmlPath) {
        frameEl.removeAttribute('src');
        continue;
      }
      try {
        const inner = await buildInlinedHtmlDocument(targetPath, ctx, depth + 1);
        frameEl.setAttribute('srcdoc', inner.html);
        frameEl.removeAttribute('src');
      } catch (error) {
        ctx.failures += 1;
        frameEl.removeAttribute('src');
      }
    }

    // 拦截相对链接跳转，避免预览 iframe 被导航到受限地址后变空白。
    const guard = doc.createElement('script');
    guard.textContent =
      "(function(){function show(h){var d=document.createElement('div');d.textContent='预览中已禁用页面内跳转：'+h;d.style.cssText='position:fixed;left:12px;bottom:12px;z-index:2147483647;padding:8px 12px;border-radius:8px;background:rgba(15,23,42,.92);color:#fff;font:12px/1.5 sans-serif;max-width:80%;';document.body.appendChild(d);setTimeout(function(){d.remove();},2600);}document.addEventListener('click',function(e){var t=e.target;var a=t&&t.closest?t.closest('a[href]'):null;if(!a)return;var h=a.getAttribute('href')||'';if(!h||h.charAt(0)==='#'||/^(?:https?:|mailto:|tel:|javascript:)/i.test(h))return;e.preventDefault();show(h);},true);})();";
    (doc.body || doc.documentElement).appendChild(guard);

    const doctype = doc.doctype ? '<!DOCTYPE html>\n' : '';
    return { html: doctype + doc.documentElement.outerHTML };
  }

  /**
   * 构建 HTML 预览区域（沙箱 iframe + 预览工具条）。
   * 说明：宿主只为位于 Mini App 源的框架请求注入回环凭据，opaque-origin 的沙箱 iframe 直接请求
   * /preview/ 会被 401；因此由主页面抓取 HTML 与相对资源并内联为 srcdoc，再交给不含
   * allow-same-origin 的沙箱 iframe 渲染，兼顾可用性与隔离性。
   * @param {object} data 文件响应
   * @returns {HTMLElement} 预览容器
   */
  function buildHtmlPreview(data) {
    const wrap = document.createElement('div');
    wrap.className = 'html-preview';

    const tools = document.createElement('div');
    tools.className = 'file-tools';
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', 'HTML 预览操作');
    const label = document.createElement('span');
    label.className = 'file-tools-label';
    label.textContent = 'HTML 预览';
    tools.appendChild(label);
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'btn';
    backBtn.textContent = '返回源码';
    backBtn.title = '退出预览并查看 HTML 源码';
    backBtn.addEventListener('click', () => {
      state.htmlPreviewPath = null;
      renderViewer();
    });
    tools.appendChild(backBtn);
    const spacer = document.createElement('span');
    spacer.className = 'file-tools-spacer';
    tools.appendChild(spacer);
    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'btn';
    reloadBtn.textContent = '重新加载预览';
    reloadBtn.title = '重新读取文件并刷新预览';
    reloadBtn.addEventListener('click', () => {
      renderViewer();
    });
    tools.appendChild(reloadBtn);
    wrap.appendChild(tools);

    const notice = document.createElement('p');
    notice.className = 'notice';
    notice.setAttribute('role', 'status');
    notice.textContent = PREVIEW_BASE_NOTICE;
    wrap.appendChild(notice);

    const stage = document.createElement('div');
    stage.className = 'html-preview-stage';
    const loading = document.createElement('div');
    loading.className = 'html-preview-loading';
    loading.textContent = '正在构建沙箱预览…';
    stage.appendChild(loading);
    wrap.appendChild(stage);

    const seq = (htmlPreviewSeq += 1);
    const ctx = createPreviewContext();
    const isCurrent = () => seq === htmlPreviewSeq && state.htmlPreviewPath === data.path && stage.isConnected;
    buildInlinedHtmlDocument(data.path, ctx, 0)
      .then((result) => {
        if (!isCurrent()) return;
        if (ctx.failures > 0) {
          notice.textContent = `${PREVIEW_BASE_NOTICE}（有 ${ctx.failures} 个本地资源未能加载）`;
        }
        const frame = document.createElement('iframe');
        frame.className = 'html-preview-frame';
        frame.setAttribute('sandbox', 'allow-scripts allow-modals allow-popups');
        frame.setAttribute('referrerpolicy', 'no-referrer');
        frame.title = `${data.path} HTML 预览`;
        frame.srcdoc = result.html;
        loading.remove();
        stage.appendChild(frame);
      })
      .catch((error) => {
        if (!isCurrent()) return;
        loading.classList.add('html-preview-error');
        loading.textContent = `无法构建 HTML 预览：${error && error.message ? error.message : error}`;
      });

    return wrap;
  }

  /**
   * 渲染右侧文件内容区域（含空/加载/错误/二进制状态）。
   */
  function renderViewer() {
    const viewer = els.viewer;
    if (!(state.editor && state.editor.active)) state.editorUi = null;
    viewer.replaceChildren();
    syncHtmlPreviewButton();
    /* 修改备注：2026-12-19，Mavis，项目根目录变化后同步「代码调用层次图」按钮可用状态 */
    syncCallGraphButton();

    if (!state.root) {
      viewer.appendChild(buildRootSetup());
      return;
    }

    if (state.viewMode === 'diff' && state.diff && state.diff.path) {
      renderDiffView(viewer, state.diff);
      return;
    }

    if (state.viewMode === 'compare' && state.compare) {
      renderCompareView(viewer, state.compare);
      return;
    }

    const file = state.file;
    if (!file) {
      viewer.appendChild(
        buildStateView({
          icon: 'emptyFile',
          title: '选择一个文件',
          text: '在左侧目录树中点击文件名，这里会显示它的内容；UTF-8 文本文件可在顶部「权限设置」开启「允许写入项目文件」后编辑，也可在「Git 改动」中查看未提交的差异。',
        }),
      );
      return;
    }

    if (file.status === 'loading') {
      const view = buildStateView({
        spinner: true,
        title: '正在读取文件…',
        text: file.path,
      });
      view.setAttribute('role', 'status');
      viewer.appendChild(view);
      return;
    }

    if (file.status === 'error') {
      const view = buildStateView({
        icon: 'warn',
        isError: true,
        title: '无法显示该文件',
        text: file.message,
        actionLabel: '重试',
        onAction: () => {
          void loadFile(file.path);
        },
      });
      view.setAttribute('role', 'alert');
      viewer.appendChild(view);
      return;
    }

    if (state.erDiagram && state.erDiagram.path === file.path && file.status === 'ready') {
      viewer.appendChild(
        window.MinimaxErDiagram.buildErDiagramView(file.data, state.erDiagram.model, {
          onBack: closeErDiagram,
          onRefresh: refreshErDiagram,
          onError: (error) => {
            window.alert(describeError(error));
          },
        }),
      );
      return;
    }

    renderFileView(viewer, file.data, file.targetLine);
  }

  // ---------- 符号大纲与 import 跳转 ----------

  const SYMBOL_KIND_LABELS = {
    function: '函数',
    class: '类',
    method: '方法',
    interface: '接口',
    type: '类型',
    enum: '枚举',
    heading: '标题',
  };

  /**
   * 构建文件视图中的可折叠「大纲与引用」面板。
   * @param {object} data 文件响应
   * @returns {HTMLDetailsElement} 面板元素
   */
  function buildOutlinePanel(data) {
    const symbols = Array.isArray(data.symbols) ? data.symbols : [];
    const imports = Array.isArray(data.imports) ? data.imports : [];
    const details = document.createElement('details');
    details.className = 'outline-panel';
    details.open = state.outlineOpen !== false;
    details.addEventListener('toggle', () => {
      state.outlineOpen = details.open;
      toggleIcon.title = details.open ? '点击折叠大纲与引用' : '点击展开大纲与引用';
    });

    const summary = document.createElement('summary');
    summary.className = 'outline-summary';
    const toggleIcon = document.createElement('span');
    toggleIcon.className = 'outline-toggle-icon';
    toggleIcon.textContent = '👀';
    toggleIcon.setAttribute('aria-hidden', 'true');
    toggleIcon.title = details.open ? '点击折叠大纲与引用' : '点击展开大纲与引用';
    summary.appendChild(toggleIcon);
    const title = document.createElement('span');
    title.className = 'outline-title';
    title.textContent = '大纲与引用';
    summary.appendChild(title);
    const count = document.createElement('span');
    count.className = 'outline-count';
    count.textContent = `${symbols.length} 个符号 · ${imports.length} 个引用`;
    summary.appendChild(count);
    details.appendChild(summary);

    const body = document.createElement('div');
    body.className = 'outline-body';

    const symbolCol = document.createElement('div');
    symbolCol.className = 'outline-col';
    const symbolHead = document.createElement('div');
    symbolHead.className = 'outline-col-title';
    symbolHead.textContent = `符号（${symbols.length}）`;
    symbolCol.appendChild(symbolHead);
    if (symbols.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'outline-empty';
      empty.textContent = '未识别到符号（当前语言暂不支持或文件中没有定义）。';
      symbolCol.appendChild(empty);
    } else {
      for (const sym of symbols) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'outline-item';
        btn.dataset.line = String(sym.line);
        btn.style.paddingLeft = `${8 + Math.min(3, sym.depth || 0) * 12}px`;
        btn.title = `${sym.name}（第 ${sym.line} 行）`;
        const kind = document.createElement('span');
        kind.className = `outline-kind is-${sym.kind || 'symbol'}`;
        kind.textContent = SYMBOL_KIND_LABELS[sym.kind] || sym.kind || '符号';
        btn.appendChild(kind);
        const nameEl = document.createElement('span');
        nameEl.className = 'outline-name';
        nameEl.textContent = sym.name;
        btn.appendChild(nameEl);
        const lineEl = document.createElement('span');
        lineEl.className = 'outline-line';
        lineEl.textContent = `L${sym.line}`;
        btn.appendChild(lineEl);
        btn.addEventListener('click', () => {
          scrollCodeToLine(sym.line);
        });
        symbolCol.appendChild(btn);
      }
    }
    body.appendChild(symbolCol);

    const importCol = document.createElement('div');
    importCol.className = 'outline-col';
    const importHead = document.createElement('div');
    importHead.className = 'outline-col-title';
    importHead.textContent = `引用 / import（${imports.length}）`;
    importCol.appendChild(importHead);
    if (imports.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'outline-empty';
      empty.textContent = '未识别到 import 或 require 引用。';
      importCol.appendChild(empty);
    } else {
      for (const imp of imports) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = `outline-import${imp.target ? ' is-link' : ''}`;
        row.title = imp.target ? `打开 ${imp.target}` : `${imp.spec}（未在项目内找到对应文件）`;
        if (imp.target) {
          row.addEventListener('click', () => {
            void openSearchHit(imp.target, 1).then(() => renderTree());
          });
        } else {
          row.disabled = true;
        }
        const specEl = document.createElement('span');
        specEl.className = 'outline-import-spec';
        specEl.textContent = imp.spec;
        row.appendChild(specEl);
        const metaEl = document.createElement('span');
        metaEl.className = 'outline-import-meta';
        metaEl.textContent = imp.target ? `L${imp.line} → ${imp.target}` : `L${imp.line}`;
        row.appendChild(metaEl);
        importCol.appendChild(row);
      }
    }
    body.appendChild(importCol);
    details.appendChild(body);
    return details;
  }

  /**
   * 在代码视图中定位并高亮指定行。
   * @param {number} line 行号（1 起）
   */
  function scrollCodeToLine(line) {
    const wrap = els.viewer.querySelector('.code-wrap');
    if (!wrap) return;
    const target = Math.max(1, Number(line) || 1);
    let highlight = wrap.querySelector('.code-line-highlight');
    if (!highlight) {
      highlight = document.createElement('div');
      highlight.className = 'code-line-highlight';
      wrap.appendChild(highlight);
    }
    highlight.hidden = false;
    highlight.style.top = `${12 + (target - 1) * 20}px`;
    wrap.scrollTop = Math.max(0, (target - 4) * 20);
    if (state.file && state.file.status === 'ready') state.file.targetLine = target;
  }

  // ---------- 文件直接编辑 ----------

  /**
   * 把焦点放回编辑器文本框。
   */
  function focusEditor() {
    const ta = state.editorUi && state.editorUi.textarea;
    if (ta) ta.focus();
  }

  /**
   * 编辑中有未保存修改时阻止切换文件，并在编辑工具条上提示。
   */
  function warnEditorBlocking() {
    const ui = state.editorUi;
    if (!ui) return;
    if (ui.status) {
      ui.status.textContent = '请先保存或取消当前编辑，再切换文件。';
      ui.status.classList.add('is-error');
    }
    focusEditor();
  }

  /**
   * 进入文件编辑模式。
   * @param {object} data 文件响应
   */
  function startEditing(data) {
    if (!state.file || state.file.status !== 'ready') return;
    const reason = describeEditBlock(data);
    if (reason) return;
    state.selection = null;
    state.htmlPreviewPath = null;
    /* 修改备注：2026-12-24，Mavis，进入编辑态时退出 Markdown 渲染预览 */
    state.mdPreviewPath = null;
    if (state.file) state.file.notice = null;
    const normalized = String(data.content || '').replace(/\r\n/g, '\n');
    state.editor = {
      active: true,
      path: data.path,
      draft: normalized,
      original: normalized,
      dirty: false,
      saving: false,
      confirmCancel: false,
      error: null,
      canReload: false,
    };
    state.editorUi = null;
    renderViewer();
    updateAiContextLabel();
  }

  /**
   * 构建编辑器区域（行号 + 文本框）与错误横幅。
   * @param {object} data 文件响应
   * @returns {{ banner: HTMLDivElement, wrap: HTMLDivElement, textarea: HTMLTextAreaElement, gutter: HTMLDivElement }} 元素
   */
  function buildEditorArea(data) {
    const ed = state.editor;
    const banner = document.createElement('div');
    banner.className = 'notice notice-error editor-banner';
    banner.setAttribute('role', 'alert');
    banner.hidden = true;

    const wrap = document.createElement('div');
    wrap.className = 'editor-wrap';

    const gutter = document.createElement('div');
    gutter.className = 'gutter editor-gutter';
    gutter.setAttribute('aria-hidden', 'true');

    const ta = document.createElement('textarea');
    ta.className = 'editor-input';
    ta.spellcheck = false;
    ta.wrap = 'off';
    ta.setAttribute('autocapitalize', 'off');
    ta.setAttribute('autocomplete', 'off');
    ta.setAttribute('aria-label', `${data.path} 编辑内容`);
    ta.value = ed.draft;

    const updateGutter = () => {
      const count = ta.value.split('\n').length;
      if (gutter.dataset.count === String(count)) return;
      gutter.dataset.count = String(count);
      let text = '';
      for (let i = 1; i <= count; i += 1) text += `${i}\n`;
      gutter.textContent = text;
    };
    updateGutter();

    ta.addEventListener('scroll', () => {
      gutter.scrollTop = ta.scrollTop;
    });
    ta.addEventListener('input', () => {
      const editor = state.editor;
      if (!editor || !editor.active) return;
      editor.draft = ta.value;
      editor.dirty = editor.draft !== editor.original;
      if (editor.confirmCancel) editor.confirmCancel = false;
      updateGutter();
      refreshEditorUi();
    });
    ta.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveEditedFile();
        return;
      }
      if (event.key === 'Tab' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        ta.setRangeText('  ', start, end, 'end');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        handleCancelEdit();
      }
    });

    wrap.appendChild(gutter);
    wrap.appendChild(ta);
    return { banner, wrap, textarea: ta, gutter };
  }

  /**
   * 刷新编辑工具条按钮状态与提示文本。
   */
  function refreshEditorUi() {
    const ui = state.editorUi;
    const ed = state.editor;
    if (!ui || !ed || !ed.active) return;
    if (ui.save) ui.save.disabled = !ed.dirty || ed.saving;
    if (ui.ghost) ui.ghost.disabled = !ed.dirty || ed.saving;
    if (ui.cancel) {
      ui.cancel.disabled = ed.saving;
      ui.cancel.textContent = ed.confirmCancel ? '放弃修改' : '取消';
    }
    if (ui.status) {
      ui.status.classList.remove('is-error');
      if (ed.saving) ui.status.textContent = '正在保存…';
      else if (ed.dirty) ui.status.textContent = '有未保存的修改';
      else ui.status.textContent = '未修改';
    }
  }

  /**
   * 渲染或隐藏编辑器错误横幅（支持冲突后重新加载）。
   */
  function renderEditorBanner() {
    const ui = state.editorUi;
    const ed = state.editor;
    if (!ui || !ui.banner) return;
    const banner = ui.banner;
    banner.replaceChildren();
    if (!ed || !ed.error) {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    const text = document.createElement('span');
    text.textContent = ed.error;
    banner.appendChild(text);
    if (ed.canReload) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-small';
      btn.textContent = '重新加载最新内容';
      btn.addEventListener('click', () => {
        const target =
          state.file && state.file.status === 'ready' && state.file.data ? state.file.data.path : null;
        state.editor = null;
        state.editorUi = null;
        if (!target) {
          renderViewer();
          return;
        }
        void loadFile(target);
      });
      banner.appendChild(btn);
    }
  }

  /**
   * 取消编辑（有未保存修改时需要再次点击确认放弃）。
   */
  function handleCancelEdit() {
    const ed = state.editor;
    if (!ed || ed.saving) return;
    if (ed.dirty && !ed.confirmCancel) {
      ed.confirmCancel = true;
      refreshEditorUi();
      return;
    }
    state.editor = null;
    state.editorUi = null;
    renderViewer();
    updateAiContextLabel();
  }

  /**
   * 保存当前编辑的文件（带内容哈希冲突检测）。
   */
  async function saveEditedFile() {
    const ed = state.editor;
    const file = state.file;
    if (!ed || !ed.active || ed.saving || !file || file.status !== 'ready' || ed.dirty === false) return;
    ed.saving = true;
    ed.error = null;
    ed.canReload = false;
    ed.confirmCancel = false;
    refreshEditorUi();
    renderEditorBanner();
    try {
      const updated = await api('/api/file', {
        method: 'POST',
        body: JSON.stringify({ path: file.path, content: ed.draft, contentHash: file.data.contentHash }),
      });
      if (state.editor !== ed) return;
      const now = new Date();
      const stamp = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(
        now.getSeconds(),
      ).padStart(2, '0')}`;
      state.editor = null;
      state.editorUi = null;
      state.selection = null;
      state.file = { status: 'ready', path: file.path, data: updated, targetLine: null, notice: `已保存 · ${stamp}` };
      renderViewer();
      updateAiContextLabel();
      renderTree();
      void loadGitStatus();
    } catch (error) {
      if (state.editor !== ed) return;
      ed.saving = false;
      ed.error = describeSaveError(error);
      ed.canReload = !!(error && error.code === 'conflict');
      refreshEditorUi();
      renderEditorBanner();
    }
  }

  // ---------- 差异解析与渲染 ----------

  /**
   * 解析 unified diff 文本为带行号的展示条目。
   * @param {string} diffText diff 文本
   * @returns {{ type: string, text: string, oldLine: number | null, newLine: number | null }[]} 条目
   */
  function parseUnifiedDiff(diffText) {
    const lines = String(diffText || '').split('\n');
    const entries = [];
    let oldLine = 0;
    let newLine = 0;
    let inHunk = false;
    for (const line of lines) {
      const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
        inHunk = true;
        entries.push({ type: 'hunk', text: line, oldLine: null, newLine: null });
        continue;
      }
      if (!inHunk) {
        entries.push({ type: 'meta', text: line, oldLine: null, newLine: null });
        continue;
      }
      if (line.startsWith('\\')) {
        entries.push({ type: 'meta', text: line, oldLine: null, newLine: null });
        continue;
      }
      if (line.startsWith('+')) {
        entries.push({ type: 'add', text: line.slice(1), oldLine: null, newLine });
        newLine += 1;
        continue;
      }
      if (line.startsWith('-')) {
        entries.push({ type: 'del', text: line.slice(1), oldLine, newLine: null });
        oldLine += 1;
        continue;
      }
      if (line.startsWith(' ')) {
        entries.push({ type: 'ctx', text: line.slice(1), oldLine, newLine });
        oldLine += 1;
        newLine += 1;
        continue;
      }
      entries.push({ type: 'meta', text: line, oldLine: null, newLine: null });
    }
    while (entries.length > 0 && entries[entries.length - 1].type === 'meta' && entries[entries.length - 1].text === '') {
      entries.pop();
    }
    return entries;
  }

  /**
   * 把差异条目渲染为带新旧行号的容器。
   * @param {HTMLElement} container 容器
   * @param {object[]} entries 差异条目
   */
  function renderDiffEntries(container, entries) {
    const fragment = document.createDocumentFragment();
    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = `diff-line is-${entry.type}`;
      const oldNo = document.createElement('span');
      oldNo.className = 'diff-no';
      oldNo.textContent = entry.oldLine != null ? String(entry.oldLine) : '';
      const newNo = document.createElement('span');
      newNo.className = 'diff-no';
      newNo.textContent = entry.newLine != null ? String(entry.newLine) : '';
      const sign = document.createElement('span');
      sign.className = 'diff-sign';
      sign.textContent = entry.type === 'add' ? '+' : entry.type === 'del' ? '-' : ' ';
      const text = document.createElement('span');
      text.className = 'diff-text';
      text.textContent = entry.text;
      row.appendChild(oldNo);
      row.appendChild(newNo);
      row.appendChild(sign);
      row.appendChild(text);
      fragment.appendChild(row);
    }
    container.replaceChildren(fragment);
  }

  /**
   * 创建 diff 模式切换按钮。
   * @param {string} label 按钮文本
   * @param {boolean} active 是否当前模式
   * @param {() => void} onClick 点击回调
   * @returns {HTMLButtonElement} 按钮
   */
  function buildModeButton(label, active, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn${active ? ' is-active' : ''}`;
    btn.textContent = label;
    btn.setAttribute('aria-pressed', String(active));
    btn.addEventListener('click', onClick);
    return btn;
  }

  /**
   * 打开某个 Git 改动条目的差异视图。
   * @param {object} entry Git 状态条目
   */
  async function openGitDiff(entry) {
    if (!entry || !entry.path) return;
    state.selection = null;
    state.compare = null;
    state.htmlPreviewPath = null;
    /* 修改备注：2026-12-24，Mavis，查看 Git diff 时退出 Markdown 渲染预览 */
    state.mdPreviewPath = null;
    state.viewMode = 'diff';
    state.git.selected = entry.path;
    const staged = !!entry.staged && !entry.unstaged && !entry.untracked;
    state.diff = {
      status: 'loading',
      path: entry.path,
      staged,
      untracked: !!entry.untracked,
      entry,
      data: null,
      error: null,
      reason: null,
      seq: state.diff.seq + 1,
    };
    renderTree();
    renderViewer();
    updateAiContextLabel();
    await fetchGitDiff(state.diff.seq);
  }

  /**
   * 请求当前 diff 数据。
   * @param {number} seq 请求序号（用于丢弃过期响应）
   */
  async function fetchGitDiff(seq) {
    const diff = state.diff;
    if (!diff || !diff.path) return;
    const params = new URLSearchParams();
    params.set('path', diff.path);
    if (diff.staged) params.set('staged', '1');
    if (diff.untracked) params.set('untracked', '1');
    try {
      const data = await api(`/api/git/diff?${params.toString()}`);
      if (state.diff.seq !== seq) return;
      if (data.available === false) {
        state.diff = { ...state.diff, status: 'error', data: null, error: null, reason: data.reason || 'not_a_repo' };
      } else {
        state.diff = {
          ...state.diff,
          status: 'ready',
          data,
          error: null,
          reason: null,
          staged: !!data.staged,
          untracked: !!data.untracked,
        };
      }
    } catch (error) {
      if (state.diff.seq !== seq) return;
      state.diff = { ...state.diff, status: 'error', data: null, error: describeError(error), reason: null };
    }
    if (state.viewMode === 'diff') renderViewer();
    updateAiContextLabel();
    renderTree();
  }

  /**
   * 重新加载当前 diff（保留旧内容直到新结果返回）。
   */
  async function reloadGitDiff() {
    const diff = state.diff;
    if (!diff || !diff.path) return;
    const seq = state.diff.seq + 1;
    state.diff = { ...diff, seq, status: state.diff.data ? 'ready' : 'loading', error: null };
    if (state.viewMode === 'diff') renderViewer();
    await fetchGitDiff(seq);
  }

  /**
   * 在「工作区 / 暂存区」差异之间切换。
   * @param {boolean} staged 是否查看暂存区
   */
  async function switchGitDiffMode(staged) {
    const diff = state.diff;
    if (!diff || diff.staged === staged) return;
    const seq = state.diff.seq + 1;
    state.diff = { ...diff, seq, staged, status: 'loading', data: null, error: null, reason: null };
    if (state.viewMode === 'diff') renderViewer();
    updateAiContextLabel();
    await fetchGitDiff(seq);
  }

  /**
   * 渲染 Git 差异视图。
   * @param {HTMLElement} viewer 容器
   * @param {object} diff diff 状态
   */
  function renderDiffView(viewer, diff) {
    const article = document.createElement('article');
    article.className = 'file-view diff-view';

    const head = document.createElement('div');
    head.className = 'file-head';
    const pathEl = document.createElement('div');
    pathEl.className = 'file-path';
    pathEl.textContent = diff.path;
    pathEl.title = diff.path;
    head.appendChild(pathEl);

    const meta = document.createElement('div');
    meta.className = 'file-meta';
    const data = diff.data;
    if (diff.status === 'ready' && data) {
      const add = document.createElement('span');
      add.className = 'diff-stat-add';
      add.textContent = `+${data.additions || 0}`;
      meta.appendChild(add);
      const del = document.createElement('span');
      del.className = 'diff-stat-del';
      del.textContent = `−${data.deletions || 0}`;
      meta.appendChild(del);
    }
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = diff.untracked ? '未跟踪' : diff.staged ? '暂存区改动' : 'Git 改动';
    meta.appendChild(tag);
    head.appendChild(meta);
    article.appendChild(head);

    if (diff.status === 'loading') {
      const note = document.createElement('p');
      note.className = 'notice';
      note.setAttribute('role', 'status');
      note.textContent = '正在读取 Git 差异…';
      article.appendChild(note);
      viewer.appendChild(article);
      return;
    }
    if (diff.status === 'error') {
      const note = document.createElement('p');
      note.className = 'notice notice-error';
      note.setAttribute('role', 'alert');
      note.textContent = diff.reason
        ? GIT_REASON_TEXT[diff.reason] || '无法读取 Git 差异。'
        : diff.error || '无法读取 Git 差异。';
      article.appendChild(note);
      viewer.appendChild(article);
      return;
    }

    const tools = document.createElement('div');
    tools.className = 'file-tools';
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', 'Git 改动操作');
    appendAiPresetButtons(
      tools,
      [
        { action: 'explain', label: '解释改动' },
        { action: 'review', label: '审查改动' },
        { action: 'tests', label: '生成测试' },
      ],
      'AI',
      (spec) => `让 AI ${spec.label}当前文件的 Git 改动`,
    );
    if (diff.entry && diff.entry.staged && diff.entry.unstaged) {
      const modes = document.createElement('span');
      modes.className = 'diff-mode';
      modes.appendChild(buildModeButton('工作区', !diff.staged, () => void switchGitDiffMode(false)));
      modes.appendChild(buildModeButton('暂存区', diff.staged, () => void switchGitDiffMode(true)));
      tools.appendChild(modes);
    }
    const spacer = document.createElement('span');
    spacer.className = 'file-tools-spacer';
    tools.appendChild(spacer);
    const openFileBtn = document.createElement('button');
    openFileBtn.type = 'button';
    openFileBtn.className = 'btn';
    openFileBtn.textContent = '在文件中打开';
    openFileBtn.title = '打开该文件的当前内容';
    openFileBtn.addEventListener('click', () => {
      state.selectedFile = diff.path;
      persistState(false);
      renderTree();
      void loadFile(diff.path);
    });
    tools.appendChild(openFileBtn);
    appendAiPanelButton(tools, false);
    article.appendChild(tools);

    if (data && data.error) {
      const note = document.createElement('p');
      note.className = 'notice notice-error';
      note.setAttribute('role', 'alert');
      note.textContent = '读取 Git 差异失败，请重试。';
      article.appendChild(note);
    } else if (data && data.binary) {
      const note = document.createElement('p');
      note.className = 'notice';
      note.textContent = '二进制文件无法以文本形式显示差异，可在「在文件中打开」查看文件信息。';
      article.appendChild(note);
    } else if (data && data.tooLarge) {
      const note = document.createElement('p');
      note.className = 'notice';
      note.textContent = '差异内容过大，无法显示；请使用「在文件中打开」查看当前内容。';
      article.appendChild(note);
    } else if (data && data.diff && data.diff.trim()) {
      if (data.truncated) {
        const note = document.createElement('p');
        note.className = 'notice';
        note.textContent = '差异内容过长，仅显示前 2000 行。';
        article.appendChild(note);
      }
      const wrap = document.createElement('div');
      wrap.className = 'diff-wrap';
      wrap.tabIndex = 0;
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', `${diff.path} 的 Git 差异`);
      renderDiffEntries(wrap, parseUnifiedDiff(data.diff));
      article.appendChild(wrap);
    } else {
      const note = document.createElement('p');
      note.className = 'notice';
      note.textContent = '没有可显示的差异（可能改动已被撤销，或文件内容与已提交版本一致）。';
      article.appendChild(note);
    }
    viewer.appendChild(article);
  }

  // ---------- 本地修改对比（AI 执行后） ----------

  /**
   * 按行拆分文本，统一换行符并去掉末尾换行产生的空行。
   * @param {string} text 文本
   * @returns {string[]} 行数组
   */
  function splitTextLines(text) {
    const normalized = String(text || '').replace(/\r\n/g, '\n');
    if (normalized === '') return [];
    const lines = normalized.split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  /**
   * 计算修改前后的行级差异操作序列（LCS，超大规模退化为整块替换）。
   * @param {string[]} beforeLines 修改前行
   * @param {string[]} afterLines 修改后行
   * @returns {{ type: 'ctx' | 'add' | 'del', text: string }[]} 操作序列
   */
  function computeDiffOps(beforeLines, afterLines) {
    const n = beforeLines.length;
    const m = afterLines.length;
    let start = 0;
    while (start < n && start < m && beforeLines[start] === afterLines[start]) start += 1;
    let endN = n;
    let endM = m;
    while (endN > start && endM > start && beforeLines[endN - 1] === afterLines[endM - 1]) {
      endN -= 1;
      endM -= 1;
    }
    const ops = [];
    for (let i = 0; i < start; i += 1) ops.push({ type: 'ctx', text: beforeLines[i] });
    const midN = endN - start;
    const midM = endM - start;
    if (midN * midM <= 1000000) {
      const width = midM + 1;
      const dp = new Int32Array((midN + 1) * width);
      for (let i = midN - 1; i >= 0; i -= 1) {
        for (let j = midM - 1; j >= 0; j -= 1) {
          if (beforeLines[start + i] === afterLines[start + j]) {
            dp[i * width + j] = dp[(i + 1) * width + j + 1] + 1;
          } else {
            dp[i * width + j] = Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
          }
        }
      }
      let i = 0;
      let j = 0;
      while (i < midN && j < midM) {
        if (beforeLines[start + i] === afterLines[start + j]) {
          ops.push({ type: 'ctx', text: beforeLines[start + i] });
          i += 1;
          j += 1;
        } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
          ops.push({ type: 'del', text: beforeLines[start + i] });
          i += 1;
        } else {
          ops.push({ type: 'add', text: afterLines[start + j] });
          j += 1;
        }
      }
      while (i < midN) {
        ops.push({ type: 'del', text: beforeLines[start + i] });
        i += 1;
      }
      while (j < midM) {
        ops.push({ type: 'add', text: afterLines[start + j] });
        j += 1;
      }
    } else {
      for (let i = start; i < endN; i += 1) ops.push({ type: 'del', text: beforeLines[i] });
      for (let j = start; j < endM; j += 1) ops.push({ type: 'add', text: afterLines[j] });
    }
    for (let i = endN; i < n; i += 1) ops.push({ type: 'ctx', text: beforeLines[i] });
    return ops;
  }

  /**
   * 由行差异生成带上下文（上下各 3 行）的 hunks 条目与统一 diff 文本。
   * @param {string[]} beforeLines 修改前行
   * @param {string[]} afterLines 修改后行
   * @returns {{ entries: object[], additions: number, deletions: number, diffText: string }} 结果
   */
  function buildCompareData(beforeLines, afterLines) {
    const ops = computeDiffOps(beforeLines, afterLines);
    let oldLine = 1;
    let newLine = 1;
    let additions = 0;
    let deletions = 0;
    const changes = [];
    const numbered = ops.map((op, index) => {
      const entry = { type: op.type, text: op.text, oldLine: null, newLine: null };
      if (op.type === 'ctx') {
        entry.oldLine = oldLine;
        entry.newLine = newLine;
        oldLine += 1;
        newLine += 1;
      } else if (op.type === 'del') {
        entry.oldLine = oldLine;
        oldLine += 1;
        deletions += 1;
        changes.push(index);
      } else {
        entry.newLine = newLine;
        newLine += 1;
        additions += 1;
        changes.push(index);
      }
      return entry;
    });
    if (changes.length === 0) return { entries: [], additions: 0, deletions: 0, diffText: '' };

    const context = 3;
    const ranges = [];
    let rangeStart = Math.max(0, changes[0] - context);
    let rangeEnd = Math.min(numbered.length - 1, changes[0] + context);
    for (let k = 1; k < changes.length; k += 1) {
      const s = Math.max(0, changes[k] - context);
      const e = Math.min(numbered.length - 1, changes[k] + context);
      if (s <= rangeEnd + 1) rangeEnd = Math.max(rangeEnd, e);
      else {
        ranges.push([rangeStart, rangeEnd]);
        rangeStart = s;
        rangeEnd = e;
      }
    }
    ranges.push([rangeStart, rangeEnd]);

    const entries = [];
    const diffLines = [];
    for (const [s, e] of ranges) {
      const slice = numbered.slice(s, e + 1);
      let oldStart = null;
      let newStart = null;
      let oldCount = 0;
      let newCount = 0;
      for (const item of slice) {
        if (item.oldLine != null) {
          if (oldStart == null) oldStart = item.oldLine;
          oldCount += 1;
        }
        if (item.newLine != null) {
          if (newStart == null) newStart = item.newLine;
          newCount += 1;
        }
      }
      const header = `@@ -${oldStart ?? 0},${oldCount} +${newStart ?? 0},${newCount} @@`;
      entries.push({ type: 'hunk', text: header, oldLine: null, newLine: null });
      diffLines.push(header);
      for (const item of slice) {
        entries.push(item);
        diffLines.push(`${item.type === 'add' ? '+' : item.type === 'del' ? '-' : ' '}${item.text}`);
      }
    }
    return { entries, additions, deletions, diffText: diffLines.join('\n') };
  }

  /**
   * 打开本地修改对比视图（修改前内容 → 修改后内容）。
   * @param {string} path 相对路径
   * @param {object} before 修改前文件响应
   * @param {object} after 修改后文件响应
   * @param {string} label 对比标签
   */
  function openCompareView(path, before, after, label) {
    const beforeLines = splitTextLines(before.content);
    const afterLines = splitTextLines(after.content);
    const built = buildCompareData(beforeLines, afterLines);
    state.selection = null;
    state.editor = null;
    state.editorUi = null;
    state.htmlPreviewPath = null;
    /* 修改备注：2026-12-24，Mavis，查看修改对比时退出 Markdown 渲染预览 */
    state.mdPreviewPath = null;
    state.diff = { ...state.diff, seq: state.diff.seq + 1 };
    state.viewMode = 'compare';
    state.compare = {
      path,
      label: label || '修改对比',
      beforeHash: before.contentHash,
      afterHash: after.contentHash,
      beforeLineCount: beforeLines.length,
      afterLineCount: afterLines.length,
      additions: built.additions,
      deletions: built.deletions,
      entries: built.entries,
      diffText: built.diffText,
      identical: built.entries.length === 0,
    };
    renderViewer();
    updateAiContextLabel();
  }

  /**
   * 渲染本地修改对比视图。
   * @param {HTMLElement} viewer 容器
   * @param {object} compare 对比状态
   */
  function renderCompareView(viewer, compare) {
    const article = document.createElement('article');
    article.className = 'file-view compare-view';

    const head = document.createElement('div');
    head.className = 'file-head';
    const pathEl = document.createElement('div');
    pathEl.className = 'file-path';
    pathEl.textContent = compare.path;
    pathEl.title = compare.path;
    head.appendChild(pathEl);

    const meta = document.createElement('div');
    meta.className = 'file-meta';
    const add = document.createElement('span');
    add.className = 'diff-stat-add';
    add.textContent = `+${compare.additions}`;
    meta.appendChild(add);
    const del = document.createElement('span');
    del.className = 'diff-stat-del';
    del.textContent = `−${compare.deletions}`;
    meta.appendChild(del);
    const linesEl = document.createElement('span');
    linesEl.textContent = `${compare.beforeLineCount} → ${compare.afterLineCount} 行`;
    meta.appendChild(linesEl);
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = '修改对比';
    meta.appendChild(tag);
    head.appendChild(meta);
    article.appendChild(head);

    const tools = document.createElement('div');
    tools.className = 'file-tools';
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', '修改对比操作');
    appendAiPresetButtons(
      tools,
      [
        { action: 'explain', label: '解释改动' },
        { action: 'review', label: '审查改动' },
        { action: 'tests', label: '生成测试' },
      ],
      'AI',
      (spec) => `让 AI ${spec.label}当前修改对比`,
    );
    const spacer = document.createElement('span');
    spacer.className = 'file-tools-spacer';
    tools.appendChild(spacer);
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'btn';
    backBtn.textContent = '返回文件';
    backBtn.addEventListener('click', () => {
      state.selectedFile = compare.path;
      persistState(false);
      renderTree();
      void loadFile(compare.path);
    });
    tools.appendChild(backBtn);
    appendAiPanelButton(tools, false);
    article.appendChild(tools);

    const notice = document.createElement('p');
    notice.className = 'notice';
    notice.setAttribute('role', 'status');
    notice.textContent = `${compare.label}：共新增 ${compare.additions} 行、删除 ${compare.deletions} 行。`;
    article.appendChild(notice);

    if (compare.identical) {
      const empty = document.createElement('p');
      empty.className = 'notice';
      empty.textContent = '修改前后内容一致，没有差异。';
      article.appendChild(empty);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'diff-wrap';
      wrap.tabIndex = 0;
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', `${compare.path} 修改对比`);
      renderDiffEntries(wrap, compare.entries);
      article.appendChild(wrap);
    }
    viewer.appendChild(article);
  }

  // ---------- 选中行与 AI 上下文 ----------

  /**
   * 根据 state.selection 更新文件视图中的选中行提示条。
   */
  function updateSelectionUi() {
    const bar = document.getElementById('selection-bar');
    updateAiContextLabel();
    if (!bar) return;
    const sel = state.selection;
    const file = state.file;
    if (
      !sel ||
      !file ||
      file.status !== 'ready' ||
      file.path !== sel.path ||
      state.viewMode !== 'file' ||
      (state.editor && state.editor.active)
    ) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const info = bar.querySelector('.selection-info');
    if (info) {
      info.textContent = sel.start === sel.end ? `已选第 ${sel.start} 行` : `已选第 ${sel.start}–${sel.end} 行`;
    }
  }

  /**
   * 更新 AI 面板头部的当前上下文提示。
   */
  function updateAiContextLabel() {
    if (!els.aiContext) return;
    if (state.viewMode === 'diff' && state.diff && state.diff.path) {
      const diff = state.diff;
      let text = `${diff.path} · Git 改动`;
      if (diff.status === 'loading') text = `${diff.path} · 读取差异中…`;
      else if (diff.status === 'ready' && diff.data) {
        text = `${diff.path} · ${diff.untracked ? '未跟踪' : diff.staged ? '暂存区' : 'Git 改动'}（+${
          diff.data.additions || 0
        } −${diff.data.deletions || 0}）`;
      }
      els.aiContext.textContent = text;
      els.aiContext.title = diff.path;
      return;
    }
    if (state.viewMode === 'compare' && state.compare) {
      els.aiContext.textContent = `${state.compare.path} · 修改对比`;
      els.aiContext.title = state.compare.path;
      return;
    }
    const file = state.file;
    if (!file || file.status !== 'ready' || !file.data || file.data.binary) {
      if (file && file.status === 'loading') {
        els.aiContext.textContent = `${file.path} · 读取中…`;
        els.aiContext.title = file.path;
      } else if (file && file.status === 'ready' && file.data && file.data.binary) {
        els.aiContext.textContent = `${file.path} · ${file.data.image ? '图片' : '二进制文件'}`;
        els.aiContext.title = file.path;
      } else {
        els.aiContext.textContent = '未选择文件';
        els.aiContext.title = '';
      }
      return;
    }
    const sel = state.selection;
    if (sel && sel.path === file.path) {
      const range = sel.start === sel.end ? `第 ${sel.start} 行` : `第 ${sel.start}–${sel.end} 行`;
      els.aiContext.textContent = `${file.path} · ${range}`;
      els.aiContext.title = `${file.path}:L${sel.start}-L${sel.end}`;
      return;
    }
    els.aiContext.textContent = `${file.path} · 整文件`;
    els.aiContext.title = file.path;
  }

  /**
   * 统计文本前 endExclusive 个字符内的换行数量。
   * @param {string} text 文本
   * @param {number} endExclusive 结束位置（不含）
   * @returns {number} 换行数
   */
  function countNewlinesUpTo(text, endExclusive) {
    const limit = Math.max(0, Math.min(text.length, endExclusive));
    let count = 0;
    for (let i = 0; i < limit; i += 1) {
      if (text.charCodeAt(i) === 10) count += 1;
    }
    return count;
  }

  /**
   * 从页面文本选区同步选中行范围（只处理落在代码区内的选区）。
   */
  function syncSelectionFromDom() {
    const file = state.file;
    if (!file || file.status !== 'ready' || !file.data || file.data.binary) return;
    if (state.viewMode !== 'file' || (state.editor && state.editor.active)) return;
    const codeEl = els.viewer.querySelector('.code code');
    const selection = window.getSelection();
    if (!codeEl || !selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!codeEl.contains(range.startContainer) || !codeEl.contains(range.endContainer)) return;
    const content = codeEl.textContent || '';
    const selectedText = range.toString();
    if (!selectedText) return;
    const prefix = document.createRange();
    prefix.selectNodeContents(codeEl);
    prefix.setEnd(range.startContainer, range.startOffset);
    const startOffset = Math.min(content.length, prefix.toString().length);
    const endIndex = Math.max(startOffset, Math.min(Math.max(0, content.length - 1), startOffset + selectedText.length - 1));
    const start = countNewlinesUpTo(content, startOffset) + 1;
    const end = countNewlinesUpTo(content, endIndex) + 1;
    const lineCount = Math.max(1, String(content).split('\n').length);
    const next = {
      path: file.path,
      start: Math.max(1, Math.min(start, lineCount)),
      end: Math.max(1, Math.min(end, lineCount)),
    };
    if (next.end < next.start) next.end = next.start;
    if (
      state.selection &&
      state.selection.path === next.path &&
      state.selection.start === next.start &&
      state.selection.end === next.end
    ) {
      return;
    }
    state.selection = next;
    updateSelectionUi();
  }

  /**
   * 当前 AI 上下文：差异/对比视图优先，其次选中行，最后当前文件。
   * @returns {object | null} 上下文对象
   */
  function getAiContext() {
    if (state.viewMode === 'diff' && state.diff) {
      const diff = state.diff;
      if (diff.status !== 'ready' || !diff.data) return null;
      if (diff.data.binary || diff.data.tooLarge || !diff.data.diff || !diff.data.diff.trim()) return null;
      return {
        kind: 'diff',
        path: diff.path,
        staged: !!diff.staged,
        untracked: !!diff.untracked,
        additions: diff.data.additions || 0,
        deletions: diff.data.deletions || 0,
        diff: diff.data.diff,
        truncated: !!diff.data.truncated,
      };
    }
    if (state.viewMode === 'compare' && state.compare) {
      const compare = state.compare;
      if (compare.identical || !compare.diffText) return null;
      return {
        kind: 'compare',
        path: compare.path,
        label: compare.label,
        additions: compare.additions,
        deletions: compare.deletions,
        diff: compare.diffText,
      };
    }
    const file = state.file;
    if (!file || file.status !== 'ready' || !file.data || file.data.binary) return null;
    const data = file.data;
    const sel = state.selection;
    if (sel && sel.path === data.path) {
      const lines = String(data.content || '').split('\n');
      const start = Math.max(1, Math.min(sel.start, lines.length));
      const end = Math.max(start, Math.min(sel.end, lines.length));
      return {
        kind: 'selection',
        path: data.path,
        language: data.language,
        lineCount: data.lineCount,
        start,
        end,
        code: lines.slice(start - 1, end).join('\n'),
      };
    }
    return {
      kind: 'file',
      path: data.path,
      language: data.language,
      lineCount: data.lineCount,
    };
  }

  // ---------- AI 助手 ----------

  const AI_PRESET_LABELS = { explain: '解释', review: '审查', tests: '生成测试' };

  /**
   * 生成新的取消/请求 ID。
   * @returns {string} ID
   */
  function newAiRequestId() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    } catch {
      // 回退到时间戳 + 随机数
    }
    return `ai-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  /**
   * 把 AI 调用错误翻译为可读提示。
   * @param {object} error 错误对象
   * @returns {string} 提示文本
   */
  function describeAiError(error) {
    const code = error && error.code ? String(error.code) : '';
    switch (code) {
      case 'NOT_PERMITTED':
        return '当前插件未声明 AI 权限（permissions.agent）。';
      case 'PERMISSION_DENIED':
        return 'AI 权限已被关闭，请在插件详情中开启「运行 Agent」权限后重试。';
      case 'APPROVAL_REQUIRED':
        return '未能确认 AI 权限。请保持页面打开后在提示中允许，然后重试。';
      case 'BUSY':
        return '当前有 AI 任务或会话正忙，请稍后重试。';
      case 'CANCELLED':
        return '已取消。';
      case 'RESULT_UNKNOWN':
        return '结果未知，任务可能已经执行。请先在会话中确认，避免重复发送。';
      case 'RUNTIME_UNAVAILABLE':
        return 'AI 运行时暂不可用，请稍后重试。';
      case 'SESSION_NOT_FOUND':
        return '找不到对应的会话。';
      case 'INVALID_ARGUMENTS':
        return '请求参数无效。';
      case 'REQUEST_NOT_FOUND':
        return '该请求已失效或已被处理。';
      default:
        return `AI 调用失败${code ? `：${code}` : ''}。`;
    }
  }

  /**
   * 设置 AI 面板底部状态提示。
   * @param {string} text 文本
   * @param {boolean} [isError] 是否错误
   */
  function setAiNote(text, isError) {
    els.aiNote.textContent = text || '';
    els.aiNote.classList.toggle('is-error', !!isError);
  }

  /**
   * 滚动 AI 对话记录到底部。
   */
  function scrollAiLog() {
    els.aiLog.scrollTop = els.aiLog.scrollHeight;
  }

  /**
   * 打开 AI 面板。
   */
  function openAiPanel() {
    state.ai.open = true;
    els.aiPanel.hidden = false;
    updateAiContextLabel();
    refreshAiControls();
  }

  /**
   * 关闭 AI 面板（不取消正在运行的 AI 任务）。
   */
  function closeAiPanel() {
    state.ai.open = false;
    els.aiPanel.hidden = true;
    refreshAiControls();
  }

  /**
   * 切换 AI 面板的显示状态。
   */
  function toggleAiPanel() {
    if (state.ai.open) closeAiPanel();
    else openAiPanel();
  }

  /**
   * 刷新 AI 面板按钮可用状态。
   */
  function refreshAiControls() {
    const running = state.ai.running;
    els.aiSend.disabled = running;
    els.aiNew.disabled = running || state.ai.approvals.size > 0;
    els.aiCancel.hidden = !running || !state.ai.requestId;
    els.aiOpenChat.disabled = !state.ai.sessionId;
    const panelBtn = els.viewer.querySelector('.file-tools button[aria-expanded]');
    if (panelBtn) panelBtn.setAttribute('aria-expanded', String(!!state.ai.open));
  }

  /**
   * 追加一条对话消息。
   * @param {'user' | 'assistant'} role 角色
   * @param {string} text 文本
   * @param {string} [extraClass] 额外类名
   * @returns {{ wrap: HTMLDivElement, body: HTMLDivElement }} 元素引用
   */
  function appendAiMessage(role, text, extraClass) {
    const empty = els.aiLog.querySelector('.ai-empty');
    if (empty) empty.remove();
    const wrap = document.createElement('div');
    wrap.className = `ai-msg ai-msg-${role}${extraClass ? ` ${extraClass}` : ''}`;
    const roleEl = document.createElement('div');
    roleEl.className = 'ai-role';
    roleEl.textContent = role === 'user' ? '你' : 'AI';
    const body = document.createElement('div');
    body.className = 'ai-msg-body';
    body.textContent = text || '';
    wrap.appendChild(roleEl);
    wrap.appendChild(body);
    els.aiLog.appendChild(wrap);
    scrollAiLog();
    return { wrap, body };
  }

  /**
   * 在一条 AI 消息内追加工具调用记录。
   * @param {HTMLElement} wrap 消息容器
   * @param {string} text 文本
   */
  function appendAiTool(wrap, text) {
    const line = document.createElement('div');
    line.className = 'ai-tool';
    line.textContent = text;
    wrap.appendChild(line);
    scrollAiLog();
  }

  /**
   * 构造发送给 Agent 的上下文引用文本。
   * @param {object} ctx 上下文
   * @returns {string} 引用文本
   */
  function buildAiReference(ctx) {
    const rootLine = state.root ? `项目根目录：${state.root}\n` : '';
    const absolute = state.root ? `${state.root}/${ctx.path}` : ctx.path;
    if (ctx.kind === 'diff' || ctx.kind === 'compare') {
      const scope =
        ctx.kind === 'diff'
          ? ctx.untracked
            ? '未跟踪的新文件'
            : ctx.staged
              ? '暂存区改动'
              : '工作区改动'
          : ctx.label || '修改前后对比';
      let diff = String(ctx.diff || '');
      let clipped = false;
      if (diff.length > 20000) {
        diff = diff.slice(0, 20000);
        clipped = true;
      }
      const fence = '```';
      const header =
        ctx.kind === 'compare' ? `--- 修改前\n+++ 修改后\n` : '';
      return (
        `${rootLine}目标：文件 ${ctx.path}（绝对路径：${absolute}）的${scope}（+${ctx.additions} −${ctx.deletions}）\n\n` +
        `差异内容：\n${fence}diff\n${header}${diff}\n${fence}${clipped ? '\n（差异过长，已截断）' : ''}\n\n`
      );
    }
    if (ctx.kind === 'selection') {
      const range = ctx.start === ctx.end ? `第 ${ctx.start} 行` : `第 ${ctx.start}-${ctx.end} 行`;
      let code = ctx.code;
      let clipped = false;
      if (code.length > 20000) {
        code = code.slice(0, 20000);
        clipped = true;
      }
      const fence = '```';
      const lang = ctx.language && ctx.language !== 'text' ? ctx.language : '';
      return (
        `${rootLine}目标：文件 ${ctx.path}（绝对路径：${absolute}）的${range}（引用：${ctx.path}:L${ctx.start}-L${ctx.end}）\n\n` +
        `选中代码：\n${fence}${lang}\n${code}\n${fence}${clipped ? '\n（选中内容过长，已截断）' : ''}\n\n`
      );
    }
    return `${rootLine}目标文件：${ctx.path}（绝对路径：${absolute}，共 ${ctx.lineCount} 行，引用：${ctx.path}）\n\n`;
  }

  /**
   * 构造预设按钮的提示词。
   * @param {string} action 预设动作
   * @param {object} ctx 上下文
   * @returns {string} 提示词
   */
  function buildPresetPrompt(action, ctx) {
    const reference = buildAiReference(ctx);
    const isDiff = ctx.kind === 'diff' || ctx.kind === 'compare';
    const target = ctx.kind === 'selection' ? '选中的代码' : isDiff ? '这些改动' : '这个文件';
    let task;
    if (action === 'review') {
      task = isDiff
        ? `审查${target}，重点找出潜在 bug、边界问题、安全风险、兼容性与可维护性问题，并给出具体、可执行的修改建议。`
        : `审查${target}，找出潜在 bug、边界问题、安全风险和可维护性问题，并给出具体、可执行的修改建议。`;
    } else if (action === 'tests') {
      task = isDiff
        ? `针对${target}设计单元测试，列出需要新增或更新的测试用例（输入、预期结果），并指出需要优先覆盖的分支与边界情况。`
        : `为${target}设计单元测试，列出测试用例（输入、预期结果）并指出需要优先覆盖的分支与边界情况。`;
    } else {
      task = isDiff
        ? `解释${target}的目的、具体修改内容与可能的影响范围，指出需要注意的风险。`
        : `解释${target}的作用、整体结构和关键逻辑，指出入口、数据流与值得注意的实现细节。`;
    }
    const suffix =
      ctx.kind === 'selection'
        ? ''
        : isDiff
          ? '\n如需更准确判断，请直接读取项目中的相关文件核对上下文。'
          : '\n如果项目文件可访问，请直接读取并核对文件内容。';
    return `${reference}请${task}${suffix}`;
  }

  /**
   * 构造预设动作在对话中展示的简短标签。
   * @param {string} action 预设动作
   * @param {object} ctx 上下文
   * @returns {string} 标签
   */
  function buildPresetLabel(action, ctx) {
    const label = AI_PRESET_LABELS[action] || action;
    if (ctx.kind === 'selection') {
      const range = ctx.start === ctx.end ? `第 ${ctx.start} 行` : `第 ${ctx.start}–${ctx.end} 行`;
      return `${label} ${ctx.path} ${range}`;
    }
    if (ctx.kind === 'diff') return `${label} ${ctx.path} 的 Git 改动`;
    if (ctx.kind === 'compare') return `${label} ${ctx.path} 的修改对比`;
    return `${label} ${ctx.path}`;
  }

  /**
   * 构造自定义问题的完整提示词。
   * @param {string} question 用户问题
   * @param {object | null} [ctx] 上下文
   * @returns {string} 提示词
   */
  function buildCustomPrompt(question, ctx) {
    const context = ctx === undefined ? getAiContext() : ctx;
    if (!context) return question;
    return `${buildAiReference(context)}用户的请求：${question}`;
  }

  /**
   * 执行文件级预设 AI 动作。
   * @param {'explain' | 'review' | 'tests'} action 动作
   */
  function runAiPreset(action) {
    openAiPanel();
    if (state.ai.running) {
      setAiNote('请等待当前 AI 任务完成，或先点击停止。', true);
      return;
    }
    const ctx = getAiContext();
    if (!ctx) {
      setAiNote(
        state.viewMode === 'diff' || state.viewMode === 'compare'
          ? '当前没有可供 AI 分析的差异内容。'
          : '请先打开一个文本文件。',
        true,
      );
      return;
    }
    const prompt = buildPresetPrompt(action, ctx);
    const label = buildPresetLabel(action, ctx);
    void runAgentPrompt(prompt, label);
  }

  /**
   * 显示一次工具调用授权卡片。
   * @param {object} event permission.requested 事件
   */
  function handlePermissionRequested(event) {
    if (!event || !event.requestId || !event.sessionId) return;
    if (state.ai.approvals.has(event.requestId)) return;
    const record = { event, card: null };
    state.ai.approvals.set(event.requestId, record);

    const card = document.createElement('div');
    card.className = 'ai-card';
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', '工具调用授权');
    const title = document.createElement('div');
    title.className = 'ai-card-title';
    title.textContent = `需要授权：${event.toolName || '工具调用'}`;
    card.appendChild(title);
    if (event.reason) {
      const reason = document.createElement('p');
      reason.className = 'ai-card-text';
      reason.textContent = String(event.reason);
      card.appendChild(reason);
    }
    if (event.toolInput !== undefined && event.toolInput !== null) {
      let inputText = '';
      try {
        inputText = typeof event.toolInput === 'string' ? event.toolInput : JSON.stringify(event.toolInput, null, 2);
      } catch {
        inputText = '';
      }
      if (inputText) {
        if (inputText.length > 2000) inputText = `${inputText.slice(0, 2000)}\n…`;
        const pre = document.createElement('pre');
        pre.className = 'ai-card-pre';
        pre.textContent = inputText;
        card.appendChild(pre);
      }
    }
    const actions = document.createElement('div');
    actions.className = 'ai-card-actions';
    const allow = document.createElement('button');
    allow.type = 'button';
    allow.className = 'btn btn-small btn-primary';
    allow.textContent = '允许一次';
    const deny = document.createElement('button');
    deny.type = 'button';
    deny.className = 'btn btn-small';
    deny.textContent = '拒绝';
    const status = document.createElement('span');
    status.className = 'ai-card-status';
    actions.appendChild(allow);
    actions.appendChild(deny);
    actions.appendChild(status);
    card.appendChild(actions);

    const decide = (decision) => {
      allow.disabled = true;
      deny.disabled = true;
      status.textContent = '正在提交…';
      const agentApi = window.miniapp && window.miniapp.agent;
      if (!agentApi || typeof agentApi.reply !== 'function') {
        status.textContent = '当前环境无法提交授权决定。';
        return;
      }
      Promise.resolve(
        agentApi.reply({
          sessionId: event.sessionId,
          requestId: event.requestId,
          decision,
        }),
      )
        .then(() => {
          removeApproval(event.requestId);
          setAiNote(decision === 'allowOnce' ? '已允许一次工具调用。' : '已拒绝工具调用。');
        })
        .catch((error) => {
          const code = error && error.code;
          if (code === 'REQUEST_NOT_FOUND') {
            removeApproval(event.requestId);
            return;
          }
          allow.disabled = false;
          deny.disabled = false;
          status.textContent = describeAiError(error);
        });
    };
    allow.addEventListener('click', () => decide('allowOnce'));
    deny.addEventListener('click', () => decide('deny'));

    record.card = card;
    els.aiInteractions.appendChild(card);
    els.aiInteractions.scrollTop = els.aiInteractions.scrollHeight;
    refreshAiControls();
    setAiNote('工具调用等待你的授权。');
  }

  /**
   * 移除一张授权卡片并释放状态。
   * @param {string} requestId 请求 ID
   */
  function removeApproval(requestId) {
    const record = state.ai.approvals.get(requestId);
    if (!record) return;
    state.ai.approvals.delete(requestId);
    if (record.card && record.card.parentNode) record.card.remove();
    refreshAiControls();
  }

  /**
   * 在面板中渲染问卷并等待用户提交回答。
   * @param {object} request 问卷请求
   * @returns {Promise<object[]>} 回答数组
   */
  function askQuestionInPage(request) {
    return new Promise((resolveQuestion) => {
      const card = document.createElement('div');
      card.className = 'ai-card';
      card.setAttribute('role', 'group');
      card.setAttribute('aria-label', 'AI 需要你的回答');
      const title = document.createElement('div');
      title.className = 'ai-card-title';
      title.textContent = (request && request.title) || 'AI 需要你的回答';
      card.appendChild(title);

      const questionSeq = ++state.ai.questionSeq;
      const steps = request && Array.isArray(request.steps) ? request.steps : [];
      const controls = [];
      for (const step of steps) {
        const stepEl = document.createElement('div');
        stepEl.className = 'ai-question-step';
        const label = document.createElement('div');
        label.className = 'ai-question-label';
        label.textContent = step.question || step.header || '请选择';
        stepEl.appendChild(label);
        if (step.description) {
          const desc = document.createElement('p');
          desc.className = 'ai-question-desc';
          desc.textContent = step.description;
          stepEl.appendChild(desc);
        }
        const inputType = step.selectionMode === 'multiple' ? 'checkbox' : 'radio';
        const options = Array.isArray(step.options) ? step.options : [];
        const inputs = [];
        for (const option of options) {
          const optionLabel = document.createElement('label');
          optionLabel.className = 'ai-question-option';
          const input = document.createElement('input');
          input.type = inputType;
          input.name = `ai-q-${questionSeq}-${step.id}`;
          input.value = option.id;
          optionLabel.appendChild(input);
          const textWrap = document.createElement('span');
          textWrap.className = 'ai-question-option-text';
          const textEl = document.createElement('span');
          textEl.textContent = option.label || option.id;
          textWrap.appendChild(textEl);
          if (option.description) {
            const optionDesc = document.createElement('span');
            optionDesc.className = 'ai-question-option-desc';
            optionDesc.textContent = option.description;
            textWrap.appendChild(optionDesc);
          }
          optionLabel.appendChild(textWrap);
          stepEl.appendChild(optionLabel);
          inputs.push(input);
        }
        const otherCaption = document.createElement('div');
        otherCaption.className = 'ai-question-desc';
        otherCaption.textContent = '其他（可选，填写自定义回答）';
        const otherInput = document.createElement('input');
        otherInput.type = 'text';
        otherInput.className = 'ai-question-other';
        otherInput.placeholder = '输入自定义回答';
        otherInput.setAttribute('aria-label', `${step.question || '回答'} 的其他回答`);
        stepEl.appendChild(otherCaption);
        stepEl.appendChild(otherInput);
        card.appendChild(stepEl);
        controls.push({ step, inputs, otherInput });
      }

      const actions = document.createElement('div');
      actions.className = 'ai-card-actions';
      const submit = document.createElement('button');
      submit.type = 'button';
      submit.className = 'btn btn-small btn-primary';
      submit.textContent = '提交回答';
      const skip = document.createElement('button');
      skip.type = 'button';
      skip.className = 'btn btn-small';
      skip.textContent = '跳过并继续';
      actions.appendChild(submit);
      actions.appendChild(skip);
      card.appendChild(actions);
      els.aiInteractions.appendChild(card);
      els.aiInteractions.scrollTop = els.aiInteractions.scrollHeight;

      const finish = (answers) => {
        card.remove();
        resolveQuestion(answers);
      };
      submit.addEventListener('click', () => {
        const answers = controls.map(({ step, inputs, otherInput }) => {
          const selectedOptionIds = inputs.filter((input) => input.checked).map((input) => input.value);
          const otherText = otherInput.value.trim();
          const selectedOther = otherText.length > 0;
          return {
            stepId: step.id,
            selectedOptionIds,
            selectedOther,
            ...(selectedOther ? { otherText } : {}),
            ...(selectedOptionIds.length === 0 && !selectedOther ? { skipped: true } : {}),
          };
        });
        finish(answers);
      });
      skip.addEventListener('click', () => {
        finish(steps.map((step) => ({ stepId: step.id, selectedOptionIds: [], selectedOther: false, skipped: true })));
      });
      submit.focus();
    });
  }

  // ---------- AI 会话持久化与「交给 Agent 执行」 ----------

  /**
   * 把 AI 对话记录重置为空状态提示。
   */
  function renderAiEmpty() {
    els.aiLog.replaceChildren();
    els.aiInteractions.replaceChildren();
    const empty = document.createElement('p');
    empty.className = 'ai-empty';
    empty.textContent =
      '选择文件后点击「解释」「审查」或「生成测试」，程序文件可点击「一键加注释」，也可以在下方直接提问。AI 由宿主会话中的 Agent 执行，对话会自动保存。';
    els.aiLog.appendChild(empty);
  }

  /**
   * 从 AI 对话 DOM 收集可持久化的消息记录。
   * @returns {{ role: string, text: string, error?: boolean, tools?: string[] }[]} 消息记录
   */
  function collectAiMessages() {
    const messages = [];
    const wraps = els.aiLog.querySelectorAll('.ai-msg');
    for (const wrap of wraps) {
      const isUser = wrap.classList.contains('ai-msg-user');
      const body = wrap.querySelector('.ai-msg-body');
      const text = body ? body.textContent || '' : '';
      const msg = { role: isUser ? 'user' : 'assistant', text };
      if (wrap.classList.contains('is-error')) msg.error = true;
      const tools = [];
      for (const toolEl of wrap.querySelectorAll('.ai-tool')) {
        const value = toolEl.textContent || '';
        if (value) tools.push(value);
      }
      if (tools.length > 0) msg.tools = tools;
      if (isUser || text || tools.length > 0) messages.push(msg);
    }
    return messages;
  }

  /**
   * 把当前 AI 会话（sessionId 与消息）持久化到 Node 服务。
   * @param {boolean} immediate 是否立即发送
   */
  function persistAiState(immediate) {
    if (!state.root) return;
    const schedule = () => {
      const snapshot = { sessionId: state.ai.sessionId, messages: collectAiMessages() };
      aiSaveChain = aiSaveChain
        .then(() =>
          fetch('/api/ai-state', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(snapshot),
            keepalive: true,
          }).catch(() => undefined),
        )
        .catch(() => undefined);
    };
    if (immediate) {
      if (aiSaveTimer) {
        clearTimeout(aiSaveTimer);
        aiSaveTimer = null;
      }
      schedule();
      return;
    }
    if (aiSaveTimer) clearTimeout(aiSaveTimer);
    aiSaveTimer = setTimeout(() => {
      aiSaveTimer = null;
      schedule();
    }, 300);
  }

  /**
   * 渲染从服务端恢复的 AI 对话记录。
   * @param {object[]} messages 消息记录
   */
  function renderPersistedAiLog(messages) {
    els.aiLog.replaceChildren();
    els.aiInteractions.replaceChildren();
    let lastAssistant = null;
    let lastAssistantText = '';
    for (const msg of messages) {
      if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
      if (typeof msg.text !== 'string') continue;
      const { wrap } = appendAiMessage(msg.role, msg.text, msg.error ? 'is-error' : undefined);
      if (Array.isArray(msg.tools)) {
        for (const tool of msg.tools) {
          if (typeof tool === 'string' && tool) appendAiTool(wrap, tool);
        }
      }
      if (msg.role === 'assistant') {
        lastAssistant = wrap;
        lastAssistantText = msg.text;
      }
    }
    if (lastAssistant && lastAssistantText && !lastAssistant.classList.contains('is-error')) {
      attachExecuteAction(lastAssistant, lastAssistantText);
    }
    scrollAiLog();
  }

  /**
   * 从服务端读取并恢复 AI 会话状态。
   */
  async function loadAiState() {
    const rootAtStart = state.root;
    let data = null;
    try {
      data = await api('/api/ai-state');
    } catch {
      data = null;
    }
    if (state.root !== rootAtStart) return;
    state.ai.sessionId = data && typeof data.sessionId === 'string' && data.sessionId ? data.sessionId : null;
    const messages = data && Array.isArray(data.messages) ? data.messages : [];
    if (messages.length > 0) renderPersistedAiLog(messages);
    else renderAiEmpty();
    setAiNote('');
    refreshAiControls();
  }

  /**
   * 为一条已完成的 AI 回复追加「交给 Agent 执行」按钮。
   * @param {HTMLElement} wrap 消息容器
   * @param {string} suggestionText AI 回复文本
   */
  function attachExecuteAction(wrap, suggestionText) {
    if (!wrap || !suggestionText) return;
    if (wrap.querySelector('.ai-actions')) return;
    const actions = document.createElement('div');
    actions.className = 'ai-actions';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-small';
    btn.textContent = '交给 Agent 执行';
    btn.title = '让宿主 Agent 按这条建议修改当前文件；修改前会请求你的授权';
    const status = document.createElement('span');
    status.className = 'ai-action-status';
    btn.addEventListener('click', () => {
      void executeAiSuggestion(suggestionText, btn, status);
    });
    actions.appendChild(btn);
    actions.appendChild(status);
    wrap.appendChild(actions);
    scrollAiLog();
  }

  /**
   * 构造交给宿主 Agent 执行修改的提示词。
   * @param {string} path 目标文件相对路径
   * @param {string} suggestion AI 建议文本
   * @returns {string} 提示词
   */
  function buildAgentExecutionPrompt(path, suggestion) {
    const absolute = state.root ? `${state.root}/${path}` : path;
    let text = String(suggestion || '');
    if (text.length > 20000) text = `${text.slice(0, 20000)}\n（建议内容过长，已截断）`;
    const fence = '```';
    return (
      `项目根目录：${state.root}\n` +
      `目标文件：${path}（绝对路径：${absolute}）\n\n` +
      `请按下面的 AI 建议修改目标文件。执行前先用读取工具确认文件当前内容，只修改与建议直接相关的部分，` +
      `保持原有代码风格，不要改动无关内容或创建无关文件。完成后简要说明修改了哪些内容。\n\n` +
      `AI 建议：\n${fence}\n${text}\n${fence}\n`
    );
  }

  /**
   * 把 AI 建议交给宿主 Agent 执行，完成后读取文件并展示本地修改对比。
   * @param {string} suggestionText AI 建议文本
   * @param {HTMLButtonElement} btn 触发按钮
   * @param {HTMLElement} status 状态文本元素
   */
  async function executeAiSuggestion(suggestionText, btn, status) {
    if (state.ai.running) {
      status.textContent = '请等待当前 AI 任务完成。';
      return;
    }
    if (!state.root) {
      status.textContent = '尚未选择项目目录。';
      return;
    }
    if (state.editor && state.editor.active) {
      status.textContent = '请先保存或取消当前编辑。';
      return;
    }
    let targetPath = null;
    if (state.viewMode === 'diff' && state.diff && state.diff.path) targetPath = state.diff.path;
    else if (state.viewMode === 'compare' && state.compare) targetPath = state.compare.path;
    else if (state.file && state.file.status === 'ready' && state.file.data && !state.file.data.binary) {
      targetPath = state.file.data.path;
    }
    if (!targetPath) {
      status.textContent = '请先打开要修改的文件。';
      return;
    }

    const rootAtStart = state.root;
    btn.disabled = true;
    status.textContent = '正在读取修改前内容…';
    let before;
    try {
      before = await api(`/api/file?path=${encodeURIComponent(targetPath)}`);
    } catch (error) {
      btn.disabled = false;
      status.textContent = `无法读取目标文件：${describeError(error)}`;
      return;
    }
    if (before.binary || typeof before.content !== 'string') {
      btn.disabled = false;
      status.textContent = '目标文件无法作为文本修改。';
      return;
    }

    status.textContent = '正在交给 Agent 执行…';
    const prompt = buildAgentExecutionPrompt(targetPath, suggestionText);
    const result = await runAgentPrompt(prompt, `交给 Agent 执行：修改 ${targetPath}`);
    if (!result || !result.ok) {
      status.textContent = 'Agent 未完成执行，请查看上方回复。';
      btn.disabled = false;
      void loadGitStatus();
      return;
    }

    if (state.root !== rootAtStart) {
      status.textContent = '项目目录已切换，未显示修改对比。';
      btn.disabled = false;
      return;
    }
    if (state.editor && state.editor.active) {
      status.textContent = '已执行修改；请先保存或取消当前编辑，再查看对比。';
      btn.disabled = false;
      void loadGitStatus();
      return;
    }
    status.textContent = '正在读取修改结果…';
    let after;
    try {
      after = await api(`/api/file?path=${encodeURIComponent(targetPath)}`);
    } catch (error) {
      status.textContent = `无法读取修改后的文件：${describeError(error)}`;
      btn.disabled = false;
      void loadGitStatus();
      return;
    }
    if (after.content === before.content) {
      status.textContent = 'Agent 已执行，但目标文件内容没有变化。';
      btn.disabled = false;
      if (
        state.viewMode === 'file' &&
        state.file &&
        state.file.status === 'ready' &&
        state.file.data &&
        state.file.data.path === targetPath &&
        !(state.editor && state.editor.active)
      ) {
        state.file.data = after;
        renderViewer();
        updateAiContextLabel();
      }
      void loadGitStatus();
      return;
    }
    openCompareView(targetPath, before, after, 'Agent 执行后的修改');
    status.textContent = '已执行，正在显示修改对比。';
    btn.disabled = false;
    void loadGitStatus();
  }

  /**
   * 修改备注：2026-12-19，Mavis，返回某语言可用的注释语法提示。
   * @param {object} data 文件响应
   * @returns {string} 注释语法提示
   */
  function commentSyntaxForFile(data) {
    if (data.language === 'json') return '// 或 /* */';
    return COMMENT_SYNTAX_HINTS[data.language] || '该语言合法的注释语法';
  }

  /**
   * 修改备注：2026-12-19，Mavis，构造「一键加注释」交给宿主 Agent 的提示词。
   * @param {object} data 文件响应
   * @param {string} targetPath 目标文件相对路径
   * @returns {string} 提示词
   */
  function buildCommentPrompt(data, targetPath) {
    const absolute = state.root ? `${state.root}/${targetPath}` : targetPath;
    const langLabel = LANGUAGE_LABELS[data.language] || data.language || '文本';
    const syntax = commentSyntaxForFile(data);
    return (
      `项目根目录：${state.root}\n` +
      `目标文件：${targetPath}（绝对路径：${absolute}，语言：${langLabel}）\n\n` +
      `请直接修改目标文件，为其中的主要和关键位置添加简洁、清晰表达程序含义的中文注释：\n` +
      `1. 只添加或更新注释，不改动任何可执行代码、逻辑、导入顺序、缩进、空行或原有格式，不创建或修改其他文件。\n` +
      `2. 在文件顶部（适合时）添加文件用途概述；在包、类、接口、主要函数/方法、关键变量与常量、复杂分支/循环、边界处理与关键算法步骤前添加简明中文注释。\n` +
      `3. 必须使用该语言合法的注释语法（${syntax}），注释内容为简体中文、言简意赅，说明作用、意图或关键约束，避免逐行翻译和冗余注释。\n` +
      `4. 保留原有换行风格与文件末尾换行状态，不要改动与注释无关的内容。\n` +
      `完成后简要列出添加注释的主要位置。`
    );
  }

  /**
   * 修改备注：2026-12-19，Mavis，「一键加注释」：调用宿主 Agent 直接为当前文件添加中文注释，完成后展示修改对比。
   * @param {object} data 文件响应
   * @param {HTMLButtonElement} btn 触发按钮
   * @param {HTMLElement} status 状态文本元素
   */
  async function runOneClickComment(data, btn, status) {
    openAiPanel();
    if (state.ai.running) {
      const message = '请等待当前 AI 任务完成，或先点击停止。';
      setAiNote(message, true);
      status.className = 'run-script-status export-status is-error';
      status.title = message;
      status.textContent = message;
      return;
    }
    if (!state.root) {
      const message = '尚未选择项目目录。';
      status.className = 'run-script-status export-status is-error';
      status.title = message;
      status.textContent = message;
      return;
    }
    if (state.editor && state.editor.active) {
      const message = '请先保存或取消当前编辑。';
      status.className = 'run-script-status export-status is-error';
      status.title = message;
      status.textContent = message;
      return;
    }
    const targetPath = data && data.path;
    if (!targetPath) return;
    const rootAtStart = state.root;
    btn.disabled = true;
    status.className = 'run-script-status export-status';
    status.title = '';
    status.textContent = '正在读取文件…';
    let before;
    try {
      before = await api(`/api/file?path=${encodeURIComponent(targetPath)}`);
    } catch (error) {
      const message = `无法读取目标文件：${describeError(error)}`;
      status.className = 'run-script-status export-status is-error';
      status.title = message;
      status.textContent = message;
      btn.disabled = false;
      return;
    }
    if (before.binary || typeof before.content !== 'string' || before.truncated) {
      const message = '目标文件不支持一键加注释。';
      status.className = 'run-script-status export-status is-error';
      status.title = message;
      status.textContent = message;
      btn.disabled = false;
      return;
    }

    status.textContent = 'AI 正在添加注释…';
    setAiNote('AI 正在为文件添加注释…');
    const prompt = buildCommentPrompt(data, targetPath);
    const result = await runAgentPrompt(prompt, `一键加注释 ${targetPath}`, { skipExecuteAction: true });
    if (!result || !result.ok) {
      const message = 'AI 未完成，请查看 AI 面板回复。';
      status.className = 'run-script-status export-status is-error';
      status.title = message;
      status.textContent = message;
      btn.disabled = false;
      void loadGitStatus();
      return;
    }
    if (state.root !== rootAtStart) {
      const message = '项目目录已切换，未显示修改对比。';
      status.className = 'run-script-status export-status is-error';
      status.title = message;
      status.textContent = message;
      btn.disabled = false;
      return;
    }
    if (state.editor && state.editor.active) {
      const message = '已执行修改；请先保存或取消当前编辑，再查看对比。';
      status.className = 'run-script-status export-status is-success';
      status.title = message;
      status.textContent = message;
      btn.disabled = false;
      void loadGitStatus();
      return;
    }
    status.textContent = '正在读取修改结果…';
    let after;
    try {
      after = await api(`/api/file?path=${encodeURIComponent(targetPath)}`);
    } catch (error) {
      const message = `无法读取修改后的文件：${describeError(error)}`;
      status.className = 'run-script-status export-status is-error';
      status.title = message;
      status.textContent = message;
      btn.disabled = false;
      void loadGitStatus();
      return;
    }
    if (after.content === before.content) {
      const message = 'AI 已执行，但文件内容没有变化（可能已有注释或无需补充）。';
      status.className = 'run-script-status export-status is-success';
      status.title = message;
      status.textContent = message;
      btn.disabled = false;
      void loadGitStatus();
      return;
    }
    status.className = 'run-script-status export-status is-success';
    status.title = '已添加注释，正在显示修改对比。';
    status.textContent = '已添加注释，正在显示修改对比。';
    btn.disabled = false;
    openCompareView(targetPath, before, after, 'AI 添加注释后的修改');
    void loadGitStatus();
  }

  /**
   * 运行一次 Agent 回合，并把过程渲染到 AI 面板。
   * @param {string} prompt 完整提示词
   * @param {string} displayText 展示给用户的简短内容
   * @param {{ skipExecuteAction?: boolean }} [options] 选项（skipExecuteAction=true 时不追加「交给 Agent 执行」按钮）
   * @returns {Promise<{ ok: boolean }>} 是否正常完成
   */
  async function runAgentPrompt(prompt, displayText, options) {
    if (state.ai.running) return { ok: false };
    openAiPanel();
    const agentApi = window.miniapp && window.miniapp.agent;
    const caps = window.miniapp && window.miniapp.capabilities;
    if (
      !agentApi ||
      typeof agentApi.run !== 'function' ||
      (caps && typeof caps.has === 'function' && !caps.has('agent.run'))
    ) {
      appendAiMessage('assistant', '当前宿主不支持 AI 助手功能（需要 MiniMax Code 3.1.20 及以上并启用 Agent 能力）。', 'is-error');
      return { ok: false };
    }

    let assistant = null;
    let streamed = '';
    let streamedFromCommitted = '';

    const onEvent = (event) => {
      if (!event || typeof event.type !== 'string') return;
      switch (event.type) {
        case 'run.queued':
          setAiNote('排队等待 AI 运行…');
          break;
        case 'turn.started':
          if (event.sessionId) state.ai.sessionId = event.sessionId;
          refreshAiControls();
          setAiNote('AI 正在处理中…');
          break;
        case 'text.delta':
          if (assistant && typeof event.text === 'string') {
            streamed += event.text;
            assistant.body.textContent = streamed;
            scrollAiLog();
          }
          break;
        case 'message.committed':
          if (assistant && typeof event.text === 'string' && event.text) {
            streamedFromCommitted = event.text;
            assistant.body.textContent = streamedFromCommitted;
            scrollAiLog();
          }
          break;
        case 'tool.started':
          if (assistant) appendAiTool(assistant.wrap, `调用工具：${event.name || ''}`);
          break;
        case 'tool.finished':
          if (assistant) appendAiTool(assistant.wrap, `${event.ok === false ? '工具失败' : '工具完成'}：${event.name || ''}`);
          break;
        case 'permission.requested':
          handlePermissionRequested(event);
          break;
        default:
          break;
      }
    };

    let ok = false;
    try {
      const requestId = newAiRequestId();
      state.ai.running = true;
      state.ai.requestId = requestId;
      refreshAiControls();
      setAiNote('等待授权或 AI 响应中…');
      appendAiMessage('user', displayText || prompt);
      assistant = appendAiMessage('assistant', '');
      const payload = { text: prompt, requestId };
      if (state.ai.sessionId) payload.sessionId = state.ai.sessionId;
      let result;
      try {
        result = await agentApi.run(payload, { onEvent });
      } catch (error) {
        if (payload.sessionId && error && error.code === 'SESSION_NOT_FOUND') {
          state.ai.sessionId = null;
          delete payload.sessionId;
          setAiNote('原会话已失效，正在开始新会话…');
          result = await agentApi.run(payload, { onEvent });
        } else {
          throw error;
        }
      }
      if (result && result.sessionId) state.ai.sessionId = result.sessionId;
      refreshAiControls();

      while (result && result.pendingQuestion) {
        const pending = result.pendingQuestion;
        state.ai.requestId = null;
        refreshAiControls();
        setAiNote('等待你的回答…');
        const answers = await askQuestionInPage(pending.request);
        const answerRequestId = newAiRequestId();
        state.ai.requestId = answerRequestId;
        refreshAiControls();
        setAiNote('正在提交回答…');
        result = await agentApi.answer(
          {
            sessionId: result.sessionId,
            questionId: pending.requestId,
            answers,
            requestId: answerRequestId,
          },
          { onEvent },
        );
        if (result && result.sessionId) state.ai.sessionId = result.sessionId;
        refreshAiControls();
      }

      if (result && assistant) {
        const finalText = streamed || streamedFromCommitted || (typeof result.text === 'string' ? result.text : '');
        if (result.status === 'aborted') {
          assistant.body.textContent = finalText || '已停止生成。';
          setAiNote('已停止');
        } else if (result.status === 'error') {
          const detail = result.error && (result.error.message || result.error.code);
          if (!finalText) assistant.wrap.classList.add('is-error');
          assistant.body.textContent = finalText || `AI 运行失败${detail ? `：${detail}` : ''}`;
          setAiNote('AI 运行失败', true);
        } else {
          assistant.body.textContent = finalText || '（没有返回文本）';
          setAiNote('完成');
          ok = true;
          /* 修改备注：2026-12-19，Mavis，一键加注释已直接修改文件，不再追加「交给 Agent 执行」按钮 */
          if (finalText && !(options && options.skipExecuteAction)) attachExecuteAction(assistant.wrap, finalText);
        }
      }
    } catch (error) {
      const message = describeAiError(error);
      if (!assistant || assistant.body.textContent) {
        appendAiMessage('assistant', message, 'is-error');
      } else {
        assistant.wrap.classList.add('is-error');
        assistant.body.textContent = message;
      }
      setAiNote(message, true);
    } finally {
      state.ai.running = false;
      state.ai.requestId = null;
      refreshAiControls();
      scrollAiLog();
      persistAiState(false);
    }
    return { ok };
  }

  /**
   * 清空当前 AI 对话并开始新会话。
   */
  function resetAiConversation() {
    if (state.ai.running) return;
    if (state.ai.approvals.size > 0) {
      setAiNote('请先处理等待中的工具授权。', true);
      return;
    }
    state.ai.sessionId = null;
    state.ai.requestId = null;
    renderAiEmpty();
    setAiNote('');
    refreshAiControls();
    persistAiState(true);
  }

  /**
   * 绑定 AI 面板事件。
   */
  function bindAiEvents() {
    els.aiClose.addEventListener('click', closeAiPanel);
    els.aiNew.addEventListener('click', resetAiConversation);
    els.aiCancel.addEventListener('click', () => {
      const agentApi = window.miniapp && window.miniapp.agent;
      if (state.ai.requestId && agentApi && typeof agentApi.cancel === 'function') {
        setAiNote('正在停止…');
        agentApi.cancel(state.ai.requestId);
      }
    });
    els.aiOpenChat.addEventListener('click', () => {
      const agentApi = window.miniapp && window.miniapp.agent;
      if (!state.ai.sessionId || !agentApi || typeof agentApi.open !== 'function') return;
      Promise.resolve(agentApi.open(state.ai.sessionId)).catch((error) => {
        setAiNote(describeAiError(error), true);
      });
    });
    els.aiForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (state.ai.running) return;
      const question = els.aiInput.value.trim();
      if (!question) {
        setAiNote('请输入问题。', true);
        els.aiInput.focus();
        return;
      }
      const ctx = getAiContext();
      const reference = ctx
        ? ctx.kind === 'selection'
          ? `${ctx.path}:L${ctx.start}-L${ctx.end}`
          : ctx.kind === 'diff'
            ? `${ctx.path} · Git 改动`
            : ctx.kind === 'compare'
              ? `${ctx.path} · 修改对比`
              : ctx.path
        : '';
      const displayText = reference ? `${question}\n\n引用：${reference}` : question;
      const prompt = buildCustomPrompt(question, ctx);
      els.aiInput.value = '';
      openAiPanel();
      void runAgentPrompt(prompt, displayText);
    });
    els.aiInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        els.aiSend.click();
      }
    });
    refreshAiControls();
  }

  /* 修改备注：2026-12-18 15:30，Mavis，
     新增刷新按钮统一处理：重新读取当前会话项目目录，项目切换时应用新项目（同步标题），未切换时按原逻辑刷新目录树与当前文件 */
  /* 修改备注：2026-12-18 21:26，Mavis，
     修复刷新后目录树与主界面项目目录不一致：服务端根目录为所有会话共用，可能已被其他会话改为别的项目；
     刷新时同时核对服务端根目录，并始终以当前会话项目目录校正服务端，失败时不再读取可能不一致的目录 */
  /**
   * 点击刷新按钮：先读取当前会话最新的项目目录；本地或服务端根目录任一与项目目录不一致时
   * 切换到项目目录并同步标题，一致时仅刷新目录树与当前文件。
   */
  async function handleRefreshClick() {
    const session = await tryCurrentSession();
    const nextRoot = session && typeof session.workspaceDir === 'string' ? session.workspaceDir : null;
    if (nextRoot) {
      // 服务端根目录可能被其他会话/窗口改走，不能只比较本地 state.root，否则会读到别的项目的目录树
      let serverRoot = null;
      try {
        const info = await api('/api/root');
        serverRoot = info && typeof info.root === 'string' ? info.root : null;
      } catch {
        serverRoot = null;
      }
      const localNeedsSwitch = !sameRootPath(nextRoot, state.root);
      const serverNeedsSwitch = !sameRootPath(nextRoot, serverRoot);
      if (localNeedsSwitch || serverNeedsSwitch) {
        if (localNeedsSwitch && state.editor && state.editor.active && state.editor.dirty) {
          warnEditorBlocking();
          return;
        }
        try {
          const next = await api('/api/root', {
            method: 'POST',
            body: JSON.stringify({ path: nextRoot, sessionId: session.sessionId || null }),
          });
          const resolvedRoot = next && typeof next.root === 'string' ? next.root : '';
          if (resolvedRoot && state.root && sameRootPath(resolvedRoot, state.root)) {
            // 本地根目录未变（仅服务端被其他会话改走，或仅存在末尾分隔符/链接路径差异）：保留当前视图，仅刷新目录树并回写本地展开/选中状态
            state.rootNote = null;
            await refreshTree({ keepView: true });
            persistState(false);
            return;
          }
          state.rootNote = null;
          await applyRootState(next);
          return;
        } catch (error) {
          // 切换失败时不继续刷新，避免把服务端当前项目（可能与主界面项目不同）的目录树显示出来
          state.rootNote = `无法打开当前会话的项目目录：${describeRootError(error)}`;
          return;
        }
      }
      if (!state.root) return;
      if (state.editor && state.editor.active && state.editor.dirty) warnEditorBlocking();
      await refreshTree({ keepView: true });
      return;
    }
    if (!state.root) return;
    if (state.editor && state.editor.active && state.editor.dirty) warnEditorBlocking();
    await refreshTree({ keepView: true });
  }

  // ---------- 初始化 ----------

  /**
   * 绑定工具栏与页面生命周期事件。
   */
  function bindEvents() {
    if (els.btnPreviewHtml) {
      els.btnPreviewHtml.addEventListener('click', () => toggleHtmlPreview());
    }
    if (els.btnSettings) {
      els.btnSettings.addEventListener('click', () => openSettingsModal());
    }
    if (els.btnOpenFolder) {
      els.btnOpenFolder.addEventListener('click', () => {
        void openFolderPicker();
      });
    }
    /* 修改备注：2026-12-19，Mavis，绑定项目名称右侧 ▶️ 一键运行按钮点击事件 */
    if (els.btnRunProject) {
      els.btnRunProject.addEventListener('click', () => {
        void handleRunProjectClick();
      });
    }
    if (els.folderClose) {
      els.folderClose.addEventListener('click', () => closeFolderModal());
    }
    if (els.folderBackdrop) {
      els.folderBackdrop.addEventListener('click', () => closeFolderModal());
    }
    if (els.folderCancel) {
      els.folderCancel.addEventListener('click', () => closeFolderModal());
    }
    if (els.folderGateCancel) {
      els.folderGateCancel.addEventListener('click', () => closeFolderModal());
    }
    if (els.folderGateOpenSettings) {
      els.folderGateOpenSettings.addEventListener('click', () => {
        closeFolderModal();
        openSettingsModal();
      });
    }
    if (els.folderUp) {
      els.folderUp.addEventListener('click', () => {
        if (state.folder.parent) void loadFolderDirectory(state.folder.parent);
      });
    }
    if (els.folderPathForm) {
      els.folderPathForm.addEventListener('submit', (event) => {
        event.preventDefault();
        const raw = els.folderPathInput ? els.folderPathInput.value.trim() : '';
        if (!raw) {
          setFolderError('请输入目录的绝对路径。');
          if (els.folderPathInput) els.folderPathInput.focus();
          return;
        }
        void loadFolderDirectory(raw);
      });
    }
    if (els.folderSelect) {
      els.folderSelect.addEventListener('click', () => {
        void selectFolderCurrent();
      });
    }
    if (els.settingsClose) {
      els.settingsClose.addEventListener('click', () => closeSettingsModal());
    }
    if (els.settingsBackdrop) {
      els.settingsBackdrop.addEventListener('click', () => closeSettingsModal());
    }
    if (els.prefWrites) {
      els.prefWrites.addEventListener('change', () => {
        void updatePreference('allowFileWrites', els.prefWrites.checked, els.prefWrites);
      });
    }
    if (els.prefScripts) {
      els.prefScripts.addEventListener('change', () => {
        void updatePreference('allowScriptExecution', els.prefScripts.checked, els.prefScripts);
      });
    }
    if (els.prefRoot) {
      els.prefRoot.addEventListener('change', () => {
        void updatePreference('allowCustomRoot', els.prefRoot.checked, els.prefRoot);
      });
    }
    /* 修改备注：2026-12-24，Mavis，绑定「允许保存导出文档」开关 */
    if (els.prefExport) {
      els.prefExport.addEventListener('change', () => {
        void updatePreference('allowExportSave', els.prefExport.checked, els.prefExport);
      });
    }
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      /* 修改备注：2026-12-19，Mavis，Esc 优先关闭代码调用层次图弹窗 */
      if (els.callGraphModal && !els.callGraphModal.hidden) {
        event.preventDefault();
        closeCallGraph();
        return;
      }
      if (els.folderModal && !els.folderModal.hidden) {
        event.preventDefault();
        closeFolderModal();
        return;
      }
      if (els.settingsModal && !els.settingsModal.hidden) {
        event.preventDefault();
        closeSettingsModal();
      }
    });
    /* 修改备注：2026-12-20，Mavis，新增 ⌘+/⌘-（Windows/Linux 为 Ctrl+/Ctrl-）整体界面缩放，⌘0/Ctrl0 恢复 100% */
    document.addEventListener('keydown', (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const zoomIn = event.code === 'Equal' || event.key === '+' || event.key === '=';
      const zoomOut = event.code === 'Minus' || event.key === '-' || event.key === '_';
      const reset = event.code === 'Digit0' || event.key === '0';
      if (!zoomIn && !zoomOut && !reset) return;
      event.preventDefault();
      if (reset) applyUiScale(DEFAULT_UI_SCALE, true);
      else if (zoomIn) applyUiScale(state.uiScale + UI_SCALE_STEP, true);
      else applyUiScale(state.uiScale - UI_SCALE_STEP, true);
    });
    els.btnRefresh.addEventListener('click', () => {
      /* 修改备注：2026-12-18 15:30，Mavis，刷新前先同步当前会话项目目录，切换项目后点击刷新可切到新项目并更新标题 */
      void handleRefreshClick();
    });

    /* 修改备注：2026-12-19，Mavis，顶栏「代码调用层次图」按钮：打开/关闭调用层次图弹窗 */
    if (els.btnCallGraph) {
      els.btnCallGraph.addEventListener('click', () => {
        toggleCallGraph();
      });
    }
    if (els.callGraphClose) {
      els.callGraphClose.addEventListener('click', () => {
        closeCallGraph();
      });
    }
    if (els.callGraphBackdrop) {
      els.callGraphBackdrop.addEventListener('click', () => {
        closeCallGraph();
      });
    }

    if (els.tabFiles) {
      els.tabFiles.addEventListener('click', () => switchSidebarTab('files'));
    }
    if (els.tabGit) {
      els.tabGit.addEventListener('click', () => switchSidebarTab('git'));
    }

    els.chkHidden.addEventListener('change', () => {
      state.showHidden = els.chkHidden.checked;
      persistState(false);
      if (state.search.query) {
        void startSearch(state.search.query);
      } else {
        renderTree();
      }
    });

    els.searchInput.addEventListener('input', onSearchInputChange);
    els.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (searchTimer) {
          clearTimeout(searchTimer);
          searchTimer = null;
        }
        const query = els.searchInput.value.trim();
        if (query) void startSearch(query);
        else clearSearch();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        clearSearch();
        els.searchInput.blur();
      }
    });

    document.addEventListener('selectionchange', () => {
      if (selectionTimer) return;
      selectionTimer = setTimeout(() => {
        selectionTimer = null;
        syncSelectionFromDom();
      }, 100);
    });

    bindAiEvents();

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        persistState(true);
        persistAiState(true);
      }
    });
  }

  /**
   * 启动流程：恢复/解析项目根目录并渲染界面。
   */
  async function init() {
    applyHostTheme();
    bindEvents();
    await loadPreferences();

    let saved = null;
    try {
      saved = await api('/api/state');
    } catch {
      saved = null;
    }
    if (saved) {
      state.showHidden = !!saved.showHidden;
      els.chkHidden.checked = state.showHidden;
      applyUiScale(saved.uiScale, false);
    }

    const session = await tryCurrentSession();
    if (session.workspaceDir) {
      try {
        const next = await api('/api/root', {
          method: 'POST',
          body: JSON.stringify({ path: session.workspaceDir, sessionId: session.sessionId || null }),
        });
        state.rootNote = null;
        await applyRootState(next);
        return;
      } catch (error) {
        state.rootNote = `无法打开当前会话的项目目录：${describeRootError(error)}`;
      }
    } else if (session.note) {
      state.rootNote = session.note;
    }

    if (saved && saved.root) {
      await applyRootState(saved);
      return;
    }

    state.root = null;
    state.file = null;
    state.selection = null;
    /* 修改备注：2026-12-18 15:30，Mavis，无项目根目录时标题回退为应用名 */
    renderProjectTitle(null);
    /* 修改备注：2026-12-19，Mavis，无项目根目录时隐藏 ▶️ 一键运行按钮 */
    void loadProjectRunInfo();
    els.btnRefresh.disabled = true;
    els.searchInput.disabled = true;
    renderTree();
    renderViewer();
    updateAiContextLabel();
  }

  void init();
})();

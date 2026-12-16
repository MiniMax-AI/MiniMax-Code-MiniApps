// @ts-check

/**
 * 把宿主专用的附件标记**解析成结构化附件清单**。
 *
 * ## 为什么需要
 *
 * 主会话里助手发回复时，附件是用宿主专用标记声明的：
 *
 *   <deliver-assets>
 *   <media type="file" src="<本机路径>/example.mjs" name="example.mjs" caption="说明" />
 *   <media type="image" src="<本机路径>/shot.png" />
 *   </deliver-assets>
 *
 * `strip-host-tags.mjs` 会把整块**从正文里删掉**（正文里不该出现裸标签）
 * —— 但那样一来**附件本身也一起没了**：一条只有附件、没有一句话的回复会整条被拒收
 * （EMPTY_TEXT），而带一句话的回复则变成「说了附件、看不见附件」。
 *
 * ⇒ 本模块负责在**剥离之前**先把它读出来，成为消息上的结构化字段 `files`，
 *   由浮窗自己渲染成「文件名 + 类型」的行。
 *
 * ## 边界（不允许越界猜）
 *
 * · 只认 `<deliver-assets>` 块**里面**的 `<media>` / `<file>` ——
 *   正文里用户/助手真写的尖括号（讲 HTML、讲代码）一概不碰。
 * · 属性解析只用「标签内」的文本；标签里出现引号变体也不崩，取不到就跳过这一条。
 * · 上限 20 条：一条回复挂几十个文件时，浮窗只列前 20 条（多出来的不塞爆气泡）。
 *
 * @module miniapp/node/host-attachments
 */

/** 一条消息最多挂多少个附件（超出的截断，防止气泡被撑爆）。 */
export const MAX_FILES_PER_MESSAGE = 20;

/** 后缀 → 类型词。浮窗那一行就显示这个词（比裸后缀有人在读）。 */
const EXT_LABEL = {
  // 代码 / 脚本
  mjs: '脚本', js: '脚本', ts: '脚本', cjs: '脚本', ps1: '脚本', sh: '脚本', bash: '脚本',
  py: '脚本', rb: '脚本', go: '代码', rs: '代码', java: '代码', c: '代码', h: '代码',
  // 文档
  md: '文档', txt: '文本', rst: '文档', adoc: '文档', doc: '文档', docx: '文档', pdf: 'PDF',
  // 表格 / 数据
  csv: '表格', tsv: '表格', xls: '表格', xlsx: '表格', json: '数据', jsonl: '数据',
  yaml: '配置', yml: '配置', toml: '配置', ini: '配置', xml: '数据',
  // 日志 / 补丁（浮窗里**没有预览意义** ⇒ 降级成一行文字）
  log: '日志', out: '日志', err: '日志', trace: '日志', patch: '补丁', diff: '补丁',
  // 图片 / 音视频
  png: '图片', jpg: '图片', jpeg: '图片', gif: '图片', webp: '图片', bmp: '图片', svg: '图片',
  mp4: '视频', mov: '视频', webm: '视频', mkv: '视频',
  mp3: '音频', wav: '音频', m4a: '音频', ogg: '音频', flac: '音频',
  // 压缩包
  zip: '压缩包', gz: '压缩包', tar: '压缩包', '7z': '压缩包', rar: '压缩包',
  // 报告
  html: '页面', htm: '页面',
};

/**
 * 这些后缀在浮窗里**没有预览意义** ⇒ 不画类型徽标，只留一行文字。
 * ⚠️ 判据要靠它：.log / .patch 之类必须降级，不能画成「卡片」。
 * @type {ReadonlySet<string>}
 */
export const NOISY_EXTS = new Set([
  'log', 'out', 'err', 'trace', 'patch', 'diff', 'pid', 'lock', 'tmp', 'bak', 'swp',
]);

/** 宿主 `type` 属性 → 粗类型（解析不到后缀时的兜底）。 */
const HOST_TYPE_LABEL = {
  file: '文件',
  image: '图片',
  video: '视频',
  audio: '音频',
  website: '网页',
  document: '文档',
};

/**
 * 取文件名里的后缀（小写、最多 8 位）。
 * @param {string} name
 * @returns {string}
 */
export function extOf(name) {
  const base = String(name || '').replace(/[?#].*$/, '');
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(base);
  return m ? m[1].toLowerCase() : '';
}

/**
 * 从 `src` / `path` 里取文件名（Windows 反斜杠与 POSIX 斜杠都认）。
 * @param {string} src
 * @returns {string}
 */
export function basenameOf(src) {
  const s = String(src || '').trim();
  if (!s) return '';
  const cut = s.split(/[\\/]/).pop() || '';
  return cut.replace(/[?#].*$/, '');
}

/**
 * 读一个标签里的属性（只处理 `k="v"` / `k='v'` / 裸键）。
 * @param {string} tagText
 * @param {string} key
 * @returns {string}
 */
function attrOf(tagText, key) {
  const re = new RegExp('(?:^|\\s)' + key + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
  const m = re.exec(String(tagText || ''));
  if (!m) return '';
  return String(m[1] ?? m[2] ?? m[3] ?? '').trim();
}

/**
 * 一条附件 → 结构化描述。
 * @param {{name?: string, src?: string, type?: string, caption?: string}} raw
 * @returns {{name: string, ext: string, type: string, kind: string, label: string, noisy: boolean, caption: string} | null}
 */
export function describeFile(raw) {
  const src = String((raw && raw.src) || '');
  const given = String((raw && raw.name) || '').trim();
  const name = given || basenameOf(src);
  if (!name) return null;
  const ext = extOf(name);
  const hostType = String((raw && raw.type) || '').trim().toLowerCase();
  const noisy = NOISY_EXTS.has(ext);
  const label = EXT_LABEL[ext] || HOST_TYPE_LABEL[hostType] || (ext ? ext.toUpperCase() : '文件');
  // ⚠️ kind 给前端做样式分档用（noisy 那一档**不画徽标**）
  const kind = noisy ? 'noisy' : (hostType === 'image' ? 'image' : (hostType === 'website' ? 'link' : 'file'));
  return {
    name: name.slice(0, 180),
    ext: ext.slice(0, 8),
    type: hostType || 'file',
    kind,
    label,
    noisy,
    caption: String((raw && raw.caption) || '').slice(0, 200),
  };
}

/**
 * 从正文里把附件清单读出来。
 *
 * ⚠️ **只读 `<deliver-assets>` 块内部**：正文别处的尖括号一律不碰。
 * ⚠️ **不修改正文**：剥离仍归 `strip-host-tags.mjs`（那边有既有判据）。
 *
 * @param {string} text
 * @returns {Array<{name: string, ext: string, type: string, kind: string, label: string, noisy: boolean, caption: string}>}
 */
export function parseDeliverAssets(text) {
  const raw = String(text ?? '');
  if (!raw) return [];
  const out = [];
  const seen = new Set();
  const blockRe = /<deliver-assets(?:\s[^>]*)?>([\s\S]*?)<\/deliver-assets>/gi;
  let block;
  while ((block = blockRe.exec(raw))) {
    const body = block[1] || '';
    const tagRe = /<(media|file)((?:\s[^>]*)?)\/?>/gi;
    let tag;
    while ((tag = tagRe.exec(body))) {
      const attrs = tag[2] || '';
      const entry = describeFile({
        type: attrOf(attrs, 'type'),
        src: attrOf(attrs, 'src') || attrOf(attrs, 'path') || attrOf(attrs, 'url'),
        name: attrOf(attrs, 'name') || attrOf(attrs, 'title'),
        caption: attrOf(attrs, 'caption') || attrOf(attrs, 'alt'),
      });
      if (!entry) continue;
      const key = entry.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
      if (out.length >= MAX_FILES_PER_MESSAGE) return out;
    }
  }
  return out;
}

/**
 * 附件清单 → 一句话摘要（日志/trace 里用，不进界面）。
 * @param {Array<{name?: string}>} files
 * @returns {string}
 */
export function filesSummary(files) {
  const list = Array.isArray(files) ? files : [];
  if (!list.length) return '';
  return list.map((f) => String((f && f.name) || '')).filter(Boolean).join(', ');
}

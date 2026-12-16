// @ts-check

/**
 * 小球的「本机真实清单」：技能 / 插件 / 资料空间 / 宿主全局权限。
 *
 * ⚠️ **口径**：这里列的**不是占位**，是这台机器上**此刻真实存在**的东西。
 *   - 技能：扫宿主技能目录（内置 / 用户 / 各 Agent / 插件自带），读 SKILL.md 的 frontmatter；
 *   - 插件：扫宿主插件目录里的插件清单文件，再跟宿主自己的 MCP 运行时清单对齐，
 *     看这个插件的 MCP 服务此刻**是不是真的挂着**、挂着几个工具；
 *   - 资料空间：扫本机的任务空间目录（每个空间一份 meta.json），
 *     列出里面的真实文件（artifacts/ 与 context.md）；
 *   - 宿主全局权限：读宿主 config.yaml 里的 permissionMode（跟随全局那一档要看它）。
 *
 * 判据都写在**这一层**，UI 只负责显示 —— 这样「哪些本轮真的可用」是能验的，
 * 而不是页面上写死的文案。
 *
 * @module miniapp/node/inventory
 */

import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, basename, dirname, extname } from 'node:path';

/** 技能来源：内置 / 用户 / 某个 Agent 专属 / 某个插件自带。 */
export const SKILL_SOURCES = ['builtin', 'user', 'agent', 'plugin'];

/** 插件目录里可能出现的清单文件名（小球自己也是这种结构）。 */
const PLUGIN_MANIFESTS = ['.minimax-plugin/plugin.json', 'plugin.json'];

/** 插件目录里表示「MCP 服务清单」的文件名。 */
const PLUGIN_MCP_MANIFESTS = ['servers.mcp.json', '.minimax-plugin/servers.mcp.json'];

/**
 * 定位宿主数据目录（就是那个 .minimax）。
 *
 * ⚠️ **不能靠 pluginRoot 往上翻**：发布出去的运行时包落在临时目录
 *   （宿主的临时发布目录 /package），从那儿翻出来的
 *   「上两级」根本不是宿主数据目录。
 *   稳定的那条路是 **dataDir**：宿主给插件分的数据区永远在
 *   <宿主数据目录>\v2\plugin-data\... 底下，往上三层正好回到宿主数据目录。
 *
 * @param {{dataDir?: string, pluginRoot?: string}} params
 * @returns {Promise<string>}
 */
/**
 * **只认「从 dataDir 往上找到的」那个宿主目录**（**不**回落 ~/.minimax）。
 *
 * ⚠️ **为什么要有这条**（2026-11-27 · F2）：
 *   resolveHostHome 在 dataDir 找不到标志时，会**回落当前用户的 ~/.minimax**
 *   ⇒ 自检里的**临时数据目录**会被判到**真机器**上 ⇒
 *   「这条会话在本机存不存在」这条判据就对着真机器回答 ⇒
 *   假的会话 id 被误判成「失效」⇒ 用户钉的会话被清掉。
 *   ⇒ 需要「严格判存在不存在」的地方必须用这条；
 *     **判不出来就不动**（宁可不清，也不要误清）。
 *
 * @param {{dataDir?: string}} params
 * @returns {Promise<string>} 找不到就是空串（**不是** ~/.minimax）
 */
export async function resolveHostHomeStrict({ dataDir } = {}) {
  const dir = String(dataDir || '').trim();
  if (!dir) return '';
  let cur = dir;
  for (let i = 0; i < 6; i += 1) {
    if (await hasMarker(cur, 'config.yaml')) return cur;
    if (await hasMarker(cur, 'v2')) return cur;
    const parent = dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return '';
}

export async function resolveHostHome({ dataDir, pluginRoot } = {}) {
  const candidates = [];
  const dir = String(dataDir || '').trim();
  if (dir) {
    // ⚠️ **一层一层往上找，别拍脑袋减几段**：
    //   宿主数据目录的标志是它下面有 v2\ 或 config.yaml。
    //   (减固定层数在别的布局下会指错地方 —— 自检用的是临时目录。)
    let cur = dir;
    for (let i = 0; i < 6; i += 1) {
      candidates.push(cur);
      const parent = dirname(cur);
      if (!parent || parent === cur) break;
      cur = parent;
    }
  }
  try {
    const hd = homedir();
    if (hd) candidates.push(join(hd, '.minimax'));
  } catch {
    /* 取不到就算了 */
  }
  // ⚠️ **分两轮找**：先找带 config.yaml 的（那才是宿主数据目录），
  //   找不到再退而求其次找带 v2 的。
  //   （一轮里混着判会把 v2\plugin-data 这种中间层当成宿主目录。）
  for (const candidate of candidates) {
    if (await hasMarker(candidate, 'config.yaml')) return candidate;
  }
  for (const candidate of candidates) {
    if (await hasMarker(candidate, 'v2')) return candidate;
  }
  return candidates[0] || '';
}

/**
 * 这个目录底下有没有那个标志？
 * @param {string} dir
 * @param {string} marker
 * @returns {Promise<boolean>}
 */
async function hasMarker(dir, marker) {
  if (!dir) return false;
  try {
    await stat(join(dir, marker));
    return true;
  } catch {
    return false;
  }
}

/**
 * 读 SKILL.md 的 frontmatter（只要 name 和 description，够用了）。
 * @param {string} text
 * @returns {{name: string, description: string}}
 */
export function parseFrontmatter(text) {
  const out = { name: '', description: '' };
  const src = String(text || '');
  if (!src.startsWith('---')) return out;
  const end = src.indexOf('\n---', 3);
  if (end < 0) return out;
  const block = src.slice(3, end);
  for (const line of block.split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const key = m[1].toLowerCase();
    let value = m[2].trim();
    if (value.startsWith('>') || value.startsWith('|')) {
      value = value.slice(1).trim();
    }
    value = value.replace(/^["']|["']$/g, '').trim();
    if (key === 'name') out.name = value;
    if (key === 'description') out.description = value;
  }
  return out;
}

/**
 * 一个目录是不是技能目录（有 SKILL.md）。
 * @param {string} dir
 * @returns {Promise<{name: string, description: string} | null>}
 */
async function readSkillMeta(dir) {
  for (const file of ['SKILL.md', 'skill.md']) {
    try {
      const raw = await readFile(join(dir, file), 'utf8');
      const meta = parseFrontmatter(raw);
      return {
        name: meta.name || basename(dir),
        description: meta.description,
      };
    } catch {
      /* 试下一个文件名 */
    }
  }
  return null;
}

/**
 * 列出宿主技能目录下的技能。
 * @param {string} root
 * @returns {Promise<string[]>}
 */
async function listDirs(root) {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

/**
 * 列出本机已安装的技能，并标出**本轮真的能不能用**。
 *
 * 判据（都来自宿主自己的目录结构，不是猜的）：
 *  - 内置技能（.builtin-skills）：宿主自带，任何会话都能用；
 *  - 用户技能（skills）：用户装的，任何会话都能用；
 *  - Agent 专属技能（agents\<agent>\skills）：**只有那个 Agent 的会话能用**；
 *  - 插件技能（plugins\<plugin>\skills）：随插件，插件装了就能用。
 *
 * @param {{homeDir: string, agentName?: string, primaryAgent?: string}} params
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
export async function listSkills({ homeDir, agentName, primaryAgent } = {}) {
  const skills = [];
  const agent = String(agentName || '').trim();
  const primary = String(primaryAgent || '').trim();

  const roots = [
    { dir: join(homeDir, '.builtin-skills'), source: 'builtin', owner: '' },
    { dir: join(homeDir, 'skills'), source: 'user', owner: '' },
  ];
  for (const name of await listDirs(join(homeDir, 'agents'))) {
    roots.push({ dir: join(homeDir, 'agents', name, 'skills'), source: 'agent', owner: name });
  }
  for (const name of await listDirs(join(homeDir, 'plugins'))) {
    roots.push({ dir: join(homeDir, 'plugins', name, 'skills'), source: 'plugin', owner: name });
  }

  for (const root of roots) {
    for (const name of await listDirs(root.dir)) {
      const dir = join(root.dir, name);
      const meta = await readSkillMeta(dir);
      if (!meta) continue;
      let available = true;
      let reason = '';
      if (root.source === 'agent') {
        available = (!!agent && root.owner === agent) || (!!primary && root.owner === primary);
        reason = available
          ? ('属于 ' + root.owner + ' Agent，这条会话用得到')
          : ('只属于 ' + root.owner + ' Agent，Bunny 这条会话用不到');
      } else if (root.source === 'plugin') {
        reason = '随插件 ' + root.owner + ' 安装';
      } else if (root.source === 'builtin') {
        reason = '宿主内置技能，任何会话都能用';
      } else {
        reason = '用户自己装的技能，任何会话都能用';
      }
      skills.push({
        id: root.source + ':' + (root.owner ? root.owner + '/' : '') + name,
        name: meta.name || name,
        // ⚠️ **displayName 就是技能的真实名字**（引用时用的那个）——
        //   技能目录里没有图标文件，图标统一走宿主那种「文档小图标」。
        displayName: meta.name || name,
        iconKind: 'doc',
        dirName: name,
        // ⚠️ **引用名**：插件技能在宿主里是「插件名:技能名」，
        //   别的技能直接用技能名 —— 点选之后插进输入框的就是它。
        ref: root.source === 'plugin'
          ? (root.owner + ':' + (meta.name || name))
          : (meta.name || name),
        description: meta.description,
        source: root.source,
        owner: root.owner,
        available,
        reason,
      });
    }
  }
  skills.sort((a, b) => {
    if (a.available !== b.available) return a.available ? -1 : 1;
    if (a.source !== b.source) return a.source < b.source ? -1 : 1;
    return a.name < b.name ? -1 : 1;
  });
  return skills;
}

/**
 * 读宿主自己的 MCP 运行时清单：哪些 MCP 服务此刻真的挂着、各挂几个工具。
 * @param {string} homeDir
 * @returns {Promise<Array<{server: string, plugin: string, tools: string[]}>>}
 */
export async function listRuntimeMcpServers(homeDir) {
  const out = [];
  let raw = '';
  try {
    raw = await readFile(join(homeDir, 'mcp-runtime-names.json'), 'utf8');
  } catch {
    return out;
  }
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  const servers = Array.isArray(parsed?.servers) ? parsed.servers : [];
  for (const item of servers) {
    let plugin = '';
    let server = String(item?.segment || item?.raw || '');
    try {
      const key = JSON.parse(String(item?.key || ''));
      if (Array.isArray(key) && key[0] === 'plugin') {
        plugin = String(key[2] || '');
        server = String(key[3] || server);
      }
    } catch {
      /* 不是 plugin 来源就算了 */
    }
    const tools = (Array.isArray(item?.tools) ? item.tools : [])
      .map((t) => String(t?.raw || ''))
      .filter(Boolean);
    out.push({ server, plugin, tools });
  }
  return out;
}

/**
 * 图标的 MIME（按扩展名）。
 * @param {string} file
 * @returns {string}
 */
export function mimeOf(file) {
  const ext = extname(String(file || '')).replace('.', '').toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'svg') return 'image/svg+xml';
  if (ext === 'gif') return 'image/gif';
  return 'application/octet-stream';
}

/**
 * 从插件目录里翻一个**像样的显示名**。
 *
 * ⚠️ **逐级取，全部来自插件自己的文件**（客户端不许硬编）：
 *   ① 清单里的 displayName（最准）；
 *   ② 宿主官方插件缓存里的中文名（宿主菜单上显示的就是它）；
 *   ③ 插件 README 的一级标题（很多插件的 H1 就是中文名，例如「影片工坊 Filmcraft」）；
 *   ④ 插件描述的第一句（短且含中文才算，例如「mcode 中文汉化 v0.2」）；
 *   ⑤ 都没有 ⇒ 只能用 id（这时候**不装样子**，宁可显示 id 也不编一个名字）。
 *
 * @param {{dir: string, manifest: any, officialDisplayName: string, id: string}} params
 * @returns {string}
 */
export async function pluginDisplayTitle({ dir, manifest, officialDisplayName, id }) {
  const own = String(manifest?.displayName || '').trim();
  if (own) return own;
  const official = String(officialDisplayName || '').trim();
  if (official) return official;
  // ③ README 的一级标题
  for (const file of ['README.md', 'readme.md', 'README.MD']) {
    try {
      const raw = await readFile(join(dir, file), 'utf8');
      const h1 = /^#\s+(.+)$/m.exec(raw);
      const title = h1 ? String(h1[1]).trim() : '';
      if (title && title !== id && title.length <= 40) return title;
    } catch {
      /* 试下一个 */
    }
  }
  // ④ 描述的第一句（短 + 含中文）
  const desc = String(manifest?.description || '').trim();
  if (desc && /[\u4e00-\u9fa5]/.test(desc)) {
    const head = desc.split(/[\uff0c\u3002\uff1b;\uff1a:\uff08(\u2014-]/)[0].trim();
    if (head && head.length <= 16 && head !== id) return head;
  }
  return String(manifest?.name || id || '');
}

/**
 * 列宿主**官方插件缓存**里的插件。
 *
 * ⚠️ **为什么要有这一份**：宿主自己的插件菜单里那些「节点画布 / 浏览器控制 /
 *   电脑操控 / Excel / 图片生成 …」的**中文显示名和彩色图标**就存在这儿
 *   （<宿主数据目录>/v2/plugin-cache/official/<sha>/.minimax-plugin/plugin.json）。
 *   只扫 <宿主数据目录>/plugins 的话，拿到的是英文目录名（chunsheng-guide、
 *   cloudbase 这种），显示名和图标全丢 ⇒ 二级菜单跟宿主对不上。
 *
 * @param {{homeDir: string}} params
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
export async function listOfficialPlugins({ homeDir } = {}) {
  const out = [];
  const root = join(homeDir, 'v2', 'plugin-cache', 'official');
  for (const dirName of await listDirs(root)) {
    const dir = join(root, dirName);
    let manifest = null;
    for (const rel of PLUGIN_MANIFESTS) {
      try {
        manifest = JSON.parse(await readFile(join(dir, rel), 'utf8'));
        break;
      } catch {
        /* 试下一个 */
      }
    }
    if (!manifest) continue;
    const id = String(manifest.name || '').trim();
    if (!id) continue;
    // 图标：清单里写着 icon 就用那个；否则在目录里找一个常见图标名
    let iconAbs = '';
    let iconMime = '';
    const candidates = [String(manifest.icon || '').trim(), 'icon.png', 'icon.webp'];
    for (const rel of candidates) {
      if (!rel) continue;
      const abs = join(dir, rel);
      const st = await stat(abs).catch(() => null);
      if (st && st.isFile()) {
        iconAbs = abs;
        iconMime = mimeOf(rel);
        break;
      }
    }
    out.push({
      id,
      name: id,
      displayName: String(manifest.displayName || manifest.name || id),
      description: String(manifest.description || '').slice(0, 400),
      version: String(manifest.version || ''),
      iconAbs,
      iconMime,
      source: 'official',
      installed: false,
    });
  }
  return out;
}

/**
 * 列出本机已安装的插件，带**真实状态**（版本、MCP 服务挂没挂、挂几个工具、自带几个技能）。
 * @param {{homeDir: string}} params
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
export async function listPlugins({ homeDir } = {}) {
  const runtime = await listRuntimeMcpServers(homeDir);
  // ⚠️ **官方插件缓存先读**：宿主菜单上的中文显示名和图标就在这儿，
  //   本地插件的名字/图标要跟它对齐（本地清单没写 displayName 时用它兜底）。
  const official = await listOfficialPlugins({ homeDir });
  const plugins = [];
  for (const name of await listDirs(join(homeDir, 'plugins'))) {
    // _archive / _pr-work / *.bak 是工作残留，不是「装着的插件」
    if (name.startsWith('_') || name.endsWith('.bak')) continue;
    const dir = join(homeDir, 'plugins', name);
    let manifest = null;
    for (const rel of PLUGIN_MANIFESTS) {
      try {
        manifest = JSON.parse(await readFile(join(dir, rel), 'utf8'));
        break;
      } catch {
        /* 试下一个 */
      }
    }
    const skillNames = await listDirs(join(dir, 'skills'));
    const skillCount = skillNames.length;
    const mcpServers = [];
    for (const rel of PLUGIN_MCP_MANIFESTS) {
      try {
        const parsed = JSON.parse(await readFile(join(dir, rel), 'utf8'));
        const servers = Array.isArray(parsed?.servers) ? parsed.servers
          : (parsed?.server ? [parsed.server] : []);
        for (const s of servers) {
          const serverName = typeof s === 'string' ? s : String(s?.server || s?.name || '');
          if (serverName) mcpServers.push(serverName);
        }
      } catch {
        /* 没有 MCP 清单就当没有 */
      }
    }
    // ⚠️ 宿主运行时清单里**同一个服务可能被登记两遍**（本机实测：ai-node-canvas 的
    //   canvas 出现两次，工具名一模一样、只是顺序不同）⇒ 按服务名合并、工具名去重，
    //   别把「9 个工具」报成 18 个，也别在气泡里把同一句显示两遍。
    const liveByServer = new Map();
    for (const entry of runtime.filter((r) => r.plugin === name)) {
      const serverName = String(entry.server || '');
      if (!serverName) continue;
      const tools = Array.isArray(entry.tools) ? entry.tools : [];
      const prev = liveByServer.get(serverName);
      if (!prev) {
        liveByServer.set(serverName, { server: serverName, tools: tools.slice() });
        continue;
      }
      for (const tool of tools) {
        if (prev.tools.indexOf(tool) < 0) prev.tools.push(tool);
      }
    }
    const live = Array.from(liveByServer.values());
    const liveTools = live.reduce((acc, r) => acc + r.tools.length, 0);
    // 图标：先看清单里写的，再看目录里常见的几个名字
    let iconAbs = '';
    let iconMime = '';
    for (const rel of [String(manifest?.icon || '').trim(), 'icon.png', 'icon.webp']) {
      if (!rel) continue;
      const abs = join(dir, rel);
      const st = await stat(abs).catch(() => null);
      if (st && st.isFile()) {
        iconAbs = abs;
        iconMime = mimeOf(rel);
        break;
      }
    }
    const officialHit = official.find((o) => o.id === name);
    const title = await pluginDisplayTitle({
      dir,
      manifest,
      officialDisplayName: officialHit ? officialHit.displayName : '',
      id: name,
    });
    plugins.push({
      id: name,
      name: String(manifest?.name || name),
      displayName: title || String(manifest?.name || name),
      version: String(manifest?.version || ''),
      description: String(manifest?.description || '').slice(0, 400),
      mcpServers,
      liveServers: live.map((r) => r.server),
      live: live.map((r) => ({ server: r.server, tools: r.tools })),
      liveTools,
      skillCount,
      connected: live.length > 0,
      iconAbs,
      iconMime,
      source: 'installed',
      installed: true,
    });
  }

  // ---------- 和宿主官方插件缓存合并 ----------
  //
  // ⚠️ **为什么要合并**：宿主自己的插件菜单列的是**官方插件**（节点画布 / 浏览器控制 /
  //   电脑操控 / Excel / 图片生成 …），中文显示名和彩色图标都在官方缓存里。
  //   只列本地 plugins 目录 ⇒ 显示的是英文目录名、图标全丢。
  //   合并后：官方那批带中文名和真图标，本地自己装的那批保留本地的名字和图标。
  const merged = official.map((o) => ({ ...o, official: true, installed: false }));
  for (const p of plugins) {
    const at = merged.findIndex((x) => x.id === p.id);
    if (at < 0) {
      merged.push({ ...p, official: false });
      continue;
    }
    merged[at] = {
      ...merged[at],
      ...p,
      // 显示名：本地清单有就用本地的，没有就退回官方缓存里的中文名
      displayName: String(p.displayName || merged[at].displayName || p.id),
      // 图标：本地目录里有就用本地的
      iconAbs: p.iconAbs || merged[at].iconAbs || '',
      iconMime: p.iconMime || merged[at].iconMime || '',
      official: true,
      installed: true,
    };
  }
  // ⚠️ **排序照宿主**：官方那批在前（按插件 id 排：ai-node-canvas → browser-use → computer-use
  //   → excel → image-generation …，显示出来就是「节点画布 → 浏览器控制 → 电脑操控 → Excel →
  //   图片生成」，跟宿主菜单逐字一致），本地自己装的接在后面（按 id 排）。
  merged.sort((a, b) => {
    const ao = a.official ? 0 : 1;
    const bo = b.official ? 0 : 1;
    if (ao !== bo) return ao - bo;
    return a.id < b.id ? -1 : 1;
  });
  return merged;
}

/**
 * 列出本机资料空间（任务空间）里的真实文件。
 *
 * ⚠️ **实测口径**：宿主那个云端资料空间接口在这台机器上是 404
 *   （space_list / space_quota 都回 UPSTREAM 404），Mini App 运行时也调不到它。
 *   本机能用的是**任务空间**这份真实目录：<宿主数据目录>\bunny\spaces\<空间>\，
 *   里面每个空间有 meta.json（空间名）和 artifacts/（真实产物文件）。
 *   所以「从资料空间添加文件」在这里落地为：**列出这些真实文件，选中即落到附件**。
 *
 * @param {{homeDir: string, limit?: number}} params
 * @returns {Promise<{spaces: Array<Record<string, unknown>>, files: Array<Record<string, unknown>>}>}
 */
export async function listSpaceFiles({ homeDir, limit = 200 } = {}) {
  const root = join(homeDir, 'bunny', 'spaces');
  const spaces = [];
  const files = [];
  for (const id of await listDirs(root)) {
    const dir = join(root, id);
    let meta = {};
    try {
      meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'));
    } catch {
      meta = {};
    }
    spaces.push({
      id,
      name: String(meta.space_name || meta.spaceName || id),
      goal: String(meta.goal || ''),
      status: String(meta.status || ''),
    });
    const stack = [dir];
    while (stack.length) {
      const cur = stack.pop();
      let entries = [];
      try {
        entries = await readdir(cur, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = join(cur, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === '.git') continue;
          stack.push(full);
          continue;
        }
        if (!entry.isFile()) continue;
        let info = null;
        try {
          info = await stat(full);
        } catch {
          continue;
        }
        const rel = full.slice(dir.length).replace(/^[\\/]+/, '').split('\\').join('/');
        files.push({
          spaceId: id,
          spaceName: String(meta.space_name || id),
          path: rel,
          absPath: full,
          name: entry.name,
          ext: extname(entry.name).replace('.', '').toLowerCase(),
          size: Number(info.size) || 0,
          mtime: Number(info.mtimeMs) || 0,
        });
      }
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return { spaces, files: files.slice(0, Math.max(1, limit)) };
}

/**
 * 读宿主全局权限模式（config.yaml 里的 permissionMode）。
 *
 * ⭐ 「跟随全局」那一档靠它：不是「不干预」的托词，而是**真去读宿主当前是什么模式**，
 *   再决定要不要先问一句。
 *
 * @param {{homeDir: string}} params
 * @returns {Promise<{permissionMode: string, source: string, raw: string}>}
 */
export async function readGlobalPermission({ homeDir } = {}) {
  const fallback = { permissionMode: '', source: '', raw: '' };
  let raw = '';
  try {
    raw = await readFile(join(homeDir, 'config.yaml'), 'utf8');
  } catch {
    return fallback;
  }
  const m = /^permissionMode:\s*([A-Za-z_]+)\s*$/m.exec(raw);
  if (!m) return fallback;
  return { permissionMode: m[1], source: 'config.yaml', raw: m[1] };
}

/**
 * 给页面用的清单：**本机绝对路径一律不出服务端**。
 *
 * ⚠️ 插件图标在服务端是本地文件路径（iconAbs），页面只能拿到一个相对地址
 *   （/api/plugin-icon?plugin=xxx）—— 绝对路径不外传。
 *
 * @param {any} inv
 * @returns {any}
 */
export function publicInventory(inv) {
  const list = Array.isArray(inv?.plugins) ? inv.plugins : [];
  return {
    ...inv,
    plugins: list.map((p) => ({
      id: String(p.id || ''),
      name: String(p.name || ''),
      displayName: String(p.displayName || p.name || p.id || ''),
      description: String(p.description || ''),
      version: String(p.version || ''),
      mcpServers: Array.isArray(p.mcpServers) ? p.mcpServers : [],
      liveServers: Array.isArray(p.liveServers) ? p.liveServers : [],
      live: Array.isArray(p.live) ? p.live : [],
      liveTools: Number(p.liveTools) || 0,
      skillCount: Number(p.skillCount) || 0,
      connected: !!p.connected,
      source: String(p.source || ''),
      official: !!p.official,
      installed: !!p.installed,
      iconMime: String(p.iconMime || ''),
      // ⚠️ **有没有图标、图标地址是什么，由服务端说了算**：客户端只管显示
      iconUrl: p.iconAbs ? ('/api/plugin-icon?plugin=' + encodeURIComponent(String(p.id || ''))) : '',
    })),
    skills: (Array.isArray(inv?.skills) ? inv.skills : []).map((s) => ({
      ...s,
      displayName: String(s.displayName || s.name || ''),
      iconKind: String(s.iconKind || 'doc'),
    })),
  };
}

/**
 * 汇总一份清单（页面上「技能 / 插件 / 资料空间 / 环境变量」四个面板都吃它）。
 * @param {{homeDir: string, agentName?: string, primaryAgent?: string, dataDir?: string,
 *          pluginId?: string, targetSessionId?: string, env?: Record<string, string|undefined>}} params
 * @returns {Promise<Record<string, unknown>>}
 */
export async function collectInventory(params) {
  const homeDir = params.homeDir || '';
  const [skills, plugins, space, global] = await Promise.all([
    listSkills({ homeDir, agentName: params.agentName, primaryAgent: params.primaryAgent }),
    listPlugins({ homeDir }),
    listSpaceFiles({ homeDir }),
    readGlobalPermission({ homeDir }),
  ]);
  const env = params.env || {};
  const envKeys = Object.keys(env)
    .filter((k) => /^(MINIMAX_|MCODEX_|PLUGIN_|MCODE_)/i.test(k))
    .filter((k) => !/(TOKEN|KEY|SECRET|PASSWORD|COOKIE|AUTH)/i.test(k))
    .sort();
  return {
    homeDir,
    skills,
    plugins,
    space,
    global,
    env: {
      keys: envKeys,
      dataDir: String(params.dataDir || ''),
      pluginId: String(params.pluginId || ''),
      targetSessionId: String(params.targetSessionId || ''),
    },
  };
}

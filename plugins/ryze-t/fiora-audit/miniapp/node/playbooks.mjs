// 结构化 playbook：经验以数据存在，按语言 / 画像 / 关键词检索，最多向 prompt 注入 3 条。
// 自定义条目可放在 <dataDir>/playbooks.json（数组或 { playbooks: [...] }），不需要改 prompt。
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const PLAYBOOK_LIMIT = 3;

export const BUILTIN_PLAYBOOKS = [
  {
    id: 'shared-sink-surfaces',
    title: '共享 sink 反查其他触发面',
    hint: '确认反序列化/代码执行 sink 后，反查共享该 helper 的所有调用方与接收同格式载荷的入口（report/catalog/compile 等），不要停在首个入口。',
    languages: ['ruby', 'clojure', 'java'],
    keywords: ['FromDataConverter', 'class_eval', 'FormatHandler', 'from_data_hash', '反序列化', 'deser', 'rce', 'jruby'],
    weight: 5,
  },
  {
    id: 'auth-wrapper-branches',
    title: '路由分支是否都经过鉴权包装',
    hint: '检查 handler 的每个分支：早退或直接调用内部 handler 的路径可能漏掉 wrap-with-authorization-check，尤其 query 参数触发的旁路。',
    languages: ['clojure', 'java', 'ruby', 'javascript', 'typescript', 'go', 'python'],
    keywords: ['auth', 'authorization', 'wrap-with-authorization', 'auth.conf', '鉴权', '认证'],
    weight: 4,
  },
  {
    id: 'query-param-path-join',
    title: '查询参数直接拼路径',
    hint: '查询参数进入文件路径时核对规范化与目录包含校验，并确认 HTTP 层是否真的阻止了 ../ 与编码穿越。',
    languages: ['clojure', 'java', 'ruby', 'go', 'python', 'javascript', 'typescript'],
    keywords: ['path', 'file_content', 'file-response', '路径', 'traversal', 'project'],
    weight: 3,
  },
  {
    id: 'default-deny-same-payload',
    title: '默认 deny 的同类入口也要记录',
    hint: '即使入口在默认 auth.conf 下 deny，只要接受同类反序列化/编译载荷，就记录为同根因触发面，供修复核对和自定义配置评审。',
    languages: ['clojure', 'ruby', 'java'],
    keywords: ['auth.conf', 'deny', 'compile', 'catalog', '反序列化', 'FromDataConverter'],
    weight: 3,
  },
  {
    id: 'scope-submodules',
    title: '依赖子模块/运行时库覆盖',
    hint: '先确认 git 子模块、vendor 运行时库是否在扫描范围内；核心 sink 常位于未初始化的子模块，空目录不等于干净。',
    languages: ['ruby', 'clojure', 'java', 'go', 'python', 'javascript', 'typescript'],
    keywords: ['submodule', 'jruby', 'puppet', 'vendor', '依赖'],
    weight: 4,
  },
  {
    id: 'dynamic-format-deser',
    title: '多格式反序列化入口',
    hint: '同一反序列化 helper 常被多个格式/入口复用（JSON/YAML/PSON/Marshal），确认一个后逐个检查其余格式与调用方。',
    languages: ['ruby', 'clojure', 'java', 'python', 'go', 'javascript', 'typescript'],
    keywords: ['FromDataConverter', 'Marshal', 'YAML', 'PSON', 'FormatHandler', '反序列化', 'deser'],
    weight: 3,
  },
  {
    id: 'file-write-to-execution-chain',
    title: '文件写入/上传连接到加载执行',
    hint: '发现任意文件写入、上传或路径穿越后，继续查找谁会加载/执行该路径（require/import、模板、插件、反序列化、cron、启动脚本），证明从写原语到执行或读取敏感文件的最后一跳。',
    languages: ['ruby', 'clojure', 'java', 'python', 'go', 'javascript', 'typescript'],
    keywords: ['upload', 'write', 'file_put', 'File.write', 'send_file', 'load', 'require', 'include', '插件', '上传', '文件写', '路径穿越'],
    weight: 4,
  },
  {
    id: 'ssrf-to-internal-asset',
    title: 'SSRF 连接到内网/元数据/管理面',
    hint: '确认 URL 可控后，核对协议/重定向/DNS 绕过与响应回显，并寻找可触达的元数据服务、管理端口、内网 API 或可读取本地文件的协议处理器，判断是否能拿到凭证或进一步执行。',
    languages: ['ruby', 'clojure', 'java', 'python', 'go', 'javascript', 'typescript'],
    keywords: ['ssrf', 'http.Get', 'fetch', 'axios', 'requests.get', 'proxy', 'redirect', 'metadata', '内网', '元数据', '重定向'],
    weight: 4,
  },
  {
    id: 'deser-loader-gadget',
    title: '反序列化/解析加载器连接到代码执行',
    hint: '看到 unserialize/readObject/pickle/yaml.load/Marshal 等加载器时，核查是否允许任意类型、过滤器是否缺失，并沿共享 helper、类构造、回调或表达式求值追到代码执行、文件写入或数据泄露。',
    languages: ['ruby', 'clojure', 'java', 'python', 'go', 'javascript', 'typescript'],
    keywords: ['unserialize', 'deserialize', 'readObject', 'ObjectInputStream', 'pickle', 'yaml.load', 'Marshal', 'FromDataConverter', '反序列化', '加载器'],
    weight: 4,
  },
  {
    id: 'auth-resource-ownership',
    title: '入口鉴权之外还要查资源归属',
    hint: '鉴权通过不代表越权不存在：检查路径/查询参数中的对象 ID 是否绑定当前用户或租户，以及内部服务是否用高权限凭证替外部调用方代理操作（混淆代理）。',
    languages: ['ruby', 'clojure', 'java', 'python', 'go', 'javascript', 'typescript'],
    keywords: ['auth', 'authorization', 'tenant', 'owner', 'user_id', 'idor', '越权', '鉴权', '租户', '混淆代理'],
    weight: 3,
  },
  {
    id: 'verification-boundary',
    title: '区分源码确认与动态验证',
    hint: '把静态证据与真实组件验证分开表述；没有运行真实服务/组件时明确标注未验证边界，不把模拟或子集验证说成端到端验证。',
    languages: ['ruby', 'clojure', 'java', 'go', 'python', 'javascript', 'typescript'],
    keywords: ['验证', 'docker', 'rce', '影响', 'proof'],
    weight: 2,
  },
];

export async function loadPlaybooks(dataDir) {
  const map = new Map(BUILTIN_PLAYBOOKS.map((p) => [p.id, { ...p, enabled: true }]));
  if (dataDir) {
    // 自动进化仅生成建议；未经验证的建议不改变默认审计行为。
    for (const name of ['playbooks.json']) {
      try {
        const raw = JSON.parse(await readFile(join(dataDir, name), 'utf8'));
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.playbooks) ? raw.playbooks : [];
        for (const item of list) {
          if (!item || typeof item.id !== 'string' || typeof item.hint !== 'string' || !item.hint.trim()) continue;
          const id = item.id.trim().slice(0, 64);
          const base = map.get(id) ?? {};
          map.set(id, {
            ...base,
            ...item,
            id,
            title: String(item.title ?? base.title ?? id).slice(0, 80),
            hint: String(item.hint).trim().slice(0, 240),
            languages: Array.isArray(item.languages) ? item.languages.map(String) : (base.languages ?? []),
            keywords: Array.isArray(item.keywords) ? item.keywords.map(String) : (base.keywords ?? []),
            weight: Number.isFinite(Number(item.weight)) ? Number(item.weight) : (base.weight ?? 2),
            enabled: item.enabled !== false,
          });
        }
      } catch { /* 可选的 playbook 数据文件 */ }
    }
  }
  return [...map.values()].slice(0, 64);
}

export function selectPlaybooks(playbooks, { profile, text = '', languages = [], limit = PLAYBOOK_LIMIT } = {}) {
  const max = Math.max(0, Math.min(Number(limit) || 0, PLAYBOOK_LIMIT));
  const detected = new Set((languages ?? []).map((x) => String(x).toLowerCase()));
  const hay = [
    text,
    profile?.summary,
    ...(profile?.stack ?? []),
    ...(profile?.entry_surfaces ?? []),
    ...(profile?.hunting_priorities ?? []).map((h) => h?.focus ?? ''),
  ].filter(Boolean).join('\n').toLowerCase();
  const scored = [];
  for (const p of playbooks) {
    if (!p || p.enabled === false) continue;
    const langs = (p.languages ?? []).map((x) => String(x).toLowerCase());
    const langHit = langs.some((l) => detected.has(l));
    const kwHits = (p.keywords ?? []).filter((k) => String(k).trim() && hay.includes(String(k).toLowerCase())).length;
    if (!langHit && kwHits === 0) continue;
    const score = (Number(p.weight) || 2) + (langHit ? 2 : 0) + Math.min(kwHits, 3) * 2;
    scored.push({ p, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || String(a.p.id).localeCompare(String(b.p.id)))
    .slice(0, max)
    .map((x) => x.p);
}

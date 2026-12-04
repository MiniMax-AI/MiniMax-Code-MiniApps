// 流水线配置：方向、关键 token、工具来源。都在 pipeline.config.json 里改，代码不动。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url))); // miniapp/node
const CONFIG_FILE = path.join(NODE_DIR, 'pipeline.config.json');
const PACKAGE_TOOLS = path.join(NODE_DIR, 'tools');

const DEFAULTS = {
  directions: [
    { id: 'A', name: '方向 A', entry: 'index.html', css: 'assets/css/site.css', note: '站点当前的设计方向' },
  ],
  keyTokens: [
    { name: '--accent', label: '强调色' },
    { name: '--bg', label: '底色' },
    { name: '--text', label: '主文字' },
  ],
  tools: { source: 'package' },
};

function readConfig() {
  if (!fs.existsSync(CONFIG_FILE)) return DEFAULTS;
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return {
      ...DEFAULTS,
      ...raw,
      directions: Array.isArray(raw.directions) && raw.directions.length ? raw.directions : DEFAULTS.directions,
      keyTokens: Array.isArray(raw.keyTokens) && raw.keyTokens.length ? raw.keyTokens : DEFAULTS.keyTokens,
      tools: { ...DEFAULTS.tools, ...(raw.tools ?? {}) },
    };
  } catch {
    return DEFAULTS;
  }
}

export const config = readConfig();

export const DIRECTIONS = Object.fromEntries(
  config.directions.map((d) => [d.id, { ...d, id: d.id }]),
);

export const KEY_TOKENS = config.keyTokens;

// 检查脚本放哪儿：package = 随包附带；site = 用站点 .design/ 里的同名脚本
export function toolsDir(siteRoot) {
  if (config.tools.source === 'site' && siteRoot) {
    const siteTools = path.join(siteRoot, '.design');
    if (fs.existsSync(path.join(siteTools, 'check-contrast.mjs'))) return siteTools;
  }
  return PACKAGE_TOOLS;
}

export function toolFile(dir, name) {
  return path.join(dir, name);
}

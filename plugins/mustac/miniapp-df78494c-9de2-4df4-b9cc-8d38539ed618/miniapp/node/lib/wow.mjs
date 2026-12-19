import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';

const FLAVOR_LABELS = {
  _retail_: 'Retail',
  _classic_: 'Classic',
  _classic_era_: 'Classic Era',
  _classic_beta_: 'Classic Beta',
  _forever_: 'Forever',
  _beta_: 'Beta',
  _ptr_: 'Public Test',
};

function runReg(args) {
  return new Promise(function (resolve) {
    let settled = false;
    const done = function (value) {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    try {
      execFile('reg.exe', args, { timeout: 8000, windowsHide: true, encoding: 'utf8' }, function (error, stdout) {
        done(error ? '' : String(stdout || ''));
      });
    } catch (error) {
      done('');
    }
  });
}

export async function detectWowRoot() {
  const queries = [
    ['query', 'HKLM\\SOFTWARE\\Wow6432Node\\Blizzard Entertainment\\World of Warcraft', '/v', 'InstallPath'],
    ['query', 'HKLM\\SOFTWARE\\Blizzard Entertainment\\World of Warcraft', '/v', 'InstallPath'],
    ['query', 'HKCU\\SOFTWARE\\Blizzard Entertainment\\World of Warcraft', '/v', 'InstallPath'],
  ];
  for (const args of queries) {
    const out = await runReg(args);
    const match = out.match(/InstallPath\s+REG_SZ\s+(.+)/i);
    if (!match) continue;
    const root = rootFromInstall(match[1].trim());
    if (root && scanFlavors(root).length > 0) return root;
  }
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const candidate = letter + ':\\World of Warcraft';
    if (scanFlavors(candidate).length > 0) return candidate;
  }
  return '';
}

function rootFromInstall(installPath) {
  const trimmed = String(installPath).replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  if (basename(trimmed).charAt(0) === '_') {
    const parent = dirname(trimmed);
    if (scanFlavors(parent).length > 0) return parent;
  }
  return trimmed;
}

export function scanFlavors(root) {
  const flavors = [];
  if (!root || !existsSync(root)) return flavors;
  let entries = [];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch (error) {
    return flavors;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    if (id.charAt(0) !== '_') continue;
    const addonsDir = join(root, id, 'Interface', 'AddOns');
    if (!existsSync(addonsDir)) continue;
    flavors.push({
      id: id,
      label: FLAVOR_LABELS[id] || id.replace(/^_+|_+$/g, ''),
      addonsDir: addonsDir,
    });
  }
  flavors.sort(function (a, b) {
    if (a.id === '_forever_') return -1;
    if (b.id === '_forever_') return 1;
    return a.id.localeCompare(b.id);
  });
  return flavors;
}

function stripColors(value) {
  return String(value || '')
    .replace(/\|T[^|]*\|t/g, '')
    .replace(/\|c[0-9a-fA-F]{6,8}/g, '')
    .replace(/\|r/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseToc(text) {
  const meta = {
    title: '',
    version: '',
    author: '',
    notes: '',
    interface: '',
    savedVariables: '',
    iconTexture: '',
    interfaceMax: 0,
  };
  const files = [];
  for (const line of String(text).split(/\r\n|\r|\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.charAt(0) === '#') {
      const match = trimmed.match(/^##\s*([^:]+):\s*(.*)$/);
      if (!match) continue;
      const key = match[1].trim().toLowerCase();
      const value = match[2].trim();
      if (key === 'title') meta.title = stripColors(value);
      else if (key === 'version') meta.version = stripColors(value);
      else if (key === 'author') meta.author = stripColors(value);
      else if (key === 'notes') meta.notes = stripColors(value);
      else if (key === 'interface') {
        meta.interface = value;
        for (const part of value.split(',')) {
          const number = parseInt(part.trim(), 10);
          if (!Number.isNaN(number) && number > meta.interfaceMax) meta.interfaceMax = number;
        }
      } else if (key === 'savedvariables') meta.savedVariables = value;
      else if (key === 'icontexture') meta.iconTexture = value;
      continue;
    }
    files.push(trimmed);
  }
  return { meta: meta, files: files };
}

const ICON_EXTENSIONS = ['.tga', '.png', '.jpg', '.jpeg', '.gif'];

function resolveIcon(dir, entries, iconTexture) {
  const names = entries.filter(function (entry) { return entry.isFile(); }).map(function (entry) { return entry.name; });
  const has = new Set(names);
  const candidates = [];
  if (iconTexture) {
    const base = iconTexture.split('\\').pop().split('/').pop();
    for (const ext of ICON_EXTENSIONS) candidates.push(base + ext);
  }
  for (const base of ['Icon', 'icon', 'IconTexture', 'logo', 'Logo']) {
    for (const ext of ICON_EXTENSIONS) candidates.push(base + ext);
  }
  for (const candidate of candidates) {
    if (has.has(candidate)) return candidate;
  }
  let folders = [];
  try {
    folders = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    folders = [];
  }
  for (const folder of folders) {
    if (!folder.isDirectory()) continue;
    let inner = [];
    try {
      inner = readdirSync(join(dir, folder.name), { withFileTypes: true });
    } catch (error) {
      continue;
    }
    for (const file of inner) {
      if (!file.isFile()) continue;
      if (/^(icon|logo|icontexture)\.(tga|png|jpg|jpeg|gif)$/i.test(file.name)) {
        return folder.name + '/' + file.name;
      }
    }
  }
  return '';
}

function readToc(dir, folderName) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    return { file: '', meta: parseToc('').meta, files: [], text: '', iconFile: '' };
  }
  const names = entries
    .filter(function (entry) { return entry.isFile() && extname(entry.name).toLowerCase() === '.toc'; })
    .map(function (entry) { return entry.name; });
  if (!names.length) {
    return { file: '', meta: parseToc('').meta, files: [], text: '', iconFile: '' };
  }
  const parsed = names.map(function (name) {
    let text = '';
    try {
      text = readFileSync(join(dir, name), 'utf8');
    } catch (error) {
      text = '';
    }
    const toc = parseToc(text);
    toc.name = name;
    toc.text = text;
    return toc;
  });
  const exact = parsed.find(function (toc) {
    return toc.name.toLowerCase() === String(folderName).toLowerCase() + '.toc';
  });
  const chosen = exact || parsed.sort(function (a, b) { return b.meta.interfaceMax - a.meta.interfaceMax; })[0];
  return {
    file: chosen.name,
    meta: chosen.meta,
    files: chosen.files,
    text: chosen.text,
    iconFile: resolveIcon(dir, entries, chosen.meta.iconTexture),
  };
}

export function scanAddons(addonsDir) {
  const addons = [];
  let hidden = 0;
  if (!addonsDir || !existsSync(addonsDir)) return { addons: addons, hidden: hidden };
  let entries = [];
  try {
    entries = readdirSync(addonsDir, { withFileTypes: true });
  } catch (error) {
    return { addons: addons, hidden: hidden };
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.charAt(0) === '_') {
      hidden += 1;
      continue;
    }
    const dir = join(addonsDir, entry.name);
    const toc = readToc(dir, entry.name);
    addons.push({
      folder: entry.name,
      path: dir,
      title: toc.meta.title || entry.name,
      version: toc.meta.version || '',
      author: toc.meta.author || '',
      notes: toc.meta.notes || '',
      interface: toc.meta.interface || '',
      savedVariables: toc.meta.savedVariables || '',
      tocFile: toc.file,
      tocFiles: toc.files,
      iconFile: toc.iconFile,
    });
  }
  addons.sort(function (a, b) { return a.title.localeCompare(b.title); });
  return { addons: addons, hidden: hidden };
}

export function clientInterfaceOf(addons) {
  const counts = new Map();
  for (const addon of addons) {
    for (const part of String(addon.interface || '').split(',')) {
      const parsed = parseInt(part.trim(), 10);
      if (Number.isNaN(parsed) || parsed <= 0) continue;
      counts.set(parsed, (counts.get(parsed) || 0) + 1);
    }
  }
  let best = 0;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount || (count === bestCount && value > best)) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

export function walkFiles(dir, base, out, limit) {
  const target = base || dir;
  const list = out || [];
  const cap = limit || 40000;
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    return list;
  }
  for (const entry of entries) {
    if (list.length >= cap) break;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, target, list, cap);
    } else if (entry.isFile()) {
      let size = 0;
      let mtime = 0;
      try {
        const info = statSync(full);
        size = info.size;
        mtime = info.mtimeMs;
      } catch (error) {
        size = 0;
      }
      list.push({
        path: relative(target, full).split(/[\\/]/).join('/'),
        size: size,
        mtime: mtime,
        ext: extname(entry.name).toLowerCase(),
      });
    }
  }
  return list;
}

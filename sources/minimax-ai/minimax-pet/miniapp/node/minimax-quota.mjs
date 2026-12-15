import { createHash } from 'node:crypto';
import { access, readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

// The account endpoints MiniMax Code's subscription quota uses, by the region of the signed-in account.
const ENDPOINTS = {
  cn: { membership: 'https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info',
    quota: 'https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains', lang: 'zh' },
  en: { membership: 'https://agent.minimax.io/matrix/api/v1/commerce/get_membership_info',
    quota: 'https://platform.minimax.io/v1/api/openplatform/coding_plan/remains', lang: 'en' },
};
const QUERY = { device_platform: 'web', biz_id: '3', app_id: '3001', version_code: '22201', timezone_offset: '0',
  device_id: '0', user_id: '0', client: 'desktop', is_desktop: '1' };
const number = (value) => typeof value === 'number' || typeof value === 'string' && value.trim() ? Number(value) : NaN;
const tokenText = (value) => typeof value === 'string' ? value.trim() : '';
const md5 = (value) => createHash('md5').update(value).digest('hex');
const regionOf = (value) => value === 'en' || value === 'cn' ? value : null;
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

/**
 * The signed-in account token and its region. MiniMax Code keeps one profile per region at
 * `auth/<buildEnv>/<region>/mcode-public/auth.json`; the active Desktop session wins over the others.
 */
async function findAuth(root) {
  const runtime = await readJson(join(root, 'local-runtime.auth.json')).catch(() => null);
  const activeToken = runtime?.version === 1 ? tokenText(runtime?.auth?.accessToken) : '';
  const authRoot = join(root, 'auth');
  const candidates = [];
  const dirs = [authRoot];
  while (dirs.length) {
    const dir = dirs.pop();
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(dir, entry.name);
      // refresh/auth.json holds a token exchange in progress, not a signed-in profile.
      if (entry.isDirectory() && entry.name !== 'refresh') dirs.push(path);
      if (!entry.isFile() || entry.name !== 'auth.json') continue;
      try {
        const profile = await readJson(path);
        const segments = relative(authRoot, dir).split(sep);
        const state = await readJson(join(dir, 'auth-state.json')).catch(() => null);
        // Skip profiles that oauth-core marked as logged out, expired, or unauthenticated.
        if (typeof state?.status === 'string' && !['authenticated', 'refreshing'].includes(state.status)) continue;
        const { mtimeMs } = await stat(path);
        for (const item of Object.values(profile.records ?? {})) {
          const token = tokenText(item?.accessToken);
          const expiry = number(item?.expiresAtMs);
          if (!token || Number.isFinite(expiry) && expiry <= Date.now()) continue;
          const region = regionOf(profile.region) ?? regionOf(item?.region) ?? regionOf(state?.region)
            ?? segments.map(regionOf).find(Boolean) ?? 'cn';
          candidates.push({ token, region, active: Boolean(activeToken) && token === activeToken, prod: segments.includes('prod'), mtimeMs });
        }
      } catch { /* A profile may be replaced during an account change. */ }
    }
  }
  candidates.sort((a, b) => Number(b.active) - Number(a.active) || Number(b.prod) - Number(a.prod) || b.mtimeMs - a.mtimeMs);
  const best = candidates[0];
  return best ? { token: best.token, region: best.region } : { token: '', region: 'cn' };
}

function ancestorRoots(dataDir) {
  if (!dataDir) return [];
  const out = [];
  let cursor = resolve(dataDir);
  for (let depth = 0; depth < 6; depth++) {
    out.push(cursor);
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return out;
}

async function readAccountToken(dataDir) {
  const homeData = join(homedir(), '.minimax');
  const roots = [...ancestorRoots(dataDir), process.env.MINIS_MAX_DATA_DIR, process.env.MAVIS_DATA_DIR, process.env.MINIMAX_DATA_DIR, process.env.DATA_DIR, homeData];
  const seen = new Set();
  for (const root of roots) {
    if (!root || seen.has(root)) continue;
    seen.add(root);
    if (root !== homeData && !await access(join(root, 'v2', 'sqlite')).then(() => true, () => false)) continue;
    return findAuth(root);
  }
  return { token: '', region: 'cn' };
}

// Percentages arrive as numbers or as strings such as "25%".
const percentValue = (value) => typeof value === 'string' ? number(value.replace(/%\s*$/u, '')) : number(value);

export function quotaWindows(payload) {
  const models = payload?.data?.model_remains ?? payload?.model_remains;
  if (!Array.isArray(models)) return [];
  const source = models.find((model) => model?.model_name === 'general')
    ?? models.find((model) => tokenText(model?.model_name) && !/video/iu.test(model.model_name))
    ?? models.find((model) => tokenText(model?.model_name));
  if (!source) return [];
  return [['interval', 'remains_time'], ['weekly', 'weekly_remains_time']].flatMap(([id, resetKey]) => {
    const prefix = `current_${id}`;
    const unlimited = number(source[`${prefix}_status`]) === 3;
    const explicit = percentValue(source[`${prefix}_remaining_percent`]);
    const usedPercent = percentValue(source[`${prefix}_used_percent`]);
    const totalPercent = percentValue(source[`${prefix}_total_percent`]);
    const fromUsed = usedPercent >= 0 ? Math.max(0, (totalPercent > 0 ? totalPercent : 100) - usedPercent) : NaN;
    const total = number(source[`${prefix}_total_count`]);
    // The newer schema names the remaining count `remains_count`; the older one, `usage_count`.
    const remainsCount = number(source[`${prefix}_remains_count`]);
    const remainingCount = Number.isFinite(remainsCount) ? remainsCount : number(source[`${prefix}_usage_count`]);
    const percent = explicit >= 0 && explicit <= 100 ? explicit : Number.isFinite(fromUsed) ? Math.min(100, fromUsed)
      : total > 0 && Number.isFinite(remainingCount) ? remainingCount / total * 100 : NaN;
    if (!unlimited && !Number.isFinite(percent)) return [];
    const resetMs = number(source[resetKey]);
    return [{ id, remaining: unlimited ? 100 : Math.min(100, Math.max(0, percent)), unlimited,
      resetAt: Number.isFinite(resetMs) && resetMs > 0 ? Date.now() + resetMs : null }];
  });
}

export function createMiniMaxQuota({ dataDir, fetch: request = globalThis.fetch, readToken = () => readAccountToken(dataDir) } = {}) {
  let cache;
  const controller = new AbortController();
  async function fetchQuota({ token, region }) {
    try {
      if (!token) return { status: 'signedOut', windows: [] };
      const endpoint = ENDPOINTS[region];
      const now = Date.now(), second = Math.floor(now / 1000);
      const url = new URL(endpoint.membership);
      url.search = new URLSearchParams({ ...QUERY, sys_language: endpoint.lang, lang: endpoint.lang, region, unix: String(now) }).toString();
      const body = JSON.stringify({ workspace_id: 0 });
      const auth = { Accept: 'application/json', Authorization: `Bearer ${token}` };
      const options = () => ({ redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
      const membershipResponse = await request(url, {
        ...options(), method: 'POST', body,
        headers: {
          ...auth, 'Content-Type': 'application/json',
          yy: md5(`${encodeURIComponent(url.pathname + url.search)}_${body}${md5(String(now))}ooui`),
          'x-timestamp': String(second),
          'x-signature': md5(`${second}I*7Cf%WZ#S&%1RlZJ&C2${body}`),
        },
      });
      if (!membershipResponse.ok) throw new Error('membership request failed');
      const membership = await membershipResponse.json();
      controller.signal.throwIfAborted();
      const groupId = tokenText(membership?.op_group_id ?? membership?.data?.op_group_id);
      if (!groupId) return { status: 'unavailable', windows: [] };
      const quotaUrl = new URL(endpoint.quota);
      quotaUrl.search = new URLSearchParams({ business: 'Agent', device_platform: 'desktop' }).toString();
      const quotaResponse = await request(quotaUrl, { ...options(), headers: { ...auth, 'X-Group-Id': groupId } });
      if (!quotaResponse.ok) throw new Error('quota request failed');
      const windows = quotaWindows(await quotaResponse.json());
      const tier = tokenText(membership?.token_plan_tier ?? membership?.data?.token_plan_tier).slice(0, 40);
      return { status: windows.length ? 'ok' : 'unavailable', tier, windows };
    } catch {
      return { status: 'error', windows: [] };
    }
  }
  async function readAccount() {
    try {
      const raw = await readToken();
      // A plain token is a domestic account, as before regions were read.
      return typeof raw === 'string' ? { token: tokenText(raw), region: 'cn' } : { token: tokenText(raw?.token), region: regionOf(raw?.region) ?? 'cn' };
    } catch { return { token: '', region: 'cn' }; }
  }
  // Cached quota and an in-flight request each belong to one account: a switch of account or
  // region never receives another account's answer.
  const pending = new Map();
  async function get() {
    const account = await readAccount();
    controller.signal.throwIfAborted();
    const key = account.token ? `${account.region}:${md5(account.token)}` : 'signedOut';
    if (cache?.key === key && cache.until > Date.now()) return cache.value;
    if (!pending.has(key)) {
      pending.set(key, fetchQuota(account).then((fetched) => {
        const value = fetched.status === 'error' && cache?.key === key && cache.value.windows.length ? { ...cache.value, stale: true } : fetched;
        cache = { key, value, until: Date.now() + (value.status === 'error' || value.stale ? 12_000 : 55_000) };
        return value;
      }).finally(() => { pending.delete(key); }));
    }
    return pending.get(key);
  }

  return {
    get: () => get().catch(() => ({ status: 'error', windows: [] })),
    dispose() { controller.abort(); },
  };
}

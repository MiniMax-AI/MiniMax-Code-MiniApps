import { createHash } from 'node:crypto';
import { access, readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Same two account endpoints used by the Agent 额度看板 plugin.
const MEMBERSHIP_URL = 'https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info';
const QUOTA_URL = 'https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains';
const QUERY = {
  device_platform: 'web', biz_id: '3', app_id: '3001', version_code: '22201', timezone_offset: '0',
  sys_language: 'zh', lang: 'zh', device_id: '0', user_id: '0', client: 'desktop', region: 'cn', is_desktop: '1',
};
const number = (value) => typeof value === 'number' || typeof value === 'string' && value.trim() ? Number(value) : NaN;
const tokenText = (value) => typeof value === 'string' ? value.trim() : '';
const md5 = (value) => createHash('md5').update(value).digest('hex');

async function findAuth(root) {
  const dirs = [join(root, 'auth')];
  while (dirs.length) {
    const dir = dirs.pop();
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) dirs.push(path);
      if (!entry.isFile() || entry.name !== 'auth.json') continue;
      try {
        const profile = JSON.parse(await readFile(path, 'utf8'));
        for (const item of Object.values(profile.records ?? {})) {
          const token = tokenText(item?.accessToken);
          const expiry = number(item?.expiresAtMs);
          if (token && (!Number.isFinite(expiry) || expiry > Date.now())) return token;
        }
      } catch { /* A profile may be replaced during an account change. */ }
    }
  }
  return '';
}

async function readAccountToken() {
  const homeData = join(homedir(), '.minimax');
  const roots = [process.env.MINIS_MAX_DATA_DIR, process.env.MAVIS_DATA_DIR, process.env.MINIMAX_DATA_DIR, process.env.DATA_DIR, homeData];
  for (const root of roots) {
    if (!root) continue;
    if (root !== homeData && !await access(join(root, 'v2', 'sqlite')).then(() => true, () => false)) continue;
    return findAuth(root);
  }
  return '';
}

export function quotaWindows(payload) {
  const models = payload?.data?.model_remains ?? payload?.model_remains;
  if (!Array.isArray(models)) return [];
  const source = models.find((model) => model?.model_name === 'general') ?? models.find((model) => tokenText(model?.model_name));
  if (!source) return [];
  return [['interval', 'remains_time'], ['weekly', 'weekly_remains_time']].flatMap(([id, resetKey]) => {
    const prefix = `current_${id}`;
    const unlimited = number(source[`${prefix}_status`]) === 3;
    const explicit = number(source[`${prefix}_remaining_percent`]);
    const total = number(source[`${prefix}_total_count`]);
    const remainingCount = number(source[`${prefix}_usage_count`]);
    const percent = explicit >= 0 && explicit <= 100 ? explicit : total > 0 ? remainingCount / total * 100 : NaN;
    if (!unlimited && !Number.isFinite(percent)) return [];
    const resetMs = number(source[resetKey]);
    return [{ id, remaining: unlimited ? 100 : Math.min(100, Math.max(0, percent)), unlimited,
      resetAt: Number.isFinite(resetMs) && resetMs > 0 ? Date.now() + resetMs : null }];
  });
}

export function createMiniMaxQuota({ fetch: request = globalThis.fetch, readToken = readAccountToken } = {}) {
  let cache, pending;
  const controller = new AbortController();
  async function fetchQuota() {
    try {
      const token = await readToken();
      controller.signal.throwIfAborted();
      if (!token) return { status: 'signedOut', windows: [] };
      const now = Date.now(), second = Math.floor(now / 1000);
      const url = new URL(MEMBERSHIP_URL);
      url.search = new URLSearchParams({ ...QUERY, unix: String(now) }).toString();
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
      const quotaUrl = new URL(QUOTA_URL);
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

  return {
    get() {
      if (cache?.until > Date.now()) return Promise.resolve(cache.value);
      pending ??= fetchQuota().then((value) => {
        if (value.status === 'error' && cache?.value?.windows.length) {
          value = { ...cache.value, stale: true };
        }
        cache = { value, until: Date.now() + (value.status === 'error' || value.stale ? 12_000 : 55_000) };
        return value;
      }).finally(() => { pending = undefined; });
      return pending;
    },
    dispose() { controller.abort(); },
  };
}

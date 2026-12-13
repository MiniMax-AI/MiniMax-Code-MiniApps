/**
 * Client-side permission normalization and risk metadata helpers.
 *
 * Pure ES module with zero DOM dependencies so it can be imported directly by
 * both `app.js` in the browser and Node unit tests.
 */

const VALID_RISKS = new Set(['high', 'medium', 'low']);

export const RISK_WEIGHT = Object.freeze({ high: 3, medium: 2, low: 1 });

function isNormalizedPermissionEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (typeof value.id === 'string' && value.id.trim() !== '') return true;
  return (
    typeof value.domain === 'string' &&
    value.domain.trim() !== '' &&
    typeof value.item === 'string' &&
    value.item.trim() !== ''
  );
}

/**
 * Returns a deduplicated list of `{ id, risk }` entries from either:
 * - the backend's `normalizePermissions()` array (`[{ domain, item, id, risk }]`)
 * - plain permission string arrays (`['agent:run']`)
 * - raw manifest permission objects (`{ agent: ['run'], device: ['microphone'] }`)
 */
export function permissionEntries(perms) {
  const out = [];
  const seen = new Map();

  const push = (rawId, rawRisk) => {
    const id = String(rawId || '').trim();
    if (!id) return;
    const risk = VALID_RISKS.has(rawRisk) ? rawRisk : null;
    if (seen.has(id)) {
      const existing = seen.get(id);
      if (risk && !existing.risk) existing.risk = risk;
      return;
    }
    const entry = { id, risk };
    seen.set(id, entry);
    out.push(entry);
  };

  const walk = (value) => {
    if (!value) return;
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (typeof value === 'string') {
      push(value, null);
      return;
    }
    if (typeof value !== 'object') return;

    if (isNormalizedPermissionEntry(value)) {
      const id =
        typeof value.id === 'string' && value.id.trim() !== ''
          ? value.id.trim()
          : `${value.domain.trim()}:${value.item.trim()}`;
      push(id, value.risk);
      return;
    }

    for (const key of Object.keys(value)) {
      const sub = value[key];
      if (sub === true) {
        push(key, null);
        continue;
      }
      if (!sub || sub === false) continue;
      if (typeof sub === 'string') {
        push(`${key}:${sub}`, null);
        continue;
      }
      if (Array.isArray(sub)) {
        for (const entry of sub) {
          if (typeof entry === 'string' && entry.trim()) push(`${key}:${entry.trim()}`, null);
          else if (typeof entry === 'number') push(`${key}:${entry}`, null);
          else if (isNormalizedPermissionEntry(entry)) walk(entry);
          else if (entry && typeof entry === 'object' && entry.id) push(`${key}:${entry.id}`, entry.risk);
        }
        continue;
      }
      if (typeof sub === 'object') {
        for (const deepKey of Object.keys(sub)) {
          const deepValue = sub[deepKey];
          if (deepValue === true) push(`${key}:${deepKey}`, null);
          else if (typeof deepValue === 'string' && deepValue) push(`${key}:${deepKey}:${deepValue}`, null);
        }
      }
    }
  };

  walk(perms);
  return out;
}

export function permissionList(perms) {
  return permissionEntries(perms).map((entry) => entry.id);
}

export function permissionInfo(raw, riskOverride) {
  const value = typeof raw === 'object' && raw !== null ? String(raw.id || '').trim() : String(raw || '').trim();
  const explicitRisk =
    VALID_RISKS.has(riskOverride)
      ? riskOverride
      : typeof raw === 'object' && raw !== null && VALID_RISKS.has(raw.risk)
        ? raw.risk
        : null;
  const lower = value.toLowerCase();

  let info;
  if (lower === 'agent:run') {
    info = { risk: 'high', labelKey: 'perm.agentRun.label', descKey: 'perm.agentRun.desc' };
  } else if (lower === 'session:read') {
    info = { risk: 'high', labelKey: 'perm.sessionRead.label', descKey: 'perm.sessionRead.desc' };
  } else if (lower === 'tool:call') {
    info = { risk: 'high', labelKey: 'perm.toolCall.label', descKey: 'perm.toolCall.desc' };
  } else if (lower === 'device:microphone') {
    info = { risk: 'high', labelKey: 'perm.mic.label', descKey: 'perm.mic.desc' };
  } else if (lower === 'device:camera') {
    info = { risk: 'high', labelKey: 'perm.camera.label', descKey: 'perm.camera.desc' };
  } else if (lower === 'device:notifications') {
    info = { risk: 'medium', labelKey: 'perm.notifications.label', descKey: 'perm.notifications.desc' };
  } else if (lower === 'host:navigation.read') {
    info = { risk: 'low', labelKey: 'perm.navRead.label', descKey: 'perm.navRead.desc' };
  } else if (lower.startsWith('connector:')) {
    const provider = value.split(':').slice(1).join(':') || 'connector';
    info = {
      risk: 'medium',
      labelKey: 'perm.connector.label',
      descKey: 'perm.connector.desc',
      params: { provider },
    };
  } else if (lower.startsWith('device:')) {
    info = { risk: 'medium', labelKey: 'perm.deviceGeneric.label', descKey: 'perm.deviceGeneric.desc' };
  } else {
    info = { risk: 'medium', labelKey: 'perm.generic.label', descKey: 'perm.generic.desc' };
  }

  return explicitRisk ? { ...info, risk: explicitRisk } : info;
}

export function highestRisk(perms) {
  const entries = permissionEntries(perms);
  let best = 'low';
  for (const entry of entries) {
    const info = permissionInfo(entry.id, entry.risk);
    if (RISK_WEIGHT[info.risk] > RISK_WEIGHT[best]) best = info.risk;
  }
  return best;
}

export function hasPermissions(item) {
  if (!item) return false;
  if (typeof item.hasPermissions === 'boolean') return item.hasPermissions;
  return permissionEntries(item.permissions).length > 0;
}

/**
 * Client-side permission normalization and risk metadata helpers.
 *
 * Shared by browser modules and Node unit tests.
 */

export type Risk = 'high' | 'medium' | 'low';

export interface PermissionEntry {
  id: string;
  risk: Risk | null;
}

export interface PermissionInfo {
  risk: Risk;
  labelKey: string;
  descKey: string;
  params?: { provider: string };
}

export const RISK_WEIGHT = Object.freeze({ high: 3, medium: 2, low: 1 });

function isRisk(value: unknown): value is Risk {
  return value === 'high' || value === 'medium' || value === 'low';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizedPermissionId(value: Record<string, unknown>): string {
  if (typeof value.id === 'string' && value.id.trim()) return value.id.trim();
  if (typeof value.domain === 'string' && value.domain.trim() &&
      typeof value.item === 'string' && value.item.trim()) {
    return `${value.domain.trim()}:${value.item.trim()}`;
  }
  return '';
}

/**
 * Returns a deduplicated list of `{ id, risk }` entries from either:
 * - the backend's `normalizePermissions()` array (`[{ domain, item, id, risk }]`)
 * - plain permission string arrays (`['agent:run']`)
 * - raw manifest permission objects (`{ agent: ['run'], device: ['microphone'] }`)
 */
export function permissionEntries(perms: unknown): PermissionEntry[] {
  const out: PermissionEntry[] = [];
  const seen = new Map<string, PermissionEntry>();

  const push = (rawId: string, rawRisk: unknown) => {
    const id = rawId.trim();
    if (!id) return;
    const risk = isRisk(rawRisk) ? rawRisk : null;
    const existing = seen.get(id);
    if (existing) {
      if (risk && !existing.risk) existing.risk = risk;
      return;
    }
    const entry = { id, risk };
    seen.set(id, entry);
    out.push(entry);
  };

  const walk = (value: unknown) => {
    if (!value) return;
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (typeof value === 'string') {
      push(value, null);
      return;
    }
    if (!isRecord(value)) return;

    const id = normalizedPermissionId(value);
    if (id) {
      push(id, value.risk);
      return;
    }

    for (const [key, sub] of Object.entries(value)) {
      if (sub === true) {
        push(key, null);
        continue;
      }
      if (!sub) continue;
      if (typeof sub === 'string') {
        push(`${key}:${sub}`, null);
        continue;
      }
      if (Array.isArray(sub)) {
        for (const entry of sub) {
          if (typeof entry === 'string' && entry.trim()) push(`${key}:${entry.trim()}`, null);
          else if (typeof entry === 'number') push(`${key}:${entry}`, null);
          else if (isRecord(entry)) {
            const id = normalizedPermissionId(entry);
            if (id) push(id, entry.risk);
            else if (entry.id) push(`${key}:${String(entry.id)}`, entry.risk);
          }
        }
        continue;
      }
      if (isRecord(sub)) {
        for (const [deepKey, deepValue] of Object.entries(sub)) {
          if (deepValue === true) push(`${key}:${deepKey}`, null);
          else if (typeof deepValue === 'string' && deepValue) push(`${key}:${deepKey}:${deepValue}`, null);
        }
      }
    }
  };

  walk(perms);
  return out;
}

export function permissionList(perms: unknown): string[] {
  return permissionEntries(perms).map((entry) => entry.id);
}

export function permissionInfo(raw: unknown, riskOverride?: unknown): PermissionInfo {
  const entry = raw !== null && typeof raw === 'object' ? raw as { id?: unknown; risk?: unknown } : null;
  const value = String((entry ? entry.id : raw) || '').trim();
  const explicitRisk = isRisk(riskOverride) ? riskOverride : entry?.risk;
  const lower = value.toLowerCase();

  let info: PermissionInfo;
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

  return isRisk(explicitRisk) ? { ...info, risk: explicitRisk } : info;
}

export function highestRisk(perms: unknown): Risk {
  const entries = permissionEntries(perms);
  let best: Risk = 'low';
  for (const entry of entries) {
    const info = permissionInfo(entry.id, entry.risk);
    if (RISK_WEIGHT[info.risk] > RISK_WEIGHT[best]) best = info.risk;
  }
  return best;
}

export function hasPermissions(item: { hasPermissions?: boolean; permissions?: unknown } | null | undefined): boolean {
  if (!item) return false;
  if (typeof item.hasPermissions === 'boolean') return item.hasPermissions;
  return permissionEntries(item.permissions).length > 0;
}

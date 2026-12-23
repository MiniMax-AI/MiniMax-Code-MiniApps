// OpenDesign: the Design Plan windows the account has left.
//
// OpenDesign keeps billing and inference credentials apart. The billing
// control plane (amr-api.open-design.ai) accepts only the controlKey that
// 'vela login' or the OpenDesign desktop app writes to ~/.amr/config.json;
// an inference key cannot read subscription quota.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { clampPercent, providerShell, secondsUntil } from '../provider-cli.mjs';
import { credentialText, readCredentials } from './credentials.mjs';

const DEFAULT_API_URL = 'https://amr-api.open-design.ai';
const TIMEOUT_MS = 12_000;

/** The config file path the vendor's own daemon uses. */
function configPath() {
  const home = process.env.USERPROFILE ?? homedir();
  const raw = (process.env.AMR_HOME ?? '').trim();
  if (!raw) return join(home, '.amr', 'config.json');
  if (raw === '~') return join(home, 'config.json');
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(home, raw.slice(2), 'config.json');
  return join(raw, 'config.json');
}

/** The profile the vendor's own clients would pick. */
function profileName() {
  const raw = String(process.env.OPEN_DESIGN_AMR_PROFILE ?? process.env.VELA_PROFILE ?? '').trim();
  return raw || 'prod';
}

/**
 * The login state on this machine: the controlKey, the control-plane address
 * and where they came from.
 */
function readLogin() {
  const fromEnv = (process.env.OPEN_DESIGN_CONTROL_KEY ?? '').trim();
  if (fromEnv) {
    return { ok: true, controlKey: fromEnv };
  }

  const stored = credentialText(readCredentials(), 'opendesign');
  if (stored) {
    return { ok: true, controlKey: stored };
  }

  const path = configPath();
  let config;
  try {
    if (!existsSync(path)) return { ok: false, reason: '本机没有 OpenDesign 登录态', path };
    config = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { ok: false, reason: '读取 OpenDesign 登录态失败', path };
  }

  const profiles = config?.profiles;
  if (!profiles || typeof profiles !== 'object') {
    return { ok: false, reason: 'OpenDesign 配置里没有登录档案', path };
  }
  const names = Object.keys(profiles);
  let name = profileName();
  if (!names.includes(name)) {
    if (names.length !== 1) {
      return { ok: false, reason: 'OpenDesign 配置里没有选定的档案' };
    }
    name = names[0];
  }
  const record = profiles[name];
  const controlKey = typeof record?.controlKey === 'string' ? record.controlKey.trim() : '';
  if (!controlKey) {
    return { ok: false, reason: 'OpenDesign 档案里没有 controlKey（本机未完成登录）', path };
  }
  const apiUrl =
    (typeof record?.apiUrl === 'string' && record.apiUrl.trim()) ||
    (process.env.VELA_API_URL ?? '').trim() ||
    DEFAULT_API_URL;
  if (apiUrl.replace(/\/+$/, '') !== DEFAULT_API_URL) {
    return { ok: false, reason: 'OpenDesign 额度查询需要官方控制台地址' };
  }
  return { ok: true, controlKey };
}

/** One read-only request against the control plane. Never throws. */
async function fetchJson(url, controlKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${controlKey}`, accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal,
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    return { ok: response.ok, status: response.status, body };
  } catch {
    return { ok: false, status: 0, body: undefined };
  } finally {
    clearTimeout(timer);
  }
}

/** The remaining share of a window, computed in BigInt so a huge pool stays exact. */
function remainingPercent(used, limit) {
  const usedCount = BigInt(String(used ?? '').trim());
  const limitCount = BigInt(String(limit ?? '').trim());
  if (limitCount <= 0n) return null;
  const basisPoints = Number((usedCount * 10_000n) / limitCount);
  return clampPercent(100 - Math.round(basisPoints / 100));
}

/** A window label from its length, the way the vendor's own panel names it. */
function windowLabel(seconds) {
  const total = Number(seconds);
  if (!Number.isFinite(total) || total <= 0) return '额度窗口';
  if (total % 86_400 === 0) return `${total / 86_400} 天窗口`;
  if (total % 3_600 === 0) return `${total / 3_600} 小时窗口`;
  return `${Math.round(total / 3_600)} 小时窗口`;
}

/** The workspace the account bills against: the personal one when it is listed. */
function pickWorkspace(body) {
  const list = Array.isArray(body)
    ? body
    : Array.isArray(body?.items)
      ? body.items
      : Array.isArray(body?.workspaces)
        ? body.workspaces
        : Array.isArray(body?.data)
          ? body.data
          : [];
  const rows = list
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      id: String(entry.workspaceId ?? entry.id ?? '').trim(),
      type: String(entry.workspaceType ?? entry.type ?? '').trim(),
      isDefault: entry.isDefault === true,
    }))
    .filter((entry) => entry.id);
  if (!rows.length) return undefined;
  return (
    rows.find((entry) => entry.type === 'personal') ??
    rows.find((entry) => entry.isDefault) ??
    rows[0]
  );
}

/** The OpenDesign account: the Design Plan windows the account has left. */
export async function readOpenDesign() {
  const provider = providerShell('open-design', 'OpenDesign', 'amr-api.open-design.ai · billing/preflight');

  const login = readLogin();
  if (!login.ok) {
    provider.status = 'signed-out';
    provider.note = login.reason;
    return provider;
  }

  const workspaces = await fetchJson(`${DEFAULT_API_URL}/api/v1/workspaces`, login.controlKey);
  if (!workspaces.ok) {
    provider.status = workspaces.status === 401 || workspaces.status === 403 ? 'signed-out' : 'error';
    provider.note =
      workspaces.status === 401 || workspaces.status === 403
        ? 'OpenDesign 控制台拒绝了本次凭据（额度需要 controlKey，推理用的 sk-amr- 密钥无效）'
        : '读取 OpenDesign 工作区失败';
    return provider;
  }

  const workspace = pickWorkspace(workspaces.body);
  if (!workspace) {
    provider.status = 'auth-only';
    provider.note = 'OpenDesign 账户下没有可用的工作区';
    return provider;
  }

  const preflightUrl = `${DEFAULT_API_URL}/api/v1/workspaces/${encodeURIComponent(workspace.id)}/billing/preflight`;
  const preflight = await fetchJson(preflightUrl, login.controlKey);
  if (!preflight.ok) {
    provider.status = preflight.status === 401 || preflight.status === 403 ? 'signed-out' : 'error';
    provider.note =
      preflight.status === 401 || preflight.status === 403
        ? 'OpenDesign 控制台拒绝了本次凭据'
        : '读取 OpenDesign 额度窗口失败';
    return provider;
  }

  const plan = preflight.body?.codingPlan;
  const windows = Array.isArray(plan?.windows) ? plan.windows : [];
  for (const entry of windows) {
    if (!entry || typeof entry !== 'object') continue;
    const percent = remainingPercent(entry.usedCredits, entry.limitCredits);
    if (percent === null) continue;
    const durationSeconds = Number(entry.durationSeconds);
    provider.windows.push({
      id: String(entry.policyId ?? 'window'),
      label: windowLabel(entry.durationSeconds),
      durationSeconds: Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : undefined,
      remainingPercent: percent,
      resetsInSeconds: secondsUntil(entry.resetsAt),
      unlimited: false,
      unknown: false,
    });
  }
  provider.windows.sort((left, right) => left.resetsInSeconds - right.resetsInSeconds);

  provider.status = provider.windows.length ? 'ok' : 'auth-only';
  provider.plan = typeof plan?.tier === 'string' ? plan.tier : '';
  if (!provider.windows.length) {
    provider.note = '该 OpenDesign 账户没有可用的 Design Plan 窗口';
  }
  return provider;
}

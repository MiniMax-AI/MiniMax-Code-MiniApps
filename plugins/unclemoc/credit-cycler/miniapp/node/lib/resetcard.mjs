/**
 * 重置卡（完全重置）接口客户端。
 *
 * 官方客户端与两个社区实现一致地用开放平台的账号接口列卡与用卡：
 *   GET  {host}/backend/account/reset_card/list?page=1&size=20
 *        → { cards: [{ card_id, source_type, out_biz_no, expire_time(ms) }], total, base_resp }
 *   POST {host}/backend/account/reset_card/use?business=Agent&device_platform=desktop
 *        body { source_type, out_biz_no } → { outcome, base_resp }
 *
 * 鉴权只要一个 Bearer（宿主租约借来的短期令牌），不需要签名，也不需要 X-Group-Id。
 * 卡的标识是 (source_type, out_biz_no) 这一对，不是 card_id —— 这也是手工填卡
 * 永远拼不出核销请求的原因。
 */
export const OPEN_PLATFORM_HOSTS = Object.freeze([
  { region: 'cn', host: 'https://www.minimaxi.com' },
  { region: 'en', host: 'https://platform.minimax.io' },
]);
export const RESET_CARD_LIST_PATH = '/backend/account/reset_card/list';
export const RESET_CARD_USE_PATH = '/backend/account/reset_card/use';
export const RESET_CARD_PAGE_SIZE = 20;
export const RESET_CARD_MAX_PAGES = 5;

/** 核销结果的统一口径。 */
export const CARD_OUTCOME = Object.freeze({
  SPENT: 'spent',
  ALREADY_USED: 'already-used',
  NOT_FOUND: 'not-found',
  EXPIRED: 'expired',
  LOCKED: 'locked',
  RETRYABLE: 'retryable',
  REFUSED: 'refused',
  ERROR: 'error',
});

const OUTCOME_MAP = Object.freeze({
  SUCCESS: CARD_OUTCOME.SPENT,
  OK: CARD_OUTCOME.SPENT,
  REPLAYED: CARD_OUTCOME.ALREADY_USED,
  EXPIRED: CARD_OUTCOME.EXPIRED,
  NOT_FOUND: CARD_OUTCOME.NOT_FOUND,
  LOCK_BUSY: CARD_OUTCOME.LOCKED,
  RETRYABLE_FAIL: CARD_OUTCOME.RETRYABLE,
});

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 上游 base_resp 不为 0 就是失败。 */
export function baseRespError(body) {
  const base = body?.base_resp;
  if (!base || typeof base !== 'object') return null;
  const code = Number(base.status_code);
  if (!Number.isFinite(code) || code === 0) return null;
  return '上游返回业务错误 ' + code + (base.status_msg ? '（' + base.status_msg + '）' : '');
}

/** 把上游的卡列表归一化成插件自己的形状。 */
export function parseResetCards(body, nowMs = Date.now()) {
  const error = baseRespError(body);
  if (error) return { ok: false, error, cards: [] };
  const list = Array.isArray(body?.cards) ? body.cards : [];
  const cards = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const cardId = item.card_id == null ? '' : String(item.card_id);
    const sourceType = item.source_type == null ? '' : String(item.source_type);
    const outBizNo = item.out_biz_no == null ? '' : String(item.out_biz_no);
    const expireTimeMs = num(item.expire_time);
    const createTimeMs = num(item.create_time);
    cards.push({
      cardId,
      label: item.extra == null ? '' : String(item.extra),
      sourceType,
      outBizNo,
      expireTimeMs,
      createTimeMs,
      usable: Boolean(sourceType && outBizNo) && (expireTimeMs == null || expireTimeMs > nowMs),
    });
  }
  return { ok: true, error: null, cards, total: Number.isFinite(Number(body?.total)) ? Number(body.total) : cards.length };
}

export function mapCardOutcome(outcome) {
  const text = typeof outcome === 'string' ? outcome.trim().toUpperCase() : '';
  if (!text) return CARD_OUTCOME.REFUSED;
  return OUTCOME_MAP[text] ?? CARD_OUTCOME.REFUSED;
}

/**
 * @param {{leaseClient: {lease: Function}, fetchImpl?: typeof fetch, nowMs?: () => number, timeoutMs?: number}} deps
 */
export function createResetCardClient({ leaseClient, fetchImpl = fetch, nowMs = () => Date.now(), timeoutMs = 15_000 } = {}) {
  async function token() {
    if (!leaseClient) return { ok: false, code: 'CARD_API_UNAVAILABLE', error: '本进程没有租约客户端' };
    const leased = await leaseClient.lease();
    if (!leased?.ok) {
      return {
        ok: false,
        code: leased?.code ?? 'BROKER_UNAVAILABLE',
        error: leased?.detail ?? '拿不到宿主令牌',
      };
    }
    return { ok: true, accessToken: leased.accessToken };
  }

  async function listCards({ region = null } = {}) {
    const leased = await token();
    if (!leased.ok) return { ok: false, code: leased.code, error: leased.error, cards: [] };
    const targets = region
      ? OPEN_PLATFORM_HOSTS.filter((item) => item.region === region)
      : OPEN_PLATFORM_HOSTS;
    let lastError = '列卡失败';
    let fallback = null;
    for (const target of targets) {
      let response;
      try {
        response = await fetchImpl(
          `${target.host}${RESET_CARD_LIST_PATH}?page=1&size=${RESET_CARD_PAGE_SIZE}`,
          {
            headers: { accept: 'application/json', authorization: 'Bearer ' + leased.accessToken },
            signal: AbortSignal.timeout(timeoutMs),
          },
        );
      } catch (error) {
        lastError = '列卡请求失败：' + (error?.message ?? error);
        continue;
      }
      if (!response.ok) {
        lastError = '列卡请求失败（HTTP ' + response.status + '）';
        continue;
      }
      let body;
      try {
        body = await response.json();
      } catch {
        lastError = '列卡返回不是 JSON';
        continue;
      }
      const parsed = parseResetCards(body, nowMs());
      if (!parsed.ok) {
        lastError = parsed.error;
        continue;
      }
      if (parsed.cards.length === 0) {
        // 空列表可能是「这个站点不是你的区域」：先记下，继续试下一个站点
        if (!fallback) fallback = { ok: true, region: target.region, cards: [], total: parsed.total };
        continue;
      }
      return { ok: true, region: target.region, cards: parsed.cards, total: parsed.total };
    }
    if (fallback) return fallback;
    return { ok: false, code: 'CARD_LIST_FAILED', error: lastError, cards: [] };
  }

  async function useCard({ card, region = null }) {
    if (!card || !card.sourceType || !card.outBizNo) {
      return { ok: false, code: 'BAD_CARD', status: CARD_OUTCOME.ERROR, error: '卡缺少 sourceType 或 outBizNo' };
    }
    const leased = await token();
    if (!leased.ok) return { ok: false, code: leased.code, status: CARD_OUTCOME.ERROR, error: leased.error };
    const targets = region
      ? OPEN_PLATFORM_HOSTS.filter((item) => item.region === region)
      : OPEN_PLATFORM_HOSTS;
    let lastError = '核销失败';
    for (const target of targets) {
      let response;
      try {
        response = await fetchImpl(
          `${target.host}${RESET_CARD_USE_PATH}?business=Agent&device_platform=desktop`,
          {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              authorization: 'Bearer ' + leased.accessToken,
            },
            body: JSON.stringify({ source_type: card.sourceType, out_biz_no: card.outBizNo }),
            signal: AbortSignal.timeout(timeoutMs),
          },
        );
      } catch (error) {
        lastError = '核销请求失败：' + (error?.message ?? error);
        continue;
      }
      if (!response.ok) {
        lastError = '核销请求失败（HTTP ' + response.status + '）';
        continue;
      }
      let body;
      try {
        body = await response.json();
      } catch {
        lastError = '核销返回不是 JSON';
        continue;
      }
      const error = baseRespError(body);
      if (error) return { ok: false, code: 'CARD_USE_REFUSED', status: CARD_OUTCOME.REFUSED, error };
      const status = mapCardOutcome(body?.outcome);
      return {
        ok: status === CARD_OUTCOME.SPENT,
        status,
        outcome: body?.outcome == null ? null : String(body.outcome),
        region: target.region,
        error: status === CARD_OUTCOME.SPENT ? null : '上游判定：' + (body?.outcome ?? '未知'),
      };
    }
    return { ok: false, code: 'CARD_USE_FAILED', status: CARD_OUTCOME.ERROR, error: lastError };
  }

  return { listCards, useCard };
}

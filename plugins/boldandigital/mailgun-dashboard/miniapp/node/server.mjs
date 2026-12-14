// @ts-check

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

const REGION_HOST = {
  us: 'https://api.mailgun.net',
  eu: 'https://api.eu.mailgun.net',
};
const RANGES = new Set(['7d', '30d']);
const EVENT_NAMES = ['delivered', 'failed', 'opened', 'clicked', 'complained', 'unsubscribed'];
const STAT_EVENTS = ['delivered', 'opened', 'clicked', 'failed'];
const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 15_000;
const EVENTS_LIMIT = 20;
const DATA_DIR = process.env.MAILGUN_DATA_DIR || join(homedir(), '.minimax', 'mailgun');

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function readJsonFile(file, fallback) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return fallback;
    throw new HttpError(500, 'STORE_UNREADABLE', 'Cannot read the Mailgun account store.');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(500, 'STORE_UNREADABLE', 'The Mailgun account store is not valid JSON.');
  }
}

async function loadStore() {
  const doc = await readJsonFile(join(DATA_DIR, 'accounts.json'), { accounts: [], defaultAccount: null });
  if (!doc || !Array.isArray(doc.accounts) || doc.accounts.length === 0) {
    throw new HttpError(503, 'NO_ACCOUNTS', 'No Mailgun accounts are configured.');
  }
  const keys = await readJsonFile(join(DATA_DIR, 'keys.json'), {});
  const accounts = [];
  for (const raw of doc.accounts) {
    const id = String((raw && raw.id) || '').trim();
    if (!id) throw new HttpError(500, 'ACCOUNT_INVALID', 'A Mailgun account is missing its id.');
    const domain = String(raw.domain || '').trim();
    if (!domain) throw new HttpError(500, 'ACCOUNT_INVALID', 'Account ' + id + ' has no sending domain.');
    const region = String(raw.region || 'us').toLowerCase();
    if (!REGION_HOST[region]) throw new HttpError(500, 'ACCOUNT_INVALID', 'Account ' + id + ' has an unknown region.');
    accounts.push({
      id,
      label: String(raw.label || id),
      domain,
      region,
      from: raw.from ? String(raw.from) : null,
      senderName: raw.senderName ? String(raw.senderName) : null,
      key: keys && typeof keys[id] === 'string' && keys[id] ? keys[id] : null,
    });
  }
  const defaultAccount =
    doc.defaultAccount && accounts.some((a) => a.id === doc.defaultAccount) ? doc.defaultAccount : accounts[0].id;
  return { accounts, defaultAccount };
}

function publicView(account) {
  return {
    id: account.id,
    label: account.label,
    domain: account.domain,
    region: account.region,
    from: account.from,
    senderName: account.senderName,
    hasKey: Boolean(account.key),
  };
}

function pickAccount(accounts, id) {
  if (!id) return null;
  return accounts.find((a) => a.id === id) || null;
}

function messageOf(error) {
  if (error && typeof error.message === 'string' && error.message) return error.message.slice(0, 240);
  return 'Unknown error';
}

async function mailgunFetch(account, endpoint) {
  if (!account.key) {
    throw new Error('No API key is stored for ' + account.label + '.');
  }
  const base = REGION_HOST[account.region];
  const headers = {
    Authorization: 'Basic ' + Buffer.from('api:' + account.key).toString('base64'),
    Accept: 'application/json',
  };
  let res;
  try {
    res = await fetch(base + endpoint, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    throw new Error('Could not reach Mailgun for ' + account.label + '.');
  }
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const detail = parsed && (parsed.message || parsed.error);
    throw new Error('Mailgun returned HTTP ' + res.status + (detail ? ': ' + String(detail).slice(0, 200) : '.'));
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Mailgun returned an unreadable response.');
  }
  return parsed;
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function parseStats(result, range) {
  if (!Array.isArray(result.stats)) {
    throw new Error('Mailgun returned an unreadable stats response.');
  }
  const series = result.stats.map((item) => {
    const time = item && item.time ? new Date(item.time) : null;
    if (!time || Number.isNaN(time.getTime())) {
      throw new Error('Mailgun returned a stats bucket with an invalid timestamp.');
    }
    const failed = item.failed && typeof item.failed === 'object' ? item.failed : null;
    const failedTotal = failed
      ? typeof failed.total === 'number'
        ? num(failed.total)
        : num(failed.temporary && failed.temporary.total) + num(failed.permanent && failed.permanent.total)
      : 0;
    return {
      date: time.toISOString().slice(0, 10),
      delivered: num(item.delivered && item.delivered.total),
      opened: num(item.opened && item.opened.total),
      clicked: num(item.clicked && item.clicked.total),
      failed: failedTotal,
    };
  });
  series.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const totals = series.reduce(
    (acc, day) => ({
      delivered: acc.delivered + day.delivered,
      opened: acc.opened + day.opened,
      clicked: acc.clicked + day.clicked,
      failed: acc.failed + day.failed,
    }),
    { delivered: 0, opened: 0, clicked: 0, failed: 0 },
  );
  return { range, totals, series };
}

function parseDns(account, result) {
  const domain = result.domain && typeof result.domain === 'object' ? result.domain : {};
  const sending = Array.isArray(result.sending_dns_records)
    ? result.sending_dns_records
    : Array.isArray(domain.sending_dns_records)
      ? domain.sending_dns_records
      : [];
  const receiving = Array.isArray(result.receiving_dns_records)
    ? result.receiving_dns_records
    : Array.isArray(domain.receiving_dns_records)
      ? domain.receiving_dns_records
      : [];
  if (sending.length === 0 && receiving.length === 0) {
    throw new Error('Mailgun returned no DNS records for this domain.');
  }
  const shape = (purpose) => (r) => ({
    purpose,
    record: String((r && r.record_type) || ''),
    name: String((r && r.name) || domain.name || account.domain),
    valid: Boolean(r && (r.valid === true || r.valid === 'valid')),
    value: String((r && r.value) || ''),
  });
  const records = [...sending.map(shape('Sending')), ...receiving.map(shape('Receiving'))];
  const validCount = records.filter((r) => r.valid).length;
  return {
    domain: String(domain.name || account.domain),
    state: String(domain.state || 'unknown'),
    total: records.length,
    validCount,
    allValid: validCount === records.length,
    records,
  };
}

function parseEvents(result) {
  if (!Array.isArray(result.items)) {
    throw new Error('Mailgun returned an unreadable events response.');
  }
  const events = result.items.slice(0, EVENTS_LIMIT).map((e) => {
    const delivery = e && e['delivery-status'];
    const headers = e && e.message && e.message.headers;
    const target = e && e.envelope && e.envelope.targets;
    return {
      event: String((e && e.event) || 'unknown'),
      recipient: (e && e.recipient) || (typeof target === 'string' ? target : null) || null,
      subject: (headers && headers.subject) || null,
      reason: (e && e.reason) || (delivery && delivery.description) || null,
      severity: (e && e.severity) || null,
      timestamp: e && typeof e.timestamp === 'number' ? e.timestamp : null,
    };
  });
  return { count: events.length, events };
}

async function buildOverview(account, range, cache, bypassCache) {
  const cacheKey = [account.id, account.domain, account.region, range].join('|');
  const cached = cache.get(cacheKey);
  if (!bypassCache && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.data;
  }

  const statsQuery = new URLSearchParams();
  STAT_EVENTS.forEach((event) => statsQuery.append('event', event));
  statsQuery.set('duration', range);
  statsQuery.set('resolution', 'day');

  const eventsQuery = new URLSearchParams();
  EVENT_NAMES.forEach((event) => eventsQuery.append('event', event));
  eventsQuery.set('limit', String(EVENTS_LIMIT));

  const domainPath = encodeURIComponent(account.domain);
  const [statsRes, dnsRes, eventsRes] = await Promise.allSettled([
    mailgunFetch(account, '/v3/' + domainPath + '/stats/total?' + statsQuery.toString()),
    mailgunFetch(account, '/v3/domains/' + domainPath + '?extended=true'),
    mailgunFetch(account, '/v3/' + domainPath + '/events?' + eventsQuery.toString()),
  ]);

  const errors = {};
  let stats = null;
  let series = [];
  if (statsRes.status === 'fulfilled') {
    try {
      const parsed = parseStats(statsRes.value, range);
      stats = parsed.totals;
      series = parsed.series;
    } catch (error) {
      errors.stats = messageOf(error);
    }
  } else {
    errors.stats = messageOf(statsRes.reason);
  }

  let dns = null;
  if (dnsRes.status === 'fulfilled') {
    try {
      dns = parseDns(account, dnsRes.value);
    } catch (error) {
      errors.dns = messageOf(error);
    }
  } else {
    errors.dns = messageOf(dnsRes.reason);
  }

  let events = [];
  if (eventsRes.status === 'fulfilled') {
    try {
      events = parseEvents(eventsRes.value).events;
    } catch (error) {
      errors.events = messageOf(error);
    }
  } else {
    errors.events = messageOf(eventsRes.reason);
  }

  const hasErrors = Object.keys(errors).length > 0;
  const data = {
    account: publicView(account),
    range,
    fetchedAt: new Date().toISOString(),
    stats,
    series,
    dns,
    events,
    errors: hasErrors ? errors : null,
  };
  if (!hasErrors) cache.set(cacheKey, { at: Date.now(), data });
  return data;
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

function sendError(response, status, code, message) {
  sendJson(response, status, { error: { code, message } });
}

/**
 * @param {import('./miniapp-api.js').MiniAppContext} context
 */
export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const cache = new Map();

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://miniapp.local');
      if (request.method !== 'GET') {
        response.setHeader('allow', 'GET');
        sendError(response, 405, 'METHOD_NOT_ALLOWED', 'Only GET is supported.');
        return;
      }

      const pathname = url.pathname;
      if (pathname === '/' || pathname === '/dashboard' || pathname === '/index.html') {
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(clientEntry),
        });
        response.end(clientEntry);
        return;
      }

      if (pathname === '/api/accounts') {
        const store = await loadStore();
        sendJson(response, 200, {
          accounts: store.accounts.map(publicView),
          defaultAccount: store.defaultAccount,
        });
        return;
      }

      if (pathname === '/api/overview') {
        const store = await loadStore();
        const requested = url.searchParams.get('account') || store.defaultAccount;
        const account = pickAccount(store.accounts, requested);
        if (!account) {
          sendError(response, 404, 'ACCOUNT_NOT_FOUND', 'Unknown Mailgun account.');
          return;
        }
        const range = url.searchParams.get('range') || '7d';
        if (!RANGES.has(range)) {
          sendError(response, 400, 'RANGE_INVALID', 'Range must be 7d or 30d.');
          return;
        }
        const bypassCache = url.searchParams.get('refresh') === '1';
        const data = await buildOverview(account, range, cache, bypassCache);
        sendJson(response, 200, data);
        return;
      }

      sendError(response, 404, 'NOT_FOUND', 'Not found.');
    } catch (error) {
      if (error instanceof HttpError) {
        sendError(response, error.status, error.code, error.message);
        return;
      }
      context.logger.error('miniapp.request.failed', { code: 'REQUEST_FAILED' });
      sendError(response, 500, 'INTERNAL', 'Unexpected error while handling the request.');
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    cache.clear();
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

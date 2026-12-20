// @ts-check
/**
 * 租个仓 · 找仓轻应用 —— Node 领域服务
 * 只读服务：内置种子房源 → 筛选 / 排序 / 距离计算 → 客户端渲染
 */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const CLIENT_DIR = 'miniapp/client';
const SEED_FILE = 'miniapp/node/data/listings.json';

const AREA_BUCKETS = [
  { id: 'a1', label: '500–2000 ㎡', min: 0, max: 2000 },
  { id: 'a2', label: '2000–5000 ㎡', min: 2000, max: 5000 },
  { id: 'a3', label: '5000–10000 ㎡', min: 5000, max: 10000 },
  { id: 'a4', label: '10000+ ㎡', min: 10000, max: Infinity },
];

const PRICE_CAPS = [1.0, 1.2, 1.5, 2.0];
const RADII = [5, 10, 30, 100];
const SORTS = new Set(['rec', 'dist', 'price', 'area', 'latest']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const toRad = (d) => (d * Math.PI) / 180;

/** 两点球面距离（公里） */
function haversineKm(aLat, aLng, bLat, bLng) {
  const R = 6371;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function formatDistance(km) {
  if (km < 1) return Math.round(km * 1000) + ' m';
  return (km < 10 ? km.toFixed(1) : Math.round(km)) + ' km';
}

/** 依据查询参数筛出房源，并附带距离与排序 */
function queryListings(seed, params) {
  const mode = params.get('mode') === 'nearby' ? 'nearby' : 'city';
  const city = params.get('city') || '';
  const q = (params.get('q') || '').trim().toLowerCase();
  const uses = (params.get('use') || '').split(',').filter(Boolean);
  const bucketId = params.get('area') || '';
  const bucket = AREA_BUCKETS.find((b) => b.id === bucketId) || null;
  const priceMax = params.get('priceMax') ? num(params.get('priceMax'), Infinity) : Infinity;
  const certOnly = params.get('certOnly') === '1';
  const vacantOnly = params.get('vacantOnly') === '1';
  const radiusKm = clamp(num(params.get('radiusKm'), 30), 1, 200);
  const sort = SORTS.has(params.get('sort')) ? params.get('sort') : 'rec';

  const cityObj = seed.cities.find((c) => c.name === city) || null;

  let refLat = cityObj ? cityObj.lat : null;
  let refLng = cityObj ? cityObj.lng : null;
  let refLabel = cityObj ? city + ' · 市中心' : '';
  if (mode === 'nearby') {
    const lat = num(params.get('lat'), Number.NaN);
    const lng = num(params.get('lng'), Number.NaN);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      refLat = lat;
      refLng = lng;
      refLabel = params.get('refLabel') || '手动参照点';
    }
  }

  const items = seed.listings.filter((l) => {
    if (mode === 'city' && city && l.city !== city) return false;
    if (mode === 'nearby' && refLat !== null) {
      if (haversineKm(refLat, refLng, l.lat, l.lng) > radiusKm) return false;
    }
    if (q) {
      const hay = [l.id, l.title, l.address, l.district, l.city].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (uses.length && !uses.some((u) => l.use.includes(u))) return false;
    if (bucket && (l.area < bucket.min || l.area >= bucket.max)) return false;
    if (l.price > priceMax) return false;
    if (certOnly && l.cert.state !== 'verified') return false;
    if (vacantOnly && l.status !== 'vacant') return false;
    return true;
  });

  const withDistance = items.map((l) => {
    const distanceKm = refLat === null ? null : haversineKm(refLat, refLng, l.lat, l.lng);
    return {
      ...l,
      distanceKm,
      distanceText:
        distanceKm === null ? '' : (mode === 'nearby' ? '距你 ' : '距市中心 ') + formatDistance(distanceKm),
    };
  });

  const comparators = {
    rec: (a, b) =>
      Number(b.featured) - Number(a.featured) ||
      Number(a.status === 'vacant') - Number(b.status === 'vacant') ||
      String(b.published).localeCompare(String(a.published)),
    dist: (a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9),
    price: (a, b) => a.price - b.price || b.area - a.area,
    area: (a, b) => b.area - a.area,
    latest: (a, b) => String(b.published).localeCompare(String(a.published)),
  };
  withDistance.sort(comparators[sort]);

  return {
    items: withDistance,
    total: withDistance.length,
    totalAll: seed.listings.length,
    mode,
    sort,
    ref: refLat === null ? null : { lat: refLat, lng: refLng, label: refLabel },
    scope:
      mode === 'nearby'
        ? '我附近 ' + radiusKm + ' km 内'
        : cityObj
          ? cityObj.name + ' · ' + cityObj.districts.length + ' 个行政区'
          : '全部城市',
    filters: {
      uses,
      area: bucketId,
      priceMax: params.get('priceMax') ? priceMax : null,
      certOnly,
      vacantOnly,
      q,
    },
    facets: {
      priceCaps: PRICE_CAPS,
      radii: RADII,
      areaBuckets: AREA_BUCKETS.map((b) => ({ id: b.id, label: b.label })),
    },
  };
}

/** 单条房源详情 */
function findListing(seed, id) {
  const item = seed.listings.find((l) => l.id === id);
  if (!item) return null;
  const cityObj = seed.cities.find((c) => c.name === item.city);
  return {
    ...item,
    cityCenter: cityObj ? { lat: cityObj.lat, lng: cityObj.lng } : null,
    distanceToCenterKm: cityObj ? haversineKm(cityObj.lat, cityObj.lng, item.lat, item.lng) : null,
    useLabels: seed.useCats.filter((u) => item.use.includes(u.id)).map((u) => u.label),
  };
}

function json(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const seed = JSON.parse(await readFile(join(context.pluginRoot, SEED_FILE), 'utf8'));
  const clientRoot = normalize(join(context.pluginRoot, CLIENT_DIR));
  const indexHtml = await readFile(join(clientRoot, 'index.html'), 'utf8');

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const pathname = decodeURIComponent(url.pathname);

    if (request.method === 'GET' && (pathname === '/api/catalog' || pathname === '/api/cities')) {
      const counts = {};
      for (const l of seed.listings) counts[l.city] = (counts[l.city] || 0) + 1;
      json(response, 200, {
        useCats: seed.useCats,
        cities: seed.cities,
        counts,
        total: seed.listings.length,
        vacant: seed.listings.filter((l) => l.status === 'vacant').length,
        certified: seed.listings.filter((l) => l.cert.state === 'verified').length,
        facets: {
          priceCaps: PRICE_CAPS,
          radii: RADII,
          areaBuckets: AREA_BUCKETS.map((b) => ({ id: b.id, label: b.label })),
        },
      });
      return;
    }

    if (request.method === 'GET' && pathname === '/api/listings') {
      json(response, 200, queryListings(seed, url.searchParams));
      return;
    }

    if (request.method === 'GET' && pathname.startsWith('/api/listings/')) {
      const id = pathname.slice('/api/listings/'.length);
      const item = findListing(seed, id);
      if (!item) {
        json(response, 404, { error: 'not_found' });
        return;
      }
      json(response, 200, item);
      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      json(response, 405, { error: 'method_not_allowed' });
      return;
    }

    if (pathname === '/find' || pathname === '/' || pathname === '/find/') {
      response.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
      response.end(indexHtml);
      return;
    }

    if (pathname.startsWith('/assets/')) {
      const rel = pathname.slice('/assets/'.length);
      const target = normalize(join(clientRoot, 'assets', rel));
      if (target !== clientRoot && !target.startsWith(clientRoot + sep)) {
        json(response, 403, { error: 'forbidden' });
        return;
      }
      readFile(target)
        .then((buf) => {
          response.writeHead(200, {
            'content-type': MIME[extname(target)] || 'application/octet-stream',
            'cache-control': 'no-store',
          });
          response.end(buf);
        })
        .catch(() => json(response, 404, { error: 'not_found' }));
      return;
    }

    json(response, 404, { error: 'not_found' });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await close(server);
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

// 零依赖 CDP 工具：node capture.mjs [shots|sections|hero|og|layout|pdf] [--scale=1]
// 环境变量：SITE_ROOT（服务哪个目录，默认当前目录）、OUT_DIR（产物目录）、PAGE（截哪个页面）、PREFIX、PORT、CDP_PORT、OG_CARD
// 自带静态服务器 + Chrome headless，通过 DevTools Protocol 截图、取区域坐标与量版面。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// SITE_ROOT / OUT_DIR 让流水线把同一套工具指向构建副本与产物目录；默认值仍是本仓库
const ROOT = process.env.SITE_ROOT ? path.resolve(process.env.SITE_ROOT) : process.cwd();
const OUT = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : path.join(process.cwd(), 'artifacts');
const PORT = Number(process.env.PORT || 4399);
const CDP_PORT = Number(process.env.CDP_PORT || 9333);
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
];
const CHROME = process.env.CHROME || CHROME_CANDIDATES.find((p) => fs.existsSync(p)) || CHROME_CANDIDATES[0];
const scale = Number((process.argv.find((a) => a.startsWith('--scale=')) || '--scale=1').split('=')[1]);
const mode = process.argv[2] || 'shots';
let exitCode = 0;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.json': 'application/json',
};

const server = http.createServer((req, res) => {
  let rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-profile-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--hide-scrollbars', '--force-color-profile=srgb',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let wsUrl = '';
for (let i = 0; i < 60 && !wsUrl; i++) {
  await sleep(250);
  try {
    const v = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
    wsUrl = v.webSocketDebuggerUrl;
  } catch { /* 还没起来 */ }
}
if (!wsUrl) throw new Error('Chrome DevTools 端口未就绪');

const ws = new WebSocket(wsUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });

let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  }
};
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const call = (method, params) => send(method, params, sessionId);

await call('Page.enable');
await call('Runtime.enable');

async function goto(url) {
  const loaded = new Promise((resolve) => {
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.method === 'Page.loadEventFired' && m.sessionId === sessionId) {
        ws.removeEventListener('message', onMsg);
        resolve();
      }
    };
    ws.addEventListener('message', onMsg);
  });
  await call('Page.navigate', { url });
  await loaded;
  await call('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true });
  await sleep(700);
}

async function viewport(w, h) {
  await call('Emulation.setDeviceMetricsOverride', {
    width: w, height: h, deviceScaleFactor: scale, mobile: w < 768,
  });
}

async function shot(name, w, h, full = true) {
  await viewport(w, h);
  // 整页截图前先滚一遍，触发所有滚动进场（否则 captureBeyondViewport 会让 IO 同时触发、元素停在透明态）
  if (full) {
    // 站点开了 scroll-behavior:smooth，程序化 scrollTo 会被动画化而永远追不上，必须临时关掉
    await call('Runtime.evaluate', { expression: "document.documentElement.style.scrollBehavior='auto'" });
    const { cssContentSize } = await call('Page.getLayoutMetrics');
    const step = Math.max(400, Math.round(h * 0.7));
    for (let y = 0; y <= cssContentSize.height; y += step) {
      await call('Runtime.evaluate', { expression: `scrollTo(0, ${y})` });
      await sleep(200);
    }
    await call('Runtime.evaluate', { expression: 'scrollTo(0, 0)' });
    await sleep(1100);
  }
  const { cssContentSize } = await call('Page.getLayoutMetrics');
  const clip = full
    ? { x: 0, y: 0, width: cssContentSize.width, height: Math.ceil(cssContentSize.height), scale: 1 }
    : undefined;
  const { data } = await call('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: full, ...(clip ? { clip } : {}),
  });
  const file = path.join(OUT, `${process.env.PREFIX || ''}${name}.png`);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`${process.env.PREFIX || ''}${name}.png  ${Math.round(clip ? clip.width : w)}x${Math.round(clip ? clip.height : h)}  ${(fs.statSync(file).size / 1024).toFixed(0)}KB`);
}

fs.mkdirSync(OUT, { recursive: true });
const url = `http://127.0.0.1:${PORT}/${process.env.PAGE || 'index.html'}`;

if (mode === 'regions') {
  await goto(url);
  const { result } = await call('Runtime.evaluate', {
    returnByValue: true,
    expression: `JSON.stringify([...document.querySelectorAll('[data-region]')].map(el => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.region, top: Math.round(r.top + scrollY), height: Math.round(r.height) };
    }))`,
  });
  fs.writeFileSync(path.join(OUT, 'regions.json'), result.value);
  console.log(result.value);
} else if (mode === 'sections') {
  // 逐区块出图，用来逐屏自查排版细节
  await goto(url);
  await viewport(1440, 900);
  const { result } = await call('Runtime.evaluate', {
    returnByValue: true,
    expression: `JSON.stringify([...document.querySelectorAll('[data-region]')].map(el => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.region, top: Math.round(r.top + scrollY), height: Math.round(r.height) };
    }))`,
  });
  // 先滚一遍触发懒加载，否则区块截图里图片是空的
  await call('Runtime.evaluate', { expression: "document.documentElement.style.scrollBehavior='auto'" });
  const { cssContentSize } = await call('Page.getLayoutMetrics');
  for (let y = 0; y <= cssContentSize.height; y += 700) {
    await call('Runtime.evaluate', { expression: `scrollTo(0, ${y})` });
    await sleep(150);
  }
  await call('Runtime.evaluate', { expression: 'scrollTo(0, 0)' });
  await sleep(800);
  const regions = JSON.parse(result.value);
  for (const r of regions) {
    if (!r.height) continue;
    const { data } = await call('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: r.top, width: 1440, height: Math.min(r.height, 6000), scale: 1 },
    });
    const file = path.join(OUT, `${process.env.PREFIX || ''}section-${r.id}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`${process.env.PREFIX || ''}section-${r.id}.png  ${1440}x${r.height}`);
  }
} else if (mode === 'hero') {
  // 指定视口截首屏：VIEW=390x844 node .design/capture.mjs hero
  const [w, h] = (process.env.VIEW || '390x844').split('x').map(Number);
  await goto(url);
  await shot(process.env.NAME || `hero-${w}`, w, h, false);
} else if (mode === 'og') {
  await goto(`http://127.0.0.1:${PORT}/${process.env.OG_CARD || '.design/og-card.html'}`);
  await shot('og-cover', 1200, 630, false);
  fs.copyFileSync(path.join(OUT, 'og-cover.png'), path.join(ROOT, 'assets/img/og-cover.png'));
  console.log('assets/img/og-cover.png');
} else if (mode === 'pdf') {
  // 打印稿 PDF：A4、打印底色、@media print 的变量回落全部生效
  await goto(url);
  const { data } = await call('Page.printToPDF', {
    printBackground: true,
    preferCSSPageSize: true,
    paperWidth: 8.27,
    paperHeight: 11.69,
    marginTop: 0.4,
    marginBottom: 0.4,
    marginLeft: 0.4,
    marginRight: 0.4,
  });
  const file = path.join(OUT, `${process.env.NAME || 'print-draft'}.pdf`);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`${file}  ${(fs.statSync(file).size / 1024).toFixed(0)}KB`);
  console.log(`RESULT ${JSON.stringify({ check: 'pdf', file, exit: 0 })}`);
} else if (mode === 'layout') {
  // 版面自检：三档视口量横向溢出与图片比例，不合格退出码 1
  const VIEWPORTS = [[1440, 900, 'desktop'], [1100, 900, 'tablet'], [390, 844, 'mobile']];
  const findings = [];
  let imgChecked = 0;
  for (const [w, h, label] of VIEWPORTS) {
    await viewport(w, h);
    await goto(url);
    const { result } = await call('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const de = document.documentElement;
        // 站点把 overflow-x 藏在 body 上，不临时放开就量不出真实溢出
        const prevHtml = de.style.overflowX;
        const prevBody = document.body.style.overflowX;
        de.style.overflowX = 'visible';
        document.body.style.overflowX = 'visible';
        const vw = de.clientWidth;
        const sw = de.scrollWidth;
        const over = [];
        if (sw > vw + 1) {
          for (const el of document.querySelectorAll('body *')) {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            if (r.right > vw + 1 || r.left < -1) {
              over.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 60), left: Math.round(r.left), right: Math.round(r.right) });
              if (over.length >= 8) break;
            }
          }
        }
        const imgs = [];
        for (const img of document.images) {
          if (!img.naturalWidth || !img.naturalHeight) continue;
          const r = img.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          const fit = getComputedStyle(img).objectFit || 'fill';
          imgs.push({
            src: img.getAttribute('src'),
            fit,
            nat: +(img.naturalWidth / img.naturalHeight).toFixed(3),
            box: +(r.width / r.height).toFixed(3),
            w: Math.round(r.width),
            h: Math.round(r.height),
          });
        }
        de.style.overflowX = prevHtml;
        document.body.style.overflowX = prevBody;
        return JSON.stringify({ vw, sw, over, imgs });
      })()`,
    });
    const data = JSON.parse(result.value);
    if (data.sw > data.vw + 1) {
      findings.push({ viewport: label, type: 'overflow', detail: `文档宽 ${data.sw} > 视口 ${data.vw}`, elements: data.over });
      console.log(`FAIL  ${label}  横向溢出：文档宽 ${data.sw} > 视口 ${data.vw}`);
      for (const el of data.over) console.log(`        ${el.tag}.${el.cls}  left=${el.left} right=${el.right}`);
    } else {
      console.log(`PASS  ${label}  无横向溢出（文档宽 ${data.sw} = 视口 ${data.vw}）`);
    }
    for (const im of data.imgs) {
      imgChecked++;
      if (im.w < 8 || im.h < 8) {
        findings.push({ viewport: label, type: 'image-collapse', detail: `${im.src} 塌陷到 ${im.w}×${im.h}`, images: [im] });
        console.log(`FAIL  ${label}  图片塌陷：${im.src}  ${im.w}×${im.h}`);
        continue;
      }
      if (im.fit === 'fill' || im.fit === 'stretch') {
        const drift = Math.abs(im.nat - im.box) / im.nat;
        if (drift > 0.02) {
          findings.push({ viewport: label, type: 'image-ratio', detail: `${im.src} 比例失真 ${(drift * 100).toFixed(1)}%（原图 ${im.nat} / 渲染 ${im.box}）`, images: [im] });
          console.log(`FAIL  ${label}  图片比例失真：${im.src}  ${(drift * 100).toFixed(1)}%（原图 ${im.nat} / 渲染 ${im.box}）`);
        }
      }
    }
  }
  console.log(`\n版面自检：三档视口 ${VIEWPORTS.length} 档，图片 ${imgChecked} 张次检查，${findings.length ? `${findings.length} 项不达标` : '全部通过'}`);
  console.log(`RESULT ${JSON.stringify({ check: 'layout', viewports: VIEWPORTS.length, images: imgChecked, failed: findings.length, findings, exit: findings.length ? 1 : 0 })}`);
  exitCode = findings.length ? 1 : 0;
} else {
  await goto(url);
  await shot('desktop-full', 1440, 900);
  await shot('desktop-hero', 1440, 900, false);
  await shot('tablet-full', 1100, 900);
  await shot('mobile-full', 390, 844);
}

ws.close();
chrome.kill();
server.close();
try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome 退出前还在写 profile，残留交给系统清理 */ }
process.exit(exitCode);

// 端到端验证：本地假飞书 webhook，验证「加密配置 → 到点判断 → 发送 → 写入发送记录」整链
// 注意：会临时改写数据目录 settings.json 的 webhookEnc / catchupDays，结束后还原；
// 请只在测试数据目录运行（用 WANNENG_DATA_DIR 指向临时数据目录，避免动真实数据）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeDir = path.resolve(here, '..', 'miniapp', 'node');
const loadNode = (name) => import(pathToFileURL(path.join(nodeDir, name)).href);

const { encryptString, tryLoadKey } = await loadNode('crypto.mjs');
const { runNotifier, defaultDataRoot, defaultKeyFile } = await loadNode('notify.mjs');

const DATA_ROOT = process.env.WANNENG_DATA_DIR || defaultDataRoot();
const settingsFile = path.join(DATA_ROOT, 'data', 'settings.json');
const deliveriesFile = path.join(DATA_ROOT, 'data', 'deliveries.json');
const keyFile = process.env.WANNENG_KEY_FILE || defaultKeyFile();

const received = [];
const srv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    received.push(body);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 0, msg: 'success' }));
  });
});
await new Promise((r) => srv.listen(8799, '127.0.0.1', r));

const key = tryLoadKey(keyFile);
const original = fs.readFileSync(settingsFile, 'utf8');
const settings = JSON.parse(original);
settings.webhookEnc = encryptString(key, 'http://127.0.0.1:8799/hook');
settings.catchupDays = 1; // 让今天 09:00 的实例进入「到点可发」窗口
fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n');

try {
  const summary = await runNotifier();
  console.log('--- summary:', JSON.stringify(summary, null, 1));
  console.log('--- webhook 收到的消息数:', received.length);
  if (received[0]) {
    const payload = JSON.parse(received[0]);
    const md = payload?.card?.elements?.[0]?.text?.content;
    console.log('--- 卡片标题:', payload?.card?.header?.title?.content);
    console.log('--- 卡片正文:\n' + md);
  }
  const deliveries = JSON.parse(fs.readFileSync(deliveriesFile, 'utf8'));
  console.log('--- deliveries 记录:', JSON.stringify(deliveries.records.map((r) => ({
    key: r.key, title: r.title, status: r.status, attempts: r.attempts, sentAt: r.sentAt,
  })), null, 1));
} finally {
  fs.writeFileSync(settingsFile, original); // 还原 settings（清掉测试 webhook）
  srv.close();
}

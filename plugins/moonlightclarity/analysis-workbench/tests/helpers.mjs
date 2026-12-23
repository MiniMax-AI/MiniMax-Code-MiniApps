import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../miniapp/node/server.mjs';

export const pluginRoot = fileURLToPath(new URL('..', import.meta.url));

/** Start the real entry on a free port with its own empty data directory. */
export async function launch(t, dataDir) {
  const own = dataDir ?? await mkdtemp(join(tmpdir(), 'analysis-workbench-'));
  const port = await freePort();
  const controller = new AbortController();
  const log = [];
  const logger = Object.fromEntries(['debug', 'info', 'warn', 'error'].map((level) => [level, (...args) => log.push([level, ...args])]));
  const app = await start({ pluginRoot, dataDir: own, listen: { host: '127.0.0.1', port }, logger, signal: controller.signal });
  t.after(async () => {
    await app.dispose();
    if (!dataDir) await rm(own, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  let id = 0;
  const rpc = async (method, params) => {
    const response = await fetch(`${base}/mcp/analysis-workbench`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    return response.json();
  };
  /** The Agent's side: one tool, chosen by action. */
  const agent = async (action, input = {}) => {
    const { result } = await rpc('tools/call', { name: 'analysis', arguments: { action, ...input } });
    const { text } = result.content[0];
    if (result.isError) throw new Error(text);
    const images = result.content.slice(1);
    return { ...JSON.parse(text), ...(images.length ? { images } : {}) };
  };
  /** The page's side. */
  const page = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(base + '/api/' + path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json();
    if (!response.ok) throw new Error(`${response.status} ${value.error.code}: ${value.error.message}`);
    return value;
  };
  return { app, base, controller, dataDir: own, log, rpc, agent, page };
}

async function freePort() {
  const { createServer } = await import('node:http');
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** A small real PDF with one line of text per page. */
export function makePdf(lines) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${lines.length} /Kids [${lines.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  lines.forEach((line, i) => {
    const content = `BT /F1 18 Tf 72 700 Td (${line}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => { const at = body.length; body += `${i + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => String(at).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

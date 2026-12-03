import { mkdtempSync, rmSync } from 'node:fs';
import { deflateRawSync, crc32 } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../miniapp/node/server.mjs';

const root = process.argv[2];
const dataDir = mkdtempSync(join(tmpdir(), 'cbd-audit-'));
const PORT = 18711;
const BASE = 'http://127.0.0.1:' + PORT;

const controller = new AbortController();
const context = {
  pluginId: 'store-data-consistency-audit',
  pluginRoot: root,
  dataDir,
  listen: { host: '127.0.0.1', port: PORT },
  signal: controller.signal,
  logger: { info() {}, warn() {}, error() {}, debug() {} },
  capabilities: { has: () => true }
};


function buildXlsxFixture() {
  const rows = [
    ['门店ID','门店名称','归属老板','合伙人','成员数','归属状态'],
    ['S001','城西店','zhang_owner','li_partner','2','已归属'],
    ['S002','中心广场店','zhang_owner','','1','已归属'],
    ['S003','滨江店','','','0','未归属'],
    ['S004','滨江店','','','0','未归属']
  ];
  const strings = [];
  const index = new Map();
  const sid = (value) => {
    if (!index.has(value)) {
      index.set(value, strings.length);
      strings.push(value);
    }
    return index.get(value);
  };
  const cellIndex = rows.map((row) => row.map(sid));
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let sst = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + strings.length + '" uniqueCount="' + strings.length + '">';
  for (const s of strings) sst += '<si><t xml:space="preserve">' + esc(s) + '</t></si>';
  sst += '</sst>';
  const colref = (i) => {
    let ref = '';
    i += 1;
    while (i > 0) {
      const rem = (i - 1) % 26;
      ref = String.fromCharCode(65 + rem) + ref;
      i = Math.floor((i - 1) / 26);
    }
    return ref;
  };
  let sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
  rows.forEach((row, r) => {
    sheet += '<row r="' + (r + 1) + '" spans="1:' + row.length + '">';
    row.forEach((v, c) => {
      sheet += '<c r="' + colref(c) + (r + 1) + '" t="s"><v>' + cellIndex[r][c] + '</v></c>';
    });
    sheet += '</row>';
  });
  sheet += '</sheetData></worksheet>';
  const workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="门店" sheetId="1" state="visible" r:id="rId1"/></sheets></workbook>';
  const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>';
  const rootrels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
  const ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>';

  const files = [
    ['[Content_Types].xml', ct],
    ['_rels/.rels', rootrels],
    ['xl/workbook.xml', workbook],
    ['xl/_rels/workbook.xml.rels', rels],
    ['xl/sharedStrings.xml', sst],
    ['xl/worksheets/sheet1.xml', sheet]
  ];

  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const deflated = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const localOffset = offset;
    chunks.push(local, nameBuf, deflated);
    offset += local.length + nameBuf.length + deflated.length;
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(deflated.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(localOffset, 42);
    central.push(Buffer.concat([cd, nameBuf]));
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

const results = [];
function check(name, cond, extra) {
  results.push({ name, ok: !!cond, extra: extra || '' });
}

const lifecycle = await start(context);
check('start() resolved', !!lifecycle);

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(BASE + '/api/bootstrap');
      if (res.ok) return true;
    } catch (e) { void e; }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

const up = await waitForServer();
check('server listens', up);

if (up) {
  const boot = await (await fetch(BASE + '/api/bootstrap')).json();
  check('bootstrap table fields = 4', boot.tableFields && Object.keys(boot.tableFields).length === 4);
  check('bootstrap categories = 5', boot.categories && Object.keys(boot.categories).length === 5);
  check('bootstrap severities', boot.severities && Object.keys(boot.severities).length === 3);

  const html = await (await fetch(BASE + '/dashboard')).text();
  check('dashboard html served', html.indexOf('门店数据一致性体检台') > 0);
  const js = await fetch(BASE + '/app.js');
  check('app.js served', js.status === 200);
  const css = await fetch(BASE + '/styles.css');
  check('styles.css served', css.status === 200);

  const sample = await (await fetch(BASE + '/api/sample')).json();
  check('sample 4 tables', Object.keys(sample.tables).length === 4);
  check('sample maps store name', sample.tables.stores.mapping.name === '门店名称');
  check('sample maps member relation', sample.tables.members.mapping.relation === '关系');
  check('sample maps scope', sample.tables.publications.mapping.scope === '发布范围');

  const csv = '门店ID,门店名称,归属老板,合伙人,成员数,归属状态\nS1,城西店,zhang_owner,li_partner,2,已归属\nS2,中心广场店,zhang_owner,,1,已归属\n';
  const parse = await (await fetch(BASE + '/api/parse', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ table: 'stores', filename: 'stores.csv', contentBase64: Buffer.from(csv, 'utf8').toString('base64') })
  })).json();
  check('csv columns', parse.columns && parse.columns.length === 6);
  check('csv rows', parse.rows && parse.rows.length === 2);
  check('csv auto mapping', parse.mapping && parse.mapping.name === '门店名称');

  const xlsxBytes = buildXlsxFixture();
  const xlsx = await (await fetch(BASE + '/api/parse', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ table: 'stores', filename: 'stores.xlsx', contentBase64: xlsxBytes.toString('base64') })
  })).json();
  check('xlsx format detected', xlsx.format === 'xlsx');
  check('xlsx sheet name', xlsx.sheetName === '门店', String(xlsx.sheetName));
  check('xlsx columns', xlsx.columns && xlsx.columns.length === 6, JSON.stringify(xlsx.columns));
  check('xlsx rows', xlsx.rows && xlsx.rows.length === 4, String(xlsx.rows && xlsx.rows.length));
  check('xlsx cell value', xlsx.rows[0][1] === '城西店', JSON.stringify(xlsx.rows && xlsx.rows[0]));
  check('xlsx auto mapping', xlsx.mapping && xlsx.mapping.name === '门店名称');
  check('xlsx duplicate detectable', (await (await fetch(BASE + '/api/diagnose', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tables: { stores: { columns: xlsx.columns, rows: xlsx.rows, mapping: xlsx.mapping } } })
  })).json()).findings.some((f) => f.category === 'duplicate_store'));

  const badParse = await fetch(BASE + '/api/parse', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ table: 'stores', filename: 'x.xlsx', contentBase64: Buffer.from('not a zip', 'utf8').toString('base64') })
  });
  check('bad xlsx returns 400', badParse.status === 400);

  const diag = await (await fetch(BASE + '/api/diagnose', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tables: sample.tables })
  })).json();
  const cats = {};
  diag.findings.forEach((f) => { cats[f.category] = (cats[f.category] || 0) + 1; });
  check('issues found', diag.findings.length > 0, 'total=' + diag.findings.length);
  check('duplicate_store', (cats.duplicate_store || 0) > 0, JSON.stringify(cats));
  check('zero_member', (cats.zero_member || 0) > 0, JSON.stringify(cats));
  check('role_conflict', (cats.role_conflict || 0) > 0, JSON.stringify(cats));
  check('filter_empty', (cats.filter_empty || 0) > 0, JSON.stringify(cats));
  check('publish_scope', (cats.publish_scope || 0) > 0, JSON.stringify(cats));
  check('summary matches', diag.summary.findings === diag.findings.length);
  check('every finding has suggestion', diag.findings.every((f) => f.suggestion && f.suggestion.length > 10));
  check('every finding has evidence', diag.findings.every((f) => Array.isArray(f.evidence) && f.evidence.length > 0));

  const first = diag.findings[0].id;
  const dec = await (await fetch(BASE + '/api/decision', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: first, status: 'accepted', note: '已核对' })
  })).json();
  check('decision stored', dec.decisions[first] && dec.decisions[first].status === 'accepted');
  check('decision note kept', dec.decisions[first].note === '已核对');

  const csvReport = await (await fetch(BASE + '/api/report?format=csv')).text();
  const csvLines = csvReport.trim().split(/\r?\n/);
  check('csv report header', csvLines[0].indexOf('问题编号') === 0, csvLines[0]);
  check('csv report columns', csvLines[0].split(',').length === 9, String(csvLines[0].split(',').length));
  check('csv report row count', csvLines.length === diag.findings.length + 1, csvLines.length + ' vs ' + (diag.findings.length + 1));
  check('csv report has decision', csvReport.indexOf('已确认需修正') > 0);
  check('csv report has suggestion column', csvLines[0].indexOf('修正建议') > 0);
  const md = await (await fetch(BASE + '/api/report?format=markdown')).text();
  check('markdown title', md.indexOf('# 门店数据一致性诊断报告') === 0);
  check('markdown has sections', md.indexOf('重复门店') > 0);
  check('markdown is not csv', md.indexOf('问题编号') === -1);
  check('markdown has summary', md.indexOf('共发现 ' + diag.summary.findings + ' 个问题') > 0);
  check('markdown has decision', md.indexOf('已确认需修正') > 0);

  const nf = await fetch(BASE + '/api/unknown');
  check('404 route', nf.status === 404);

  const reset = await (await fetch(BASE + '/api/reset', { method: 'POST' })).json();
  check('reset clears', reset.findings.length === 0);
  const after = await (await fetch(BASE + '/api/bootstrap')).json();
  check('reset persisted', after.findings.length === 0 && Object.keys(after.decisions).length === 0);

  const tpl = await (await fetch(BASE + '/api/template?table=stores')).json();
  check('template csv', tpl.csv && tpl.csv.indexOf('门店名称') > 0);
}

console.log('\n=== RESULTS ===');
let failed = 0;
for (const r of results) {
  if (!r.ok) failed += 1;
  console.log((r.ok ? 'PASS' : 'FAIL') + ' | ' + r.name + (r.extra ? ' | ' + r.extra : ''));
}
console.log('TOTAL ' + results.length + ', FAILED ' + failed);

await lifecycle.dispose();
controller.abort();
rmSync(dataDir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);

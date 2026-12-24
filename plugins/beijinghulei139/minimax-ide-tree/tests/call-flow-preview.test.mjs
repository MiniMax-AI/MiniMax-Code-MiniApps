import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const preview = require('../miniapp/client/call-flow-preview.js');

test('isClickGesture treats small pointer movement as click and larger movement as drag', () => {
  assert.equal(preview.isClickGesture(100, 100, 100, 100), true);
  assert.equal(preview.isClickGesture(100, 100, 103, 102), true);
  assert.equal(preview.isClickGesture(100, 100, 103, 103), true);
  assert.equal(preview.isClickGesture(100, 100, 104, 104), false);
  assert.equal(preview.isClickGesture(100, 100, 105, 100), false);
  assert.equal(preview.isClickGesture(100, 100, 100, 130), false);
});

test('isClickGesture respects a custom tolerance and rejects invalid coordinates', () => {
  assert.equal(preview.isClickGesture(0, 0, 9, 0, 10), true);
  assert.equal(preview.isClickGesture(0, 0, 11, 0, 10), false);
  assert.equal(preview.isClickGesture(0, 0, 2, 0, 0), true);
  assert.equal(preview.isClickGesture(NaN, 0, 0, 0), false);
  assert.equal(preview.isClickGesture(undefined, 0, 0, 0), false);
  assert.equal(preview.isClickGesture(null, 0, 0, 0), false);
});

test('previewUnavailableReason explains binary, image and document files', () => {
  assert.equal(preview.previewUnavailableReason({ binary: false, content: 'x' }), null);
  assert.match(preview.previewUnavailableReason({ binary: true }), /不是文本内容/);
  assert.match(preview.previewUnavailableReason({ image: { mime: 'image/png' } }), /图片/);
  assert.match(preview.previewUnavailableReason({ document: { kind: 'pdf' } }), /文档/);
  assert.match(preview.previewUnavailableReason(null), /为空/);
});

test('previewTruncationNotice reports truncated bytes and lines', () => {
  assert.equal(preview.previewTruncationNotice({ truncated: false, content: 'x' }), null);
  assert.equal(preview.previewTruncationNotice({ truncated: true, binary: true }), null);
  assert.equal(
    preview.previewTruncationNotice({ truncated: true, truncatedBytes: true, truncatedLines: true }, 4000),
    '文件较大，仅显示前 256 KB，仅显示前 4000 行。',
  );
  assert.equal(preview.previewTruncationNotice({ truncated: true, truncatedLines: true }, 300), '文件较大，仅显示前 300 行。');
  assert.equal(preview.previewTruncationNotice({ truncated: true, truncatedBytes: true }), '文件较大，仅显示前 256 KB。');
  assert.equal(preview.previewTruncationNotice({ truncated: true }), null);
});

test('client wiring registers the call-flow preview module and hooks click selection', () => {
  const root = new URL('../', import.meta.url);
  const html = readFileSync(new URL('miniapp/client/index.html', root), 'utf8');
  const server = readFileSync(new URL('miniapp/node/server.mjs', root), 'utf8');
  const app = readFileSync(new URL('miniapp/client/app.js', root), 'utf8');
  const css = readFileSync(new URL('miniapp/client/app.css', root), 'utf8');
  assert.match(html, /\/assets\/call-flow-preview\.js/);
  assert.match(server, /'\/assets\/call-flow-preview\.js'/);
  assert.match(app, /isClickGesture/);
  assert.match(app, /function selectCallFlowFile\(/);
  assert.match(app, /function buildCallFlowPreview\(/);
  assert.match(css, /\.call-flow-preview-body/);
});

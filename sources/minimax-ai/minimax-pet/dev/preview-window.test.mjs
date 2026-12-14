import assert from 'node:assert/strict';
import test from 'node:test';
import { previewWindowBounds } from '../miniapp/node/preview-window.mjs';

test('the preview is centered at half the work-area width and height, including on a second monitor', () => {
  assert.deepEqual(previewWindowBounds({ x: 0, y: 0, width: 1920, height: 1080 }),
    { x: 480, y: 270, width: 960, height: 540 });
  assert.deepEqual(previewWindowBounds({ x: -1600, y: 40, width: 1600, height: 900 }),
    { x: -1200, y: 265, width: 800, height: 450 });
});

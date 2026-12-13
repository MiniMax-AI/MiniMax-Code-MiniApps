import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

test('mail HTML is sanitized in an opaque frame; remote resources require an explicit choice', async () => {
  const dom = new JSDOM();
  Object.assign(globalThis, { window: dom.window, DOMParser: dom.window.DOMParser });
  try {
    const { htmlFrameDocument, FRAME_SCRIPT } =
      await import('../src/client/ui/lib/html-frame-document');
    const malicious =
      '<base href="https://attacker.test"><script>steal()</script><form action="https://attacker.test"><input></form><p onclick="steal()">Hello</p><a href="javascript:steal()">bad</a><img src="https://tracker.test/pixel" onerror="steal()"><img src="/api/state"><div data-dela-zoom="https://attacker.test">x</div>';
    const html = htmlFrameDocument(malicious, { remoteImages: false, rootSize: 16 });
    const parsed = new dom.window.DOMParser().parseFromString(html, 'text/html');
    assert.equal(parsed.querySelectorAll('script').length, 1);
    assert.equal(parsed.querySelector('script')?.textContent, FRAME_SCRIPT);
    assert.equal(
      parsed.querySelectorAll('form,input,[onclick],[onerror],[data-dela-zoom],base').length,
      0,
    );
    assert.equal(parsed.querySelector('a')?.hasAttribute('href'), false);
    assert.ok(
      ![...parsed.querySelectorAll('img')].some((img) => img.getAttribute('src')?.startsWith('/')),
    );
    const csp =
      parsed.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ??
      '';
    assert.match(csp, /img-src data:;/);
    assert.match(csp, /font-src 'none'/);
    const hash = createHash('sha256').update(FRAME_SCRIPT).digest('base64');
    assert.ok(csp.includes(hash));
    assert.ok((await readFile('src/server/index.ts', 'utf8')).includes(hash));
    const allowed = htmlFrameDocument(malicious, { remoteImages: true, rootSize: 16 });
    assert.match(allowed, /img-src data: https: http:/);
  } finally {
    dom.window.close();
  }
});

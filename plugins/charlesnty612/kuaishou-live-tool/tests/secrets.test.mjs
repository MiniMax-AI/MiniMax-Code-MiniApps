// 凭证存储：并发写串行化、唯一临时文件、失败不留 .tmp。
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { SecretStore } from '../miniapp/node/lib/secrets.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-secrets-');
const cookies = (n) => [{ name: 'userId', value: String(n) }, { name: 'passToken', value: 'pt' + n }];

await testAsync('P2-12 并发 20 次 save 同账号：无 ENOENT、无残留 .tmp、最终合法 JSON', async () => {
  const dir = path.join(t.dir, 'concurrent');
  const store = new SecretStore({ dir });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => (
    store.save('账号_x', cookies(i)).then(() => 'ok', (e) => e.code || String(e))
  )));
  equal(results.filter((r) => r === 'ok').length, 20, '并发写不应失败：' + JSON.stringify(results));
  const raw = await readFile(store.fileFor('账号_x'), 'utf8');
  const parsed = JSON.parse(raw); // 非法 JSON 会抛，测试即红
  equal(Array.isArray(parsed.cookies), true);
  const leftovers = (await readdir(dir)).filter((n) => n.endsWith('.tmp'));
  equal(leftovers, [], '不许残留临时文件：' + JSON.stringify(leftovers));
});

await testAsync('P2-12 不同账号可并行写（串行化只在同一账号内）', async () => {
  const dir = path.join(t.dir, 'multi-account');
  const store = new SecretStore({ dir });
  const results = await Promise.all(['账号_a', '账号_b', '账号_c'].map((id, i) => (
    store.save(id, cookies(i)).then(() => 'ok', (e) => e.code || String(e))
  )));
  equal(results, ['ok', 'ok', 'ok']);
  for (const id of ['账号_a', '账号_b', '账号_c']) {
    const parsed = JSON.parse(await readFile(store.fileFor(id), 'utf8'));
    equal(Array.isArray(parsed.cookies), true);
  }
});

summary();
t.cleanup();

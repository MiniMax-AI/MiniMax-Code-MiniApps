// 备货「用户停止」收尾分支：真正发加货架请求之前就被要求停。
//
// 为什么单独立一份：这条分支在改造里一度留下过未定义调用（正常跑满整批的用例
// 一次都走不到它，全量全绿也发现不了）。这里把该分支返回体的字段逐字钉住，
// 并且分别覆盖它的两个入口 —— 一步开头的那次判停，与搜索循环第一圈的判停。
//
// 断言口径：期望串是手写的字面量，不调用 stockProgress 现算，避免「期望跟着实现一起改」。
import { runStockStep } from '../miniapp/node/lib/stock-service.mjs';
import { emptyStockCursor } from '../miniapp/node/lib/stock.mjs';
import { testAsync, equal, summary } from './_harness.mjs';

/** 平台替身：用户已经要求停，任何一次搜索都算错。 */
const forbiddenSearchClient = () => {
  const calls = { searches: 0 };
  return {
    calls,
    async searchItems() { calls.searches += 1; throw new Error('用户停止时不应发搜索请求'); },
  };
};

/** 待消化的积压行（用户停止要在挑它、写它之前生效）。 */
const backlogRow = { relItemId: '10', distributeItemId: 'd10', soldCount: 100, shelvedAt: 0, shelfFails: 0 };

// ---------------------------------------------------------------------------
// 入口一：一步开头即判停（早于依赖校验，也早于积压挑选与写入）
// ---------------------------------------------------------------------------
await testAsync('一步开头即收到停止：四个字段逐字，且连依赖都不需要就能停', async () => {
  const client = forbiddenSearchClient();
  // 故意不给 applyShelf：若判停晚于依赖校验，这里会返回 no_deps，用例即红。
  const out = await runStockStep({
    client,
    cursor: emptyStockCursor({ need: 5, keyword: '口红' }),
    rows: [backlogRow],
    deps: {},
    isStopped: () => true,
    sleep: async () => {},
  });

  equal(out.action, 'done');
  equal(out.stop, true);
  equal(out.stopReason, 'user');
  equal(out.cursor.stopText, '收到停止信号');
  equal(out.cursor.phase, 'stopped');
  equal(out.message, '备货中途停止：已上货架 0/5 件，剩余 5 件；原因：收到停止信号');
  equal(out.cursor.progress.text, '备货中途停止：已上货架 0/5 件，剩余 5 件；原因：收到停止信号');
  equal(out.writeCalls, 0, '停的时候不许有任何写入');
  equal(out.cursor.shelved, 0);
  equal(out.cursor.tried, [], '停止发生在挑货之前：tried 不该被写入');
  equal(out.cursor.lastStep, '');
  equal(client.calls.searches, 0);
});

// ---------------------------------------------------------------------------
// 入口二：没有积压、进入搜索循环的第一圈即判停（一次搜索请求都不发）
// ---------------------------------------------------------------------------
await testAsync('搜索循环第一圈即收到停止：四个字段逐字，且一次搜索都不发', async () => {
  const client = forbiddenSearchClient();
  let shelfWrites = 0;
  const cursor = emptyStockCursor({ need: 10, keyword: '口红' });
  cursor.shelved = 3;
  cursor.skipped = 1;
  cursor.failed = 2;
  const out = await runStockStep({
    client,
    cursor,
    rows: [],
    deps: { applyShelf: async () => { shelfWrites += 1; return { writeCalls: 1, state: 'success' }; } },
    isStopped: () => true,
    sleep: async () => {},
  });

  equal(out.action, 'done');
  equal(out.stop, true);
  equal(out.stopReason, 'user');
  equal(out.cursor.stopText, '收到停止信号');
  equal(out.cursor.phase, 'stopped');
  equal(out.message, '备货中途停止：已上货架 3/10 件，剩余 7 件，跳过 1 件，失败 2 件；原因：收到停止信号');
  equal(out.cursor.progress.text, '备货中途停止：已上货架 3/10 件，剩余 7 件，跳过 1 件，失败 2 件；原因：收到停止信号');
  equal(out.writeCalls, 0);
  equal(shelfWrites, 0, '停的时候不许加货架');
  equal(client.calls.searches, 0, '停的时候不许搜货');
  equal(out.cursor.pageNo, 0);
  equal(out.cursor.pcursor, 0);
  equal(out.cursor.seen, []);
});

summary();

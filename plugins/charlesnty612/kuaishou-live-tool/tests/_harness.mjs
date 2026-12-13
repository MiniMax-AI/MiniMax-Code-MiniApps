// 极简测试脚手架：零依赖，每个文件独立进程跑。
//
// 为什么不用现成框架：项目要能在宿主里随包运行，多一个依赖就多一份"装不上"的
// 失败面；这里只需要断言 + SUMMARY 行，够用且输出格式固定（test-all 依赖它）。
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let passed = 0;
const failures = [];

export function test(name, fn) {
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      throw new Error('test() 不接受 async 函数，请用 testAsync()');
    }
    passed += 1;
    console.log('ok   ' + name);
  } catch (e) {
    failures.push({ name, error: e });
    console.log('FAIL ' + name + '\n     ' + (e?.message || String(e)));
  }
}

export async function testAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('ok   ' + name);
  } catch (e) {
    failures.push({ name, error: e });
    console.log('FAIL ' + name + '\n     ' + (e?.message || String(e)));
  }
}

export function assert(cond, message = '断言失败') {
  if (!cond) throw new Error(message);
}

export function equal(actual, expected, message = '') {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((message ? message + '：' : '') + '期望 ' + b + '，实际 ' + a);
}

export function throws(fn, matcher, message = '') {
  let threw = null;
  try { fn(); } catch (e) { threw = e; }
  if (!threw) throw new Error((message ? message + '：' : '') + '期望抛错，但没有抛');
  if (matcher) {
    const text = String(threw.message || threw);
    const ok = typeof matcher === 'string' ? text.includes(matcher) : matcher.test(text);
    if (!ok) throw new Error((message ? message + '：' : '') + '错误文案不含预期内容：' + text);
  }
  return threw;
}

/** 临时数据目录：测试结束即删，不把测试数据留在用户机器上。 */
export function tempDir(prefix = 'ks-test-') {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 已被占用则留给系统清理 */ } },
  };
}

export function summary() {
  console.log('SUMMARY ' + passed + ' passed, ' + failures.length + ' failed');
  process.exitCode = failures.length === 0 ? 0 : 1;
}

/**
 * 固定时钟：让去重窗口/节流这类时间敏感逻辑可确定地断言。
 * 用法：把 now 注入被测对象后，**必须**用 advance(ms) 推进时钟来模拟 sleep 过去，
 * 不要只注入 now 而让真实定时器空转——真实 Date.now 跨过余量后 wait 会跌破阈值，
 * 导致「连点两次补足 2.5 秒间隔」这类用例偶发红（见 tests/cart-domain.test.mjs）。
 */
export function fakeClock(start = 1_700_000_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => { t += ms; },
    set: (v) => { t = v; },
  };
}

export function fakeSleep() {
  const calls = [];
  const fn = (ms) => { calls.push(ms); return Promise.resolve(); };
  fn.calls = calls;
  return fn;
}

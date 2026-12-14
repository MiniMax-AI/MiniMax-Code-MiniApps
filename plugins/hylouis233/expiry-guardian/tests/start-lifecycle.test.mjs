// 启动生命周期测试：`start(context)` 必须真的能把插件拉起来。
//
// 2026-12-02 实测事故：
//   `start()` 的第一条语句给 `hostLogger` 赋值，而这个标识符**全文件从未声明**。
//   本包是 ESM（package.json 里 "type": "module"）⇒ 严格模式下给未声明的
//   标识符赋值就是 ReferenceError ⇒ 宿主加载插件必然失败 ⇒
//   面板、MCP 端点、定时判定**全部**不存在。
//
// ⚠️ 这个缺陷从插件合入的第一次提交起就在（5664d58 / PR #47）——
//    也就是说这个插件从第一天起就没能启动过。
//    为什么没人发现？因为当时的测试只覆盖纯函数 `decide()`，
//    **从来没有真的调用过 `start()`** —— 数据层与生命周期层是零覆盖的。
//
// ⇒ 这条测试把「start() 能不能起来」变成一条可执行的断言：
//    声明漏了 ⇒ 立刻红，而不是等到宿主加载时才发现。
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// 插件包根目录：tests/ 的上一级；工作区源码则是 miniapp/node/ 的上两级。
const candidates = [join(here, '..'), join(here, '..', '..')];
const root = candidates.find((p) => existsSync(join(p, 'miniapp', 'node', 'server.mjs')));
if (!root) {
  console.error('  FAIL  找不到插件根目录（既不在 ../ 也不在 ../../）');
  process.exit(1);
}

let pass = 0;
let total = 0;
const check = (name, ok, extra = '') => {
  total += 1;
  if (ok) pass += 1;
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${name}${extra ? `  ${extra}` : ''}`);
};

/** 收集日志的假 logger：Host 的 logger 至少有 info/warn/error。 */
function makeLogger() {
  const lines = [];
  const push = (level) => (...args) => {
    lines.push({ level, args });
  };
  return {
    lines,
    info: push('info'),
    warn: push('warn'),
    error: push('error'),
  };
}

console.log('=== start(context) 不能抛异常（未声明标识符 ⇒ ReferenceError）===');
{
  const mod = await import(pathToFileURL(join(root, 'miniapp', 'node', 'server.mjs')).href);
  const logger = makeLogger();
  const controller = new AbortController();
  const context = {
    pluginRoot: root,
    logger,
    // 端口 0 ⇒ 让系统分配一个空闲端口，避免测试之间撞端口。
    listen: { host: '127.0.0.1', port: 0 },
    signal: controller.signal,
  };

  let lifecycle = null;
  let error = null;
  try {
    lifecycle = await mod.start(context);
  } catch (e) {
    error = e;
  }
  check('start() resolve 了（没有抛）', error === null, error ? `${error.name}: ${error.message}` : '');
  check('返回的 lifecycle 带 dispose', typeof lifecycle?.dispose === 'function');

  // 真的监听了端口：Host 的 logger 会收到这一条 ⇒ 说明不是「起个空架子」。
  const listening = logger.lines.some((l) => l.level === 'info' && l.args[0] === 'expiryGuardian.listening');
  check('服务器真的开始监听了', listening, logger.lines.map((l) => l.args[0]).join(','));

  // ⚠️ 必须关掉，否则测试进程会挂住。
  if (typeof lifecycle?.dispose === 'function') {
    let disposeError = null;
    try {
      await lifecycle.dispose();
    } catch (e) {
      disposeError = e;
    }
    check('dispose() 跑完了（服务已关闭）', disposeError === null, disposeError ? String(disposeError.message ?? disposeError) : '');
  }
}

console.log('\n=== 根因守卫：hostLogger 必须是模块级已声明的变量 ===');
{
  const src = readFileSync(join(root, 'miniapp', 'node', 'server.mjs'), 'utf8');
  // 模块级声明在本文件里都是顶格写的 ⇒ 只认顶格的声明。
  const declared = /^(?:let|const|var)\s+hostLogger\b/m.test(src);
  check('server.mjs 里声明了 hostLogger', declared);
  // start() 里那次注入必须留着：那是模块级重试辅助函数的 Host 日志出口。
  const injected = /hostLogger\s*=\s*context\.logger\s*\?\?\s*null/.test(src);
  check('start() 里仍然注入 Host logger', injected);
}

console.log(`\n${pass}/${total} passed`);
if (pass !== total) process.exitCode = 1;

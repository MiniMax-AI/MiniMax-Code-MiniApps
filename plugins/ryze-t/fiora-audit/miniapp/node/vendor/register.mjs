// 模块解析钩子：由 scanner.mjs 在加载 circle-ir 之前调用 setup()。
import { register } from 'node:module';
let done = false;
export function setup() {
  if (done) return;
  done = true;
  register('./loader-hooks.mjs', import.meta.url);
}

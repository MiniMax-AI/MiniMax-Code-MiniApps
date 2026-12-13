// 视图栈的身份与去重规则：同一个视图不会在栈里叠两层，点到已经在栈里的视图就回到那一层。
// 纯函数，不碰 DOM，Node 里可以直接测。

const IDENTITY = {
  home: () => 'home',
  needs: () => 'needs',
  tasks: (p) => `tasks:${p.state || 'active'}`,
  task: (p) => `task:${p.id || ''}`,
  steps: (p) => `steps:${p.task || ''}:${p.from || ''}:${p.to || ''}`,
  turn: (p) => `turn:${p.task || ''}:${p.turn || ''}`,
  message: (p) => `message:${p.task || ''}:${p.row || ''}`,
  spaces: () => 'spaces',
  space: (p) => `space:${p.id || ''}`,
  calendar: (p) => `calendar:${p.year || ''}-${p.month || ''}`,
  day: (p) => `day:${p.day || ''}`,
  search: () => 'search',
  onboard: () => 'onboard',
  settings: () => 'settings',
  file: (p) => `file:${p.scope || ''}:${p.id || ''}:${p.path || ''}`,
};

export function viewKey(type, params = {}) {
  const make = IDENTITY[type];
  return make ? make(params || {}) : String(type || '');
}

/**
 * 往栈里走一层时该怎么做：
 * - 已经在最上面：什么都不做（「设置」被连点叠层就是漏了这一条）
 * - 已经在下面某一层：回到那一层，不新开
 * - 不在栈里：正常压一层
 */
export function planPush(stack, type, params = {}) {
  const key = viewKey(type, params);
  const topIndex = stack.length - 1;
  const at = stack.findIndex((item) => viewKey(item.type, item.params) === key);
  if (at === -1) return { action: 'push', index: topIndex + 1, key };
  if (at === topIndex) return { action: 'noop', index: at, key };
  return { action: 'jump', index: at, key };
}

/** 点底部页签：已经站在这一页的根上就什么都不做，否则整栈换成那一页的根。 */
export function planTab(stack, tabId, tabOf) {
  const top = stack[stack.length - 1];
  if (stack.length === 1 && top && tabOf[top.type] === tabId) return { action: 'noop' };
  return { action: 'reset' };
}

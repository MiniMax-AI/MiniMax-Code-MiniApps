// 抖音中控台 DOM 能力：选择器常量、页面操作与保活/监听等底层实现。
// 仅保留抖音小店主链路；所有选择器与真实页面流程保持一致，不使用示例数据。
import { ok, fail, isOk, andThen, PlatformError, PageNotFound, ElementNotFound, ContentMismatch, ElementDisabled, MaxRetry, EmptyGoods, Abort, isAbort, EmptyComment, SendUnconfirmed } from './result.mjs';

// 双身份：达人（巨量百应独立域）/ 抖店商家（fxg 商家链）。
// 所有地址与选择器来自 ./identity.mjs（与线上页面一致），这里不写死单一入口。
import { IDENTITY, IDENTITY_DEFS, requireIdentityDef, isAuthorizeLandingFor, isControlUrlFor, RISK_OR_ERROR_PATH_PATTERN as RISK_RE } from './identity.mjs';
import { createMessageDeduper } from './dedupe.mjs';

export { IDENTITY, IDENTITY_DEFS, isAuthorizeLandingFor, isControlUrlFor };
export const RISK_OR_ERROR_PATH_PATTERN = RISK_RE;

// 电商罗盘大屏（主播版，两种身份共用同一罗盘域）
export const COMPASS_SCREEN_PREFIX = 'https://compass.jinritemai.com/screen/anchor/shop?live_room_id=';

// 兼容旧引用的默认值（商人身份）；新代码一律显式传 identity
export const DEFAULT_IDENTITY = IDENTITY.MERCHANT;
export const URLS = {
  get LIVE_CONTROL_PAGE() { return IDENTITY_DEFS[DEFAULT_IDENTITY].controlUrl; },
  get AUTHORIZE_PAGE() { return IDENTITY_DEFS[DEFAULT_IDENTITY].authorizeUrl; },
  COMPASS_SCREEN_PREFIX,
};
export const LOGIN_PAGE = IDENTITY_DEFS[DEFAULT_IDENTITY].authorizeUrl;
export const LOGIN_PAGE_RE = IDENTITY_DEFS[DEFAULT_IDENTITY].loginUrlRegex;
// 单入口断言已废弃：新回归按身份分别校验，不再要求所有入口都带 target_url
export const AUTHORIZE_REQUIRES_TARGET_URL = null;
export const SELECTORS = {
  LOGGED_IN: '[class^="index_userName"]',
  IN_LIVE_CONTROL: '[class^="goodsPanel"]',
  ACCOUNT_NAME: '[class^="index_userName"]',
  GOODS_ITEM: ['div[class^="goodsItem"]', '[class*="goods-item"]'],
  GOODS_ACTION: 'div[class^="goodsAction"]',
  POPUP_BUTTON: 'button',
  GOODS_ID_INPUT: 'div[class^="indexWrapper"] input',
  COMMENT_TEXTAREA: ['#input-comment-block-id textarea', 'div.comment-block textarea'],
  COMMENT_SUBMIT: ['#input-comment-block-id div[class^="inputSuffix"]', 'div[class*="commentSubmit"]'],
  // 只认「带置顶文案」或明确置顶样式的 label：容器内任意 label 可能属于别的设置项，
  // 读到它的状态再点击，等于替用户改了别的开关。
  PIN_TOP_LABEL: ['#input-comment-block-id label:has-text("置顶")', 'label.pin-top-label'],
  NEW_COMMENT_LABEL: '[class^="newCommentLabel"]',
  LIVE_TAG: 'span[class^="liveTag"]',
  COMPASS_LOGGED_IN: 'div[class^="userName"]',
  OVERLAYS: [
    'div.auxo-modal-content > div > div > div.auxo-modal-confirm-btns > button.auxo-btn.auxo-btn-primary',
    'div.auxo-modal-content svg[class^="liveOverCloseIcon"]',
  ],
};
export const TEXTS = { POPUP: '讲解', POPUP_CANCEL: '取消讲解' };
export const GOODS_LIST_CONTAINER = '#live-control-goods-list-container';
export const COMMENT_INFO_API = 'comment/info?';
export const COMPASS_MESSAGE_API = 'message?';
export const COMPASS_ROOM_API = 'promotions_v2?';

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(Abort());
  const timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(timer); reject(Abort()); };
  signal?.addEventListener?.('abort', onAbort, { once: true });
});
// 让不接受 signal 的 Playwright 操作也能被中断
const sleepOk = async (ms, signal) => { try { await sleep(ms, signal); return ok(true); } catch (e) { return isAbort(e) ? fail(Abort()) : fail(e); } };
const abortable = (promise, signal) => {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(Abort());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(Abort());
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(v => { signal.removeEventListener('abort', onAbort); resolve(v); }, e => { signal.removeEventListener('abort', onAbort); reject(e); });
  });
};
const guard = async (fn, what) => { try { return ok(await fn()); } catch (e) { return fail(new PlatformError('UnexpectedError', `${what}失败：${e?.message || String(e)}`)); } };
const ensurePage = (page) => page && !page.isClosed() ? ok(page) : fail(PageNotFound());

// 兼容包装：默认按商家身份判定（保持旧调用可用）；
// 新的双身份代码必须显式传 identity，避免“一个入口的判定替代另一个”。
export function isLiveControlUrl(url, { identity = DEFAULT_IDENTITY } = {}) {
  return isControlUrlFor(identity, url);
}
export function isAuthorizeLandingUrl(url, { identity = DEFAULT_IDENTITY } = {}) {
  return isAuthorizeLandingFor(identity, url);
}

// 连接中控台：打开地址 + 双向确认（登录页 / 中控台元素）
export const CONNECT_TIMEOUT_MS = 60000;
export const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

// 单趟「打开中控台 + 双向确认」。
// 判据不变：URL 必须是「本身份」的中控台域 + 路径、不在风控/错误路径上、
// 不能是登录页；跨身份地址一律判否。
// 多候选选择器：任一出现即就绪；全部失败/超时才算未就绪。
// 比「只等一个选择器再吞掉错误」严格：没有任何候选出现时如实返回 false。
function waitAnySelector(page, selectors, timeoutMs) {
  return new Promise((resolve) => {
    const list = (selectors || []).filter(Boolean);
    if (!list.length) return resolve(false);
    let remaining = list.length;
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    for (const sel of list) {
      page.waitForSelector(sel, { timeout: timeoutMs, state: 'attached' })
        .then(() => finish(true), () => { remaining -= 1; if (remaining === 0) finish(false); });
    }
  });
}

async function connectOnce(page, signal, { timeoutMs, identity, def, selectors }) {
  try {
    // 按身份打开各自中控台：达人 buyin 独立域，商家 fxg 商家链
    await page.goto(def.controlUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  } catch (e) {
    if (signal?.aborted || isAbort(e)) return fail(Abort());
    return fail(new PlatformError('ConnectTimeout', `打开中控台页面失败：${e?.message || String(e)}`));
  }
  let hit = null;
  try {
    // 有界等待：既可能是登录页（未授权），也可能已进入中控台（已授权）。
    // 竞速里落败的分支仍会跑满自己的超时后才 reject —— 必须各自 catch 掉，
    // 否则那些 rejection 没有监听者（未捕获拒绝），也不会被这里的 catch 接住。
    const controlWait = Promise.race(selectors.map(s =>
      page.waitForSelector(s, { timeout: timeoutMs, state: 'visible' }).then(() => 'control').catch(() => null)));
    hit = await Promise.race([
      page.waitForURL(def.loginUrlRegex, { timeout: timeoutMs, waitUntil: 'domcontentloaded' }).then(() => 'login').catch(() => null),
      controlWait,
    ]);
    if (hit === null) {
      return fail(new PlatformError('ConnectTimeout',
        `连接超时：${Math.round(timeoutMs / 1000)} 秒内页面既不在登录页也未进入中控台，平台可能已改版`));
    }
  } catch (e) {
    if (signal?.aborted || isAbort(e)) return fail(Abort());
    return fail(new PlatformError('ConnectTimeout', `连接超时：${Math.round(timeoutMs / 1000)} 秒内页面既不在登录页也未进入中控台，平台可能已改版`));
  }
  const url = page.url();
  if (!isControlUrlFor(identity, url) || hit === 'login') {
    return fail(new PlatformError('NotConnected',
      `当前页面不是${def.fullLabel}的直播中控台（实际：${url}），请先完成${def.label}`));
  }
  return ok(true);
}

export async function connectPage(page, signal, { timeoutMs = CONNECT_TIMEOUT_MS, identity = DEFAULT_IDENTITY } = {}) {
  const r = ensurePage(page); if (!isOk(r)) return r;
  const def = requireIdentityDef(identity);
  const controlSelector = def.selectors.IN_LIVE_CONTROL;
  const selectors = Array.isArray(controlSelector) ? controlSelector : [controlSelector];
  const args = { timeoutMs, identity, def, selectors };
  const before = await connectOnce(page, signal, args);
  if (!isOk(before)) return before;
  // 抖店「直接登录进入中控台」时会出现两份完全相同的
  // DOM，导致定位到错误的商品/按钮；手动刷新即恢复正常，因此这里模拟刷新。
  try {
    await abortable(page.reload({ waitUntil: 'load', timeout: timeoutMs }), signal);
  } catch (e) {
    if (signal?.aborted || isAbort(e)) return fail(Abort());
    return fail(new PlatformError('ConnectTimeout', `刷新中控台页面失败：${e?.message || String(e)}`));
  }
  // 刷新后必须重新判定：刷新期间可能掉登录、被重定向到风控页或跨源页。
  // 直接沿用刷新前的结论，会把「刷新后其实已经掉登录」报成已连接——
  // 用户面对的是一个假连接，弹窗/发言/商品列表全部会打空。
  const after = await connectOnce(page, signal, args);
  if (!isOk(after)) return after;
  // 最终 DOM 就绪校验：不能再把失败吞掉只看 URL——URL 对但 DOM 不是中控台时
  // 用户会拿到一个「已连接」却什么都点不到的页面。
  // 身份各自有登录态元素与中控台容器，任一出现即视为 DOM 就绪（多候选回退）。
  const domSelectors = [...new Set([def.selectors.LOGGED_IN, def.selectors.IN_LIVE_CONTROL].filter(Boolean))];
  const domReady = await waitAnySelector(page, domSelectors, 15000);
  // 等待元素期间页面仍可能再次跳走（SPA 导航）：落定后再判一次 URL
  if (!isControlUrlFor(identity, page.url())) {
    return fail(new PlatformError('NotConnected',
      `当前页面不是${def.fullLabel}的直播中控台（实际：${page.url()}），请先完成${def.label}`));
  }
  if (!domReady) {
    return fail(new PlatformError('NotConnected',
      `页面地址已是${def.fullLabel}中控台，但关键元素 15 秒内没有出现：页面可能未加载完或被弹窗遮挡，请稍后重试`));
  }
  return ok(true);
}

/**
 * 扫码授权：打开登录页，等待登录态出现。
 * 必须有界：timeout:0 会永久挂起且无法取消（验收缺陷 1）。超时与取消都要返回明确原因。
 *
 * 打开方式：抖店有一个小反爬，直接在「当前中控台页」里 goto 登录地址会打乱登录页样式，
 * 因此改为
 * 由账号作用域主动新开一个标签打开登录页，并把旧页关掉、会话主页面换成新页。
 * 这里用 opts.openTab（生产注入 runtime.newTab）复刻同一语义；
 * 未注入时退回当前页 goto（保留给单元替身与无新页能力的调用方）。
 */
export async function login(page, signal, { timeoutMs = LOGIN_TIMEOUT_MS, identity = DEFAULT_IDENTITY, openTab } = {}) {
  const r = ensurePage(page); if (!isOk(r)) return r;
  const def = requireIdentityDef(identity);
  let target = page;
  let openedTab = false;
  if (typeof openTab === 'function') {
    let tab;
    try {
      tab = await abortable(Promise.resolve().then(() => openTab(def.authorizeUrl)), signal);
    } catch (e) {
      if (signal?.aborted || isAbort(e)) return fail(Abort());
      return fail(new PlatformError('LoginFailed', `打开${def.label}页失败：${e?.message || String(e)}`));
    }
    if (!isOk(tab)) {
      return fail(new PlatformError('LoginFailed',
        `打开${def.label}页失败：${tab.error?.message || '新标签不可用'}`));
    }
    if (!tab.value || typeof tab.value.url !== 'function') {
      return fail(new PlatformError('LoginFailed', `打开${def.label}页失败：新标签不可用`));
    }
    target = tab.value;
    openedTab = true;
    // 先开新页再关旧页：任何一个时刻都至少留一个页面，避免整个上下文被回收
    try { await page.close?.(); } catch { /* 旧页关闭失败不影响新页 */ }
  } else {
    try {
      // 按身份打开各自授权页：达人 buyin 独立域 / 商家 fxg from=buyin
      await page.goto(def.authorizeUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    } catch (e) {
      if (signal?.aborted || isAbort(e)) return fail(Abort());
      return fail(new PlatformError('LoginFailed', `打开${def.label}页失败：${e?.message || String(e)}`));
    }
  }
  // 落地页身份校验：不得落到另一身份的域，也不得落在验证码/风控拦截页；
  // 同域的正常重定向予以容忍（判定细节见 identity.isAuthorizeLandingFor）
  let landed = '';
  try { landed = typeof target.url === 'function' ? target.url() : ''; } catch { landed = ''; }
  if (!isAuthorizeLandingFor(identity, landed)) {
    return fail(new PlatformError('WrongAuthorizeEntry',
      `授权入口不正确：期望${def.fullLabel}（${def.authorizeUrl}），实际落地 ${landed}`));
  }
  try {
    // 各自身份的登录态元素（达人 [class^="header"]，商家 [class^="index_userName"]）
    // 纵深防御：signal 继续透传（新版 Playwright v1.62+ 原生支持），
    // 同时用 abortable 包裹兜底——旧版 vendor 忽略该选项时，取消授权仍可立即中断，不必挂到 5 分钟超时。
    await abortable(target.waitForSelector(def.selectors.LOGGED_IN, { timeout: timeoutMs, signal }), signal);
  } catch (e) {
    if (signal?.aborted || isAbort(e)) return fail(Abort());
    if (e?.name === 'TimeoutError') {
      return fail(new PlatformError('LoginTimeout', `${def.fullLabel}扫码授权超时（${Math.round(timeoutMs / 1000)} 秒内未检测到登录态）。请重新点击「${def.label}」`));
    }
    return fail(new PlatformError('LoginFailed', `等待${def.label}失败：${e?.message || String(e)}`));
  }
  // 返回实际承载登录态的页面：新页打开时调用方必须把会话主页面换过去，
  // 否则后续连接/弹窗/发言仍然操作那个已经被关闭的旧页。
  return ok({ page: target, openedTab });
}

export async function getAccountName(page, { identity = DEFAULT_IDENTITY } = {}) {
  const def = requireIdentityDef(identity);
  const r = await guard(async () => { const el = await page.waitForSelector(def.selectors.ACCOUNT_NAME, { timeout: 8000 }); return (await el?.textContent())?.trim() || ''; }, '读取账号名');
  return isOk(r) ? ok(r.value) : ok('');
}

export async function isLive(page) {
  if (!page || page.isClosed()) return ok(false);
  const badge = await page.$(SELECTORS.LIVE_TAG).catch(() => null);
  return ok(Boolean(badge));
}

// 虚拟滚动定位商品：逐屏滚动并按卡片内的序号比对
export async function findGoodsItem(page, finder, targetId, signal) {
  const SCROLL_TOLERANCE = 10, LOAD_WAIT_MS = 1000, MAX = 10;
  // 候选选择器按顺序尝试：找不到元素时 page.$$ 返回空数组而不是抛错，
  // 旧实现只在「抛错」时才回退第二个选择器，页面一改版就永远不会命中。
  const current = async () => {
    for (const sel of SELECTORS.GOODS_ITEM) {
      const items = await page.$$(sel).catch(() => []);
      if (items && items.length) return items;
    }
    return [];
  };
  const idOf = async (item) => {
    const input = await item.$(SELECTORS.GOODS_ID_INPUT);
    const v = input ? await input.inputValue().catch(() => '') : '';
    const m = String(v).match(/\d+/);
    return m ? Number(m[0]) : null;
  };
  let lastTop = NaN, retries = 0;
  while (retries < MAX) {
    if (signal?.aborted) return fail(Abort());
    let items = await current();
    if (items.length === 0) {
      // 虚拟列表首屏可能尚未渲染：短轮询 3×500ms 再判，而不是立刻说「找不到」
      for (let i = 0; i < 3 && items.length === 0; i++) {
        const sl = await sleepOk(500, signal); if (!isOk(sl)) return sl;
        items = await current();
      }
      if (items.length === 0) return fail(ElementNotFound(`id=${targetId} 的商品`));
    }
    const hits = await Promise.all(items.map(async item => ({ item, id: await idOf(item) })));
    const found = hits.find(h => h.id === targetId);
    if (found) return ok(found.item);
    const first = hits[0], last = hits[hits.length - 1];
    if (first.id == null || last.id == null) return fail(ElementNotFound('商品序号'));
    const reversed = first.id > last.id;
    const anchor = (!reversed && targetId < first.id) || (reversed && targetId > first.id) ? items[0] : items[items.length - 1];
    const scrolled = await guard(() => abortable(anchor.scrollIntoViewIfNeeded({ timeout: 5000 }), signal), '滚动商品列表');
    if (!isOk(scrolled)) return scrolled;
    const sl = await sleepOk(LOAD_WAIT_MS, signal); if (!isOk(sl)) return sl;
    const container = await page.$(GOODS_LIST_CONTAINER);
    const top = container ? await container.evaluate(el => el.scrollTop).catch(() => NaN) : NaN;
    if (!Number.isNaN(lastTop) && Math.abs(lastTop - top) <= SCROLL_TOLERANCE) return fail(ElementNotFound(`id=${targetId} 的商品`));
    lastTop = top; retries++;
  }
  return fail(MaxRetry('查找商品', MAX));
}

// 在商品卡片内按文案找操作按钮：
// 2025.11 起操作区第一个 button 变成了「更多」，绝不能假定第一个就是「讲解」。
// 先看操作区（div[class^="goodsAction"]）里的全部 button，再退回卡片全部 button。
async function findActionButton(item, texts) {
  const containers = [];
  const action = await item.$(SELECTORS.GOODS_ACTION).catch(() => null);
  if (action) containers.push(action);
  containers.push(item);
  for (const container of containers) {
    let buttons = [];
    try { buttons = await container.$$('button'); } catch { buttons = []; }
    for (const b of buttons) {
      const t = ((await b.textContent().catch(() => '')) || '').trim();
      if (!t) continue;
      if (texts.some(x => t === x || t.includes(x))) return b;
    }
  }
  return null;
}

// 讲解按钮：按文案找按钮，已处于目标态绝不反点
export async function togglePopup(page, item, signal) {
  const btn = await findActionButton(item, [TEXTS.POPUP, TEXTS.POPUP_CANCEL]);
  if (!btn) return fail(ElementNotFound('讲解按钮'));
  for (let i = 0; i <= 5; i++) {
    if (signal?.aborted) return fail(Abort());
    const text = ((await btn.textContent().catch(() => '')) || '').trim();
    const isCancel = text.includes(TEXTS.POPUP_CANCEL);
    const isPopup = !isCancel && text.includes(TEXTS.POPUP);
    if (!isCancel && !isPopup) return fail(ContentMismatch(text, `${TEXTS.POPUP} 或 ${TEXTS.POPUP_CANCEL}`));
    if (isCancel) return ok(true); // 已在讲解，绝不反点
    const disabled = await btn.isDisabled().catch(() => true);
    if (disabled) return fail(ElementDisabled('讲解按钮'));
    const clicked = await guard(() => abortable(btn.dispatchEvent('click'), signal), '点击讲解按钮');
    if (!isOk(clicked)) return clicked;
    const sl = await sleepOk(1000, signal); if (!isOk(sl)) return sl;
  }
  return fail(MaxRetry('toggleButton', 5));
}

// 取消讲解：先读文案，只有「讲解中」才点
export async function closePopup(page, item, signal) {
  // 同时搜「取消讲解」与「讲解」：讲解中按钮文案可能是任一形态，
  // 只搜取消会在文案是「讲解」时误报 ElementNotFound 阻断点名切换。
  const btn = await findActionButton(item, [TEXTS.POPUP_CANCEL, TEXTS.POPUP]);
  if (!btn) return fail(ElementNotFound('取消讲解按钮'));
  const text = ((await btn.textContent().catch(() => '')) || '').trim();
  if (text.includes(TEXTS.POPUP_CANCEL)) { /* 正在讲解：可以取消 */ }
  else if (text.includes(TEXTS.POPUP)) return ok(false); // 未讲解，不点
  else return fail(ContentMismatch(text, TEXTS.POPUP_CANCEL));
  const disabled = await btn.isDisabled().catch(() => true);
  if (disabled) return fail(ElementDisabled('取消讲解按钮'));
  const clicked = await guard(() => abortable(btn.dispatchEvent('click'), signal), '点击取消讲解');
  if (!isOk(clicked)) return clicked;
  const sl = await sleepOk(1000, signal); if (!isOk(sl)) return sl;
  return ok(true);
}

export async function performPopup(page, sequence, signal) {
  const r = ensurePage(page); if (!isOk(r)) return r;
  const item = await findGoodsItem(page, null, sequence, signal); if (!isOk(item)) return item;
  return togglePopup(page, item.value, signal);
}
export async function cancelPopup(page, sequence, signal) {
  const r = ensurePage(page); if (!isOk(r)) return r;
  const item = await findGoodsItem(page, null, sequence, signal); if (!isOk(item)) return item;
  return closePopup(page, item.value, signal);
}

// 读取商品列表：只把安全整数范围内的编号当序号
export async function fetchGoodsList(page) {
  const r = ensurePage(page); if (!isOk(r)) return r;
  const container = await guard(() => page.$(GOODS_LIST_CONTAINER), '查找商品列表容器'); if (!isOk(container)) return container;
  let items = [];
  for (const sel of SELECTORS.GOODS_ITEM) {
    const read = await guard(() => container.value ? container.value.$$(sel) : page.$$(sel), '读取商品列表');
    if (!isOk(read)) return read;
    items = read.value; if (items.length > 0) break;
  }
  if (items.length === 0) return fail(!container.value ? ElementNotFound('直播商品列表容器') : EmptyGoods());
  // 只把「卡片里的序号」当 DOM 序号：正则取数字串，且必须落在安全整数范围内。
  // 超长数字（19 位商品 ID 误填进序号位）绝不 Number() 后静默丢弃——
  // 那会把「有商品但编号不是序号」说成「购物车为空」，用户完全看不出原因。
  const out = [], seen = new Set(); let skipped = 0; const warnings = [];
  for (const item of items) {
    const input = await item.$(SELECTORS.GOODS_ID_INPUT);
    const v = input ? await input.inputValue().catch(() => '') : '';
    const digits = (String(v).match(/\d+/) || [])[0];
    if (!digits) { skipped++; continue; }
    const seq = Number(digits);
    if (!Number.isSafeInteger(seq) || seq <= 0) {
      skipped++;
      warnings.push('商品编号 ' + digits + ' 超出序号范围（疑似商品 ID），已跳过该卡片');
      continue;
    }
    if (seen.has(digits)) continue;
    seen.add(digits);
    const nameEl = await item.$('[class*="title"], [class*="name"]').catch(() => null);
    const name = nameEl ? ((await nameEl.textContent().catch(() => '')) || '').trim() : '';
    // id 保留为序号（兼容既有调用方），seq 明确语义
    out.push(name ? { id: seq, seq, name } : { id: seq, seq });
  }
  if (out.length === 0) {
    if (skipped > 0) {
      return fail(new PlatformError('GoodsListUnreadableError',
        `直播商品列表里 ${skipped} 个卡片编号都不是可识别的序号：${warnings[0] || '编号不可读'}`));
    }
    return fail(EmptyGoods());
  }
  return ok({ items: out, skipped, warnings });
}

// 发送评论：填写 → 读回校验 → 点击 → 回读输入框
//
// 比「填完就点、点完就当成功」多两层可验证：
// 发送按钮不可用时直接失败（点了只会静默失败）。
// 这里补两层可验证，且不猜选择器：
//   1) 发送前：填完读回输入框，内容必须与要发的一致；发送按钮不可用直接失败。
//   2) 发送后：只认「输入框被清空」这一个可验证信号。抖音没有可证实的「发送成功」提示选择器，
//      所以不做猜测式断言；清空以外的结果一律 SendUnconfirmed ——
//      既不算已发送，也不重试（重试可能把已经发出去的那条再发一遍）。
const SEND_VERIFY_TIMEOUT_MS = 2500;
const SEND_VERIFY_POLL_MS = 200;

async function readTextareaValue(ta) {
  if (!ta || typeof ta.inputValue !== 'function') return null;
  try { return await ta.inputValue(); } catch { return null; }
}

// 置顶状态指纹：复选框态 + class + aria 状态。
// 只读当前态，不点任何东西；读不到返回 null（调用方据此不点，宁可漏置顶也不反点）。
async function readPinState(label) {
  if (!label || typeof label.evaluate !== 'function') return null;
  try {
    const state = await label.evaluate((el) => {
      const input = (el.type === 'checkbox' || el.type === 'radio')
        ? el
        : (el.querySelector?.('input[type="checkbox"], input[type="radio"]') || null);
      const checked = input ? Boolean(input.checked) : null;
      const className = typeof el.className === 'string' ? el.className : '';
      const ariaChecked = el.getAttribute?.('aria-checked') ?? '';
      const ariaPressed = el.getAttribute?.('aria-pressed') ?? '';
      return { checked, signature: [checked ?? '', className, ariaChecked, ariaPressed].join('|') };
    });
    if (!state || typeof state !== 'object') return null;
    return { checked: state.checked === null || state.checked === undefined ? null : Boolean(state.checked),
      signature: String(state.signature ?? '') };
  } catch { return null; }
}

// 等置顶状态真的变化（带超时与轮询间隔）：
// 有复选框态就认「变勾选」，只有指纹就认「指纹变了」；超时返回 false，不声称成功。
async function waitPinStateChanged(label, before, signal, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (signal?.aborted) return false;
    const after = await readPinState(label);
    if (after) {
      if (after.checked !== null) { if (after.checked === true) return true; }
      else if (after.signature !== before.signature) return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise(r => setTimeout(r, SEND_VERIFY_POLL_MS));
  }
}

// 回读输入框的三种结局必须分开：取消、页面关闭、真的等到超时。
// 旧实现把它们都返回 false，最终一律说「发送结果未确认」——
// 用户点了停止却被告知「可能已发出」，页面关掉也说不清到底发没发。
async function waitTextareaCleared(ta, signal, timeoutMs, page) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (signal?.aborted) return 'aborted';
    if (page && typeof page.isClosed === 'function' && page.isClosed()) return 'closed';
    const v = await readTextareaValue(ta);
    if (v !== null && String(v).trim() === '') return 'cleared';
    if (v === null && page && typeof page.isClosed === 'function' && page.isClosed()) return 'closed';
    if (Date.now() >= deadline) return 'timeout';
    await new Promise(r => setTimeout(r, SEND_VERIFY_POLL_MS));
  }
}

export async function postComment(page, message, opts = {}) {
  const r = ensurePage(page); if (!isOk(r)) return r;
  const signal = opts.signal;
  const aborted = () => signal?.aborted;
  const text = String(message ?? '').trim();
  // 空内容绝不能当成一条真实评论发出去（空话术/单独「置顶」都会走到这里）
  if (!text) return fail(EmptyComment());
  let ta = null;
  for (const s of SELECTORS.COMMENT_TEXTAREA) { ta = await page.$(s).catch(() => null); if (ta) break; }
  if (!ta) return fail(ElementNotFound('评论输入框'));
  if (aborted()) return fail(Abort());
  if (typeof ta.isVisible === 'function' && !(await ta.isVisible().catch(() => true))) {
    return fail(ElementNotFound('评论输入框（当前不可见）'));
  }
  const filled = await guard(() => abortable(ta.fill(text, { timeout: 5000 }), signal), '填写评论'); if (!isOk(filled)) return filled;
  if (aborted()) return fail(Abort());
  // 填写回查：读回值必须与要发内容一致；不一致说明根本没填进去，绝不能点发送
  const written = await readTextareaValue(ta);
  if (written === null) {
    // 读不到不等于读到一致。句柄失效、iframe 重载、输入框被替换都会让 inputValue 抛错；
    // 若在 written === null 时放行继续点发送，等于在完全无法确认内容的情况下发出去
    // （可能发出空内容或被截断内容）。判据：读不到就直接失败。
    return fail(new PlatformError('CommentInputUnreadable',
      '无法读取评论输入框内容，不能确认发送结果（本次未发送）：输入框可能已失效或被替换'));
  }
  if (String(written).trim() !== text) {
    return fail(ContentMismatch(String(written).trim(), text));
  }
  // 置顶必须三步——读当前态 → 已勾选直接算成功（重试不反点）→ 点后等状态真变化。
  // 旧实现「找到 label 就点、点到了就报 pinned=true」有两个真实后果：
  //   ① 带置顶的发言首次失败重试时，第二次点击把已勾选置顶取消，日志仍报成功；
  //   ② 控件改版/不可见也报成功，界面显示「已置顶」而实际没有。
  // 置顶只是附加动作，无法确认时不阻断发言，只返回 pinned=false（绝不声称置顶成功）。
  let pinned = false;
  if (opts.pinTop) {
    const pinTimeoutMs = Number.isFinite(opts.pinTimeoutMs) ? opts.pinTimeoutMs : SEND_VERIFY_TIMEOUT_MS;
    for (const s of SELECTORS.PIN_TOP_LABEL) {
      const label = await page.$(s).catch(() => null);
      if (!label) continue;
      const before = await readPinState(label);
      if (!before) break; // 读不到当前态：不点，也不声称已置顶
      if (before.checked === true) { pinned = true; break; } // 已勾选：重试不再点，避免取消置顶
      const c = await guard(() => abortable(label.dispatchEvent('click'), signal), '点击置顶');
      if (!isOk(c)) break;
      pinned = await waitPinStateChanged(label, before, signal, pinTimeoutMs);
      break;
    }
  }
  if (aborted()) return fail(Abort());
  let btn = null;
  for (const s of SELECTORS.COMMENT_SUBMIT) { btn = await page.$(s).catch(() => null); if (btn) break; }
  if (btn) {
    // 按钮可用性：不可用时点它只会静默失败，必须当场报出来
    if (typeof btn.isDisabled === 'function' && await btn.isDisabled().catch(() => false)) {
      return fail(ElementDisabled('发送按钮'));
    }
    const c = await guard(() => abortable(btn.dispatchEvent('click'), signal), '发送评论');
    if (!isOk(c)) return c;
  } else {
    const pressed = await guard(() => abortable(ta.press('Enter'), signal), '回车发送评论');
    if (!isOk(pressed)) return pressed;
  }
  const timeoutMs = Number.isFinite(opts.verifyTimeoutMs) ? opts.verifyTimeoutMs : SEND_VERIFY_TIMEOUT_MS;
  const outcome = await waitTextareaCleared(ta, signal, timeoutMs, page);
  if (outcome === 'cleared') return ok(pinned);
  if (outcome === 'aborted') return fail(Abort());
  if (outcome === 'closed') return fail(PageNotFound());
  // 只有「页面还在、输入框一直没清空」才是真正的未确认（可能已发出也可能没发）
  return fail(SendUnconfirmed());
}

// ===== 保活点击的安全边界 =====
//
// OVERLAYS 两个选择器的性质完全不同，必须分开处置：
//   - OVERLAYS[0]（AFK_CLOSE_BUTTON）是「任意 auxo 弹窗的主按钮」——下播确认、作废确认、
//     删除商品确认、红包投放确认都会命中它。无条件点击等于 3 秒内替用户点确认，
//     这些多为不可逆动作，用户没有取消机会。
//   - OVERLAYS[1]（直播总结 svg 关闭图标）是非确认框，保留既有行为。
//
// 因此保活只在「双重识别」同时成立时才点 OVERLAYS[0]：
//   ① 所在 .auxo-modal-content 的标题命中挂机提示（挂机 / 长时间）；
//   ② 该按钮文案整串属于安全集合（我知道了 / 继续观看 / 继续直播）。
// 任一不满足即零点击，只记 warn。读不到标题或按钮文案同样不点——
// 点不下去比误点安全。安全集合里的文案取自抖店（fxg）中控台的实测页面，
// 达人（buyin）入口的同等弹窗文案**未真机核对**。
export const KEEP_ALIVE_AFK_TITLE_PATTERN = '挂机|长时间';
export const KEEP_ALIVE_SAFE_BUTTON_TEXTS = Object.freeze(['我知道了', '继续观看', '继续直播']);
/**
 * 非确认框的识别：直播总结的 svg 关闭图标（不是确认框，保持既有直接点击）。
 * 用选择器内容判定而不用数组下标——下标一旦随选择器增删移动，第 1 个就可能变成确认按钮。
 */
export const KEEP_ALIVE_PASSIVE_SELECTOR_MARK = 'liveOverCloseIcon';
export const isPassiveOverlaySelector = (selector) => String(selector ?? '').includes(KEEP_ALIVE_PASSIVE_SELECTOR_MARK);

const normalizeText = (s) => String(s ?? '').trim().toLocaleLowerCase();

/**
 * 判定某个 overlay 元素是否可以点。纯函数，供单测直接调用。
 * @param {{index:number, title:string|null, buttonText:string|null}} args
 * @returns {{click:boolean, reason:string}}
 */
export function classifyKeepAliveOverlay({ selector, index, title, buttonText } = {}) {
  // 被动（非确认框）选择器：直接放行；其余一律走双重识别
  if (isPassiveOverlaySelector(selector)) return { click: true, reason: 'passive' };
  // 读不到标题或文案：无法确认身份，绝不点击
  if (title === null || title === undefined || buttonText === null || buttonText === undefined) {
    return { click: false, reason: 'unreadable' };
  }
  const titleHit = new RegExp(KEEP_ALIVE_AFK_TITLE_PATTERN).test(String(title));
  if (!titleHit) return { click: false, reason: 'title-mismatch' };
  const text = normalizeText(buttonText);
  if (!text) return { click: false, reason: 'unreadable' };
  const safe = KEEP_ALIVE_SAFE_BUTTON_TEXTS.some(t => normalizeText(t) === text);
  if (!safe) return { click: false, reason: 'button-mismatch' };
  return { click: true, reason: 'afk' };
}

/** 读 overlay 的弹窗标题与按钮文案；读不到返回 null（调用方据此不点） */
async function readOverlayIdentity(el) {
  if (!el || typeof el.evaluate !== 'function') return { title: null, buttonText: null };
  try {
    const info = await el.evaluate((btn) => {
      const modal = btn.closest?.('.auxo-modal-content') || null;
      const titleNode = modal?.querySelector?.('[class*="title"], h2, h3') || null;
      const title = (titleNode?.textContent || modal?.textContent || '').slice(0, 120) || null;
      const buttonText = ((btn.textContent || '') + '').trim() || null;
      return { title, buttonText };
    });
    if (!info || typeof info !== 'object') return { title: null, buttonText: null };
    return { title: info.title ?? null, buttonText: info.buttonText ?? null };
  } catch { return { title: null, buttonText: null }; }
}

/**
 * 跑一轮保活点击（可 await，供单测直接驱动；keep 循环复用它）。
 * @param page Playwright page
 * @param emit 日志回调 (level, message) => void
 * @param onSkip 跳过时的结构化回调 (info) => void，供调用方做节流
 * @returns {{clicked:number, skipped:Array<{index:number,reason:string,title:string|null}>}}
 */
export async function runKeepAliveRound(page, emit, onSkip) {
  let clicked = 0;
  const skipped = [];
  for (let index = 0; index < SELECTORS.OVERLAYS.length; index++) {
    const sel = SELECTORS.OVERLAYS[index];
    const el = await page.$(sel).catch(() => null);
    if (!el) continue;
    if (isPassiveOverlaySelector(sel)) {
      await el.dispatchEvent('click').catch(() => {});
      clicked += 1;
      continue;
    }
    const { title, buttonText } = await readOverlayIdentity(el);
    const verdict = classifyKeepAliveOverlay({ selector: sel, index, title, buttonText });
    if (!verdict.click) {
      const info = { index, reason: verdict.reason, title };
      skipped.push(info);
      // 结构化交给调用方节流；未注入时直接 warn（单测与一次性调用走这条）
      if (typeof onSkip === 'function') onSkip(info);
      else emit?.('warn', '[保活] 未识别为挂机提示弹窗，不点击（' + verdict.reason + '）：' + String(title ?? '').slice(0, 30));
      continue;
    }
    await el.dispatchEvent('click').catch(() => {});
    clicked += 1;
  }
  return { clicked, skipped };
}
// 评论监听（中控台源）：page.on('response') 过滤 comment/info?
// 两层防护：
//   1) msg_id 去重：同一批评论被刷新/重放/多响应携带时只处理一次（无 id 时退回昵称+内容）；
//   2) keep 循环可等待：返回的停止函数在循环真正退出后 resolve，
//      调用方 await 它就能确认「监听确实停了」，而不是 fire-and-forget。
export function startControlListener(page, onComment, emit) {
  const deduper = createMessageDeduper();
  const handler = async (response) => {
    try {
      if (!response.url().includes(COMMENT_INFO_API)) return;
      const body = await response.json();
      for (const c of (body?.data?.comment_infos || [])) {
        const comment = { msg_id: c.comment_id, nick_name: c.nick_name, content: c.content, msg_type: 'comment', time: Date.now() };
        if (!deduper.accept(comment)) continue;
        onComment(comment);
      }
    } catch (e) { emit?.('warn', `评论响应解析失败：${e.message}`); }
  };
  page.on('response', handler);
  // 保活：清理遮挡弹窗 + 点开新评论
  let running = true;
  // 未识别模态常驻时每 3 秒都会命中：同文本 5 分钟内只 warn 一次，其余降为 debug，
  // 否则日志会被同一条 warn 刷满（与 obstacle.mjs 的降噪口径一致）。
  let lastSkipText = '';
  let lastSkipAt = 0;
  const emitSkip = ({ reason, title } = {}) => {
    const text = String(title ?? '');
    const now = Date.now();
    if (text === lastSkipText && now - lastSkipAt < 5 * 60 * 1000) {
      // 不重置 lastSkipAt：否则常驻弹窗每 3 秒命中都会续期抑制窗口，永久静音。
      return;
    }
    lastSkipText = text; lastSkipAt = now;
    emit?.('warn', '[保活] 未识别为挂机提示弹窗，不点击（' + reason + '）：' + text.slice(0, 30));
  };
  const loop = (async () => {
    while (running && !page.isClosed()) {
      try {
        // 不再无条件点击任意 auxo 主按钮——只点双重识别通过的挂机提示弹窗，
        // 以及本就非确认框的直播总结关闭图标；其余（下播/作废/删除/投放确认）零点击。
        await runKeepAliveRound(page, emit, emitSkip);
        const nb = await page.$(SELECTORS.NEW_COMMENT_LABEL).catch(() => null);
        if (nb) await nb.dispatchEvent('click').catch(() => {});
      } catch (e) { emit?.('warn', `保活轮次失败：${e.message}`); }
      await new Promise(r => setTimeout(r, 3000));
    }
  })().catch((e) => { emit?.('warn', `保活循环异常退出：${e?.message || String(e)}`); });
  // 停止函数：同步摘掉监听（立刻生效），返回的 Promise 在循环退出后 resolve
  return () => {
    running = false;
    try { page.off('response', handler); } catch {}
    return loop;
  };
}

// 评论监听（电商罗盘源）：复用抖音 ControlListener/CompassListener 中的罗盘响应解析口径
export async function startCompassListener(page, context, onComment, emit) {
  const deduper = createMessageDeduper();
  const findRoom = () => new Promise((resolve, reject) => {
    const onResp = async (response) => {
      if (!response.url().includes(COMPASS_ROOM_API)) return;
      try { const d = await response.json(); const id = d?.data?.room_id; if (id) { page.off('response', onResp); clearTimeout(timer); resolve(id); } } catch {}
    };
    page.on('response', onResp);
    const timer = setTimeout(() => { page.off('response', onResp); reject(new PlatformError('CompassTimeout', '找不到直播间 ID，可能直播间已关闭')); }, 10000);
  });
  let roomId;
  try { roomId = await findRoom(); }
  catch (e) { return fail(e); }
  const compass = await context.newPage();
  // goto / 登录态等待失败时必须关掉这个新标签页，否则重复启动会把标签页越堆越多
  try {
    await compass.goto(URLS.COMPASS_SCREEN_PREFIX + roomId, { waitUntil: 'domcontentloaded' });
    await compass.waitForSelector(SELECTORS.COMPASS_LOGGED_IN, { timeout: 30000 });
  } catch (e) {
    try { await compass.close(); } catch {}
    if (isAbort(e)) return fail(Abort());
    return fail(new PlatformError('CompassOpenFailed', `打开罗盘大屏失败（已关闭该标签页）：${e?.message || String(e)}`));
  }
  const handler = async (response) => {
    try {
      const u = response.url();
      if (u.includes(COMPASS_MESSAGE_API)) {
        const data = await response.json();
        const groups = data?.data?.messages;
        if (!groups) return;
        for (const arr of Object.values(groups)) {
          if (!Array.isArray(arr)) continue;
          for (const m of arr) {
            if (!m?.msg_id) continue;
            const comment = { ...m, time: Date.now() };
            if (!deduper.accept(comment)) continue;
            onComment(comment);
          }
        }
      }
    } catch (e) { emit?.('warn', `罗盘响应解析失败：${e.message}`); }
  };
  compass.on('response', handler);
  return ok({ stop: async () => { compass.off('response', handler); await compass.close().catch(() => {}); } });
}

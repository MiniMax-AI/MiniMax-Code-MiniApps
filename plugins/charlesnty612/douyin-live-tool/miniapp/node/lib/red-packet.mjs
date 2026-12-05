// 红包/福袋投放：打开发放面板 → 只读预览 → 作废唯一目标 → 投放 → 回读确认
//
// ⚠️ 这是本工具里唯一「不可逆」的业务动作组：作废生效中的红包、投放、点确定都无法撤回。
// 因此四条防护必须同时成立，改本文件时不许删：
//   1. 预览只读：只打开面板 + 读「未生效」行的身份/金额/份数，绝不点作废/投放；
//   2. 金额读不到（null）一律禁止确认投放——金额对操作者不可见就不许投放；
//   3. 投放前按预览快照定位**同一行**并重读复核（身份+金额+份数），找不到就失败，
//      绝不退化成「取第一个未生效行」；
//   4. 每个不可逆点击（作废 / 作废确认 / 投放 / 确定）前都要 assertNotAborted；
//      其中两个「提交点」——作废确认、投放确定——一旦真实点击就必须立刻上报不可逆，
//      且上报发生在任何后续等待、取消判断或可能失败的操作之前（幂等，只在首次真上报）；
//      此后即使被取消或后续步骤失败，也绝不能再把结果说成「已取消」，必须明确告知
//      已提交不可逆操作、需人工核查。
import { ok, fail, isOk } from './result.mjs';

/** 从红包行文本解析金额（「¥/￥ 数字」）与份数（「N 个/份」）；读不到为 null */
export function parseRedPacketRow(text) {
  const raw = String(text ?? '');
  const amountMatch = raw.match(/[¥￥]\s*([0-9]+(?:\.[0-9]{1,2})?)/);
  const amount = amountMatch ? Number(amountMatch[1]) : null;
  const countMatch = raw.match(/([0-9]+)\s*(?:个|份)/);
  const count = countMatch ? Number(countMatch[1]) : null;
  return { amount, count };
}

/**
 * 行身份的唯一口径：行内首个非空单元格文本；首格为空时回退行全文前 60 字。
 * 预览与查找必须用同一函数，否则首格为空的合法红包在预览能读到、执行却永远定位不到。
 */
export function extractRedPacketIdentity(rawText, firstCellText) {
  const cell = (firstCellText ?? '').trim();
  if (cell) return cell;
  return String(rawText ?? '').trim().slice(0, 60);
}

/** 不可逆点击前的取消检查，收敛成一处 */
export function assertNotAborted(signal) {
  if (signal?.aborted) {
    throw Object.assign(new Error('已取消'), { name: 'AbortError' });
  }
}

/** N-R2：不可逆回调必须幂等——只上报一次「已作废至少一个红包」 */
export function createIrreversibleNotifier(onIrreversible) {
  let notified = false;
  return () => {
    if (notified) return;
    notified = true;
    if (typeof onIrreversible === 'function') onIrreversible();
  };
}

/** 预览快照必须可用：金额是正数才允许确认投放 */
export function isValidExpectation(exp) {
  if (!exp || typeof exp !== 'object') return false;
  if (typeof exp.identity !== 'string' || exp.identity.trim() === '') return false;
  if (typeof exp.amount !== 'number' || !Number.isFinite(exp.amount) || exp.amount <= 0) return false;
  if (exp.count !== null && exp.count !== undefined && (!Number.isInteger(exp.count) || exp.count <= 0)) return false;
  return true;
}

const rowIsInactive = (text) => Boolean(text) && String(text).includes('未生效') && !String(text).includes('生效中');

async function readRowIdentity(row, text) {
  const cells = await row.$$('td').catch(() => []);
  const first = cells && cells[0] ? ((await cells[0].textContent().catch(() => '')) || '').trim() : '';
  return extractRedPacketIdentity(text, first || null);
}

/**
 * 点击投放前二次核对：重读该行当前内容，再比对身份 + 金额 + 份数。
 * 行句柄已脱离（表格重渲染）或内容已变时返回 false，调用方必须停下。
 */
export async function verifyRowStillMatches(row, expectation) {
  const text = await row.textContent().catch(() => null);
  if (text === null) return false;
  if (!rowIsInactive(text)) return false;
  const identity = await readRowIdentity(row, text);
  const { amount, count } = parseRedPacketRow(text);
  if (identity !== expectation.identity) return false;
  if (amount === null || Math.abs(amount - expectation.amount) > 0.001) return false;
  if (expectation.count !== null && expectation.count !== undefined && count !== expectation.count) return false;
  return true;
}

/** 按预览快照定位同一行「未生效」红包；找不到返回 null（绝不退化成第一行） */
export async function findByExpectation(page, expectation) {
  const rows = await page.$$('tr.auxo-table-row').catch(() => []);
  for (const row of rows || []) {
    const text = (await row.textContent().catch(() => null)) ?? '';
    if (!rowIsInactive(text)) continue;
    const identity = await readRowIdentity(row, text);
    if (identity !== expectation.identity) continue;
    const { amount, count } = parseRedPacketRow(text);
    if (amount === null || Math.abs(amount - expectation.amount) > 0.001) continue;
    if (expectation.count !== null && expectation.count !== undefined && count !== expectation.count) continue;
    return { row, text };
  }
  return null;
}

/** 面板与设置弹窗的选择器 */
export const RED_PACKET_SELECTORS = Object.freeze({
  openButton: 'div[class*="liveTools"] div[class^="container"]:has-text("发红包")',
  shopTab: ':text("店铺红包"), div[role="tab"]:has-text("店铺红包"), span:has-text("店铺红包")',
  inactiveRow: 'tr.auxo-table-row:has-text("未生效")',
  activeRows: 'tr.auxo-table-row:has-text("生效中")',
  // 所有不可逆确认按钮都必须在「当前可见模态」里找，绝不做全页回退：
  // 全页 button.auxo-btn-primary 可能命中删除商品、下播确认等别的模态，等于替用户点了另一个不可逆按钮。
  modalContainer: 'div.auxo-modal-content, [role="dialog"]',
  durationDropdown: 'div.auxo-select:has(span[title="10分钟"]) .auxo-select-selector',
  durationOption: (d) => 'div.auxo-select-item-option[title="' + d + '"]',
  durationOptionFallback: (d) => 'div.auxo-select-item[label="' + d + '"]',
});

/** 允许的限时领取档位：白名单校验通过后才允许拼进选择器 */
export const RED_PACKET_DURATION_WHITELIST = Object.freeze(['10分钟', '30分钟', '1小时', '2小时']);
export function isValidDuration(duration) {
  return RED_PACKET_DURATION_WHITELIST.includes(String(duration ?? '').trim());
}

/**
 * 在「当前可见、且正文像红包操作」的模态里按文案找按钮。
 * 找不到容器 / 没有匹配的模态 / 没有匹配按钮 → 返回 null，调用方必须失败停下。
 * @param {string[]} texts 允许的按钮文案（整串相等或包含）
 * @param {string[]} hints 模态标题/正文必须命中的关键词（证明这个弹窗是红包相关）
 */
export async function findModalButton(page, texts, hints) {
  const boxes = await page.$$(RED_PACKET_SELECTORS.modalContainer).catch(() => []);
  for (const box of boxes || []) {
    const visible = typeof box.isVisible === 'function' ? await box.isVisible().catch(() => true) : true;
    if (!visible) continue;
    const body = String((await box.textContent().catch(() => '')) || '');
    if (!hints.some((h) => body.includes(h))) continue;
    const buttons = await box.$$('button').catch(() => []);
    for (const b of buttons || []) {
      const t = String((await b.textContent().catch(() => '')) || '').trim();
      if (!t) continue;
      if (!texts.some((x) => t === x || t.includes(x))) continue;
      const disabled = await b.isDisabled?.().catch?.(() => false);
      if (disabled) continue;
      return b;
    }
  }
  return null;
}

/**
 * 打开发红包 → 店铺红包面板（只读预览与投放执行的公共前两步）。
 * @param {(ms:number, signal?:AbortSignal)=>Promise<any>} sleep 可中断 sleep，失败即视为取消
 */
export async function openShopRedPacketPanel(page, { signal, sleep } = {}) {
  assertNotAborted(signal);
  const btn = await page.waitForSelector(RED_PACKET_SELECTORS.openButton, { timeout: 5000 }).catch(() => null);
  assertNotAborted(signal);
  if (!btn) return fail(new Error('找不到「发红包」按钮：当前页面可能不是直播中控台，或控制台已改版'));
  if (typeof btn.getAttribute === 'function') {
    const disabled = await btn.getAttribute('aria-disabled').catch(() => null);
    if (disabled === 'true') return fail(new Error('「发红包」按钮当前不可用（置灰）：本场可能未开启红包能力'));
  }
  await btn.click();
  assertNotAborted(signal);
  if (typeof sleep === 'function') { const r = await sleep(1500, signal); if (r && r.ok === false) return fail(r.error); }

  assertNotAborted(signal);
  const tab = await page.waitForSelector(RED_PACKET_SELECTORS.shopTab, { timeout: 5000 }).catch(() => null);
  assertNotAborted(signal);
  if (!tab) return fail(new Error('找不到「店铺红包」标签：直播间红包面板可能已改版'));
  await tab.click();
  assertNotAborted(signal);
  if (typeof sleep === 'function') { const r = await sleep(1500, signal); if (r && r.ok === false) return fail(r.error); }
  return ok(true);
}

/**
 * R-23 只读预览：打开面板 → 读第一个「未生效」红包行的身份/金额/份数。
 * 全程不点作废、不点投放、不改中控台状态。金额读不到时 amount 返回 null，
 * 上层据此禁止确认（金额不可见就不许投放）。
 */
export async function previewRedPacket(page, { signal, sleep } = {}) {
  try {
    const opened = await openShopRedPacketPanel(page, { signal, sleep });
    if (!isOk(opened)) return opened;

    const row = await page.waitForSelector(RED_PACKET_SELECTORS.inactiveRow, { timeout: 5000 }).catch(() => null);
    if (!row) return fail(new Error('没有找到「未生效」的店铺红包：请先在抖店后台创建店铺红包，或确认本场已开启红包能力'));
    const rawText = (await row.textContent().catch(() => '')) || '';
    const identity = await readRowIdentity(row, rawText);
    const { amount, count } = parseRedPacketRow(rawText);
    return ok({
      identity,
      amount: amount !== null && Number.isFinite(amount) ? amount : null,
      count,
      rawText,
    });
  } catch (e) {
    if (e?.name === 'AbortError') return fail(e);
    return fail(new Error('预览红包失败：' + (e?.message || String(e))));
  }
}


// ===== 只作废唯一目标 + 投放后回读 =====
//
// 若遍历页面上所有含「生效中」且不含「未生效」的行逐条作废并确认，
// 会把用户已有资产全部清空且不可恢复。
// 判据：只处理唯一目标；多条生效中又无法按本次档位唯一判定时，
// **作废前**就停止交人工——绝不盲撤，也绝不退化成「撤第一条」。

/** 本次档位 → 行文本匹配模式（10分钟 命中 10 分钟）；档位读不出单位时返回 null（=不可判定） */
/** 行文本里可能出现的「时长」写法：N分钟 / N小时，带数字边界 */
const TIER_NUM_RE = (n, unit) => new RegExp('(?<!\\d)' + n + '\\s*' + unit + '(?!\\d)');

/**
 * 档位是否真的出现在「这个红包的限时时长」位置，而不是恰好同形的其它列。
 *
 * 为什么不能直接在整行文本上正则：红包行有「更新时间」列，实测 20分钟 的红包配
 * 「10分钟前更新」会让「本次档位 10分钟」误命中它 → 把另一档位的红包判成唯一目标而**误撤**，
 * 不可恢复。所以先剔除时间类描述（前/剩余/已过/更新/领取），再要求命中的是
 * 「数字+单位」本身，且该档位在行内的出现次数唯一——多档位并存的行直接判不可判定。
 */
export function rowTierMatches(text, duration) {
  const m = String(duration ?? '').match(/(\d+)\s*(分钟|小时|分|时)/);
  if (!m) return false;
  const unit = (m[2] === '小时' || m[2] === '时') ? '小时' : '分钟';
  const pattern = TIER_NUM_RE(m[1], unit);
  // 逐个找出该档位的出现位置，逐个看它的邻居是不是时间副词/统计词
  const raw = String(text ?? '');
  const TIME_ADVERB = /[前剩余已过共累计更]|更新|领取|秒|时[:：]|天/;
  let hit = 0;
  for (const mt of raw.matchAll(new RegExp(pattern.source, 'g'))) {
    const before = raw.slice(Math.max(0, mt.index - 3), mt.index);
    const after = raw.slice(mt.index + mt[0].length, mt.index + mt[0].length + 3);
    // 「10分钟前更新」「剩余10分钟」「已领取 10分钟」这类不是档位
    if (TIME_ADVERB.test(before) || TIME_ADVERB.test(after)) continue;
    hit += 1;
  }
  return hit === 1;
}

/** 本次档位 → 行文本匹配模式（保留给外部/测试；判定请用 rowTierMatches） */
export function durationTierPattern(duration) {
  const m = String(duration ?? '').match(/(\d+)\s*(分钟|小时|分|时)/);
  if (!m) return null;
  const unit = (m[2] === '小时' || m[2] === '时') ? '小时' : '分钟';
  return TIER_NUM_RE(m[1], unit);
}

/**
 * 决定本次应作废哪一条「生效中」红包。纯函数，供回归直测。
 *   { action: 'none' } 没有生效中行，直接投放；
 *   { action: 'void', target } 只作废这一条；
 *   { action: 'stop', reason } 无法唯一判定，作废前停止交人工。
 */
export function selectVoidTarget(candidates, duration) {
  const list = Array.isArray(candidates) ? candidates : [];
  if (list.length === 0) return { action: 'none' };
  if (list.length === 1) return { action: 'void', target: list[0] };
  const matches = list.filter(c => rowTierMatches(c?.text ?? '', duration));
  if (matches.length === 1) return { action: 'void', target: matches[0] };
  return {
    action: 'stop',
    reason: '存在 ' + list.length + ' 条生效中红包，且无法按本次档位(' + String(duration ?? '') +
      ')唯一判定应作废哪一条：作废前已停止，未执行任何作废，请人工核对中控台红包列表',
  };
}

/**
 * 读当前所有「生效中」行。
 *
 * 返回三态，绝不把「读取失败」折叠成「没有行」——这是本文件曾经出过硬伤的地方：
 *   - listError：`page.$$()` 本身抛错（iframe 重载、表格重渲染、页面跳转）；
 *   - unreadable：行拿到了但 textContent 读不到（null 或空白串）；
 *   - candidates：真正读到的「生效中」行。
 * 调用方必须把 listError / unreadable 当「无法判定」并停止，不能当成「列表为空」
 * ——否则基线与回读都会把已有的旧行当成「本次新增」，在不可逆链上报假成功。
 */
/**
 * 行身份键：身份（首格文本）+ 金额 + 份数。
 *
 * 为什么不用整行文本作键：红包行有动态列（领取进度、更新时间、状态后缀），
 * 平台刷新任一处就会让同一行的文本变化——按文本比对会同时破坏「作废是否生效」与
 * 「投放是否新增」两个判据，方向相反地双双报假。身份 + 金额 + 份数在一行里是稳定的。
 */
export function rowKeyOf(text, identity) {
  const { amount, count } = parseRedPacketRow(text);
  return composeRowKey(identity, amount, count);
}

/** 由「身份 + 金额 + 份数」直接组成键；预览预期与行键必须走同一函数，否则两边口径会漂 */
export function composeRowKey(identity, amount, count) {
  const amt = (typeof amount === 'number' && Number.isFinite(amount)) ? amount.toFixed(2) : '';
  const cnt = (typeof count === 'number' && Number.isFinite(count)) ? String(count) : '';
  return [String(identity ?? '').trim(), amt, cnt].join('|');
}

async function readActiveRows(page) {
  let rows;
  try {
    rows = await page.$$(RED_PACKET_SELECTORS.activeRows);
  } catch (e) {
    return { candidates: [], unreadable: 0, listError: e };
  }
  const candidates = [];
  let unreadable = 0;
  for (const row of rows || []) {
    const text = await row.textContent().catch(() => null);
    // 空白串同样算读不到：表格重渲染瞬间会读到 ''，若当成「该行已消失」，
    // 作废回读就会把「作废没生效」判成成功。
    if (text === null || String(text).trim() === '') { unreadable += 1; continue; }
    if (!String(text).includes('生效中') || String(text).includes('未生效')) continue;
    // 「生效中 已作废」这类状态后缀不是新的生效行：平台作废后可能只在行内追加状态文字，
    // 若把它当成「基线里没有的新行」，投放回读会把「作废生效了、投放没生效」误判成成功。
    if (String(text).includes('已作废')) continue;
    // 稳定键：整行文本会随动态列变化，键不会；再用键做基线与作废判定。
    // 身份**只取首格**，绝不回退成「整行前 N 字」——动态列一变就会把同一行算成新行。
    // 首格读不到时用 '?' 占位：这样不同行可能撞键，而撞键的方向是「不认新增」，
    // 即保守失败交人工（宁可不报成功，也不把旧行当成本次新增）。
    const cells = await row.$$('td').catch(() => []);
    const firstCell = cells && cells[0] ? ((await cells[0].textContent().catch(() => '')) || '').trim() : '';
    // 首格读不到用 '?' 占位：键会随可读性漂移，但因为第 8 步只认「与本次预览完全一致的那一条」
    // （expectKey），漂移出的键永远不会等于本次预期，所以不会造成假成功。
    const identity = firstCell || '?';
    candidates.push({ row, text: String(text), key: rowKeyOf(String(text), identity), identity });
  }
  return { candidates, unreadable, listError: null };
}

/**
 * 投放后回读：只有出现「相对基线新增的生效中行」（新身份或数量净增）才算成功。
 * 弹窗关闭只说明提交完成，不代表平台已把红包置为生效中（可能仍在审核/已下架）。
 * 读不到行文本时无法判定，同样不认成功。
 */
export async function waitForNewActiveRow(page, { sleep, baselineKeys, expectKey,
  timeoutMs = 5000, pollMs = 500 } = {}) {
  const baseline = baselineKeys instanceof Set ? baselineKeys : new Set(baselineKeys || []);
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  for (;;) {
    const snap = await readActiveRows(page);
    // 读取失败一律不认成功：空列表会让任何旧行看起来都像「本次新增」
    if (snap.listError) return { ok: false, reason: 'list-error', detail: snap.listError };
    if (snap.unreadable > 0) return { ok: false, reason: 'unreadable', unreadable: snap.unreadable };
    // 成功判据只有一条：回读里出现**与本次预览 expectation 完全一致的那一条**
    // （身份 + 金额 + 份数 = expectKey），且它的键不在基线里。
    //
    // 为什么不再用「基线里没有的任何新键」：那个判据与本次投放无关——
    // 别人的新红包、旧行状态翻转、首格可读性漂移成新键，都会被算成本次成功（实测复现过）。
    // 也不用「数量净增」：作废没生效时行数不变、同键重投也分不出新旧，都会把假成功说成成功。
    if (typeof expectKey === 'string' && expectKey !== '') {
      // 与注释一致：必须同时满足「与本次预览完全一致」和「不在投放前基线里」。
      // 只看 key 有没有出现，会把投放前就存在的同键旧行当成本次新增（不可逆流程的假成功入口）。
      if (!baseline.has(expectKey) && snap.candidates.some(c => c.key === expectKey)) {
        return { ok: true, activeCount: snap.candidates.length, key: expectKey };
      }
    } else if (snap.candidates.some(c => !baseline.has(c.key))) {
      // 没给 expectKey（只有纯函数直测会这样）时退回「基线外的新键」，但绝不用数量差
      return { ok: true, activeCount: snap.candidates.length };
    }
    if (Date.now() >= deadline) return { ok: false, reason: 'timeout' };
    if (typeof sleep === 'function') {
      const r = await sleep(pollMs);
      if (r && r.ok === false) throw r.error;
    } else {
      await new Promise(res => setTimeout(res, pollMs));
    }
  }
}

/**
 * 执行「作废生效中红包 → 按预览快照投放 → 选时长 → 确定」。
 * 任一环节失败即停；作废一旦发出立刻上报不可逆。
 */
/** 投放后回读的默认等待上限：弹窗关掉不代表生效，超时即如实失败 */
export const READBACK_TIMEOUT_MS = 5000;
/** 基线读到 0 条时的重读等待：给表格一次渲染机会，仍为空则不投放 */
export const BASELINE_RECHECK_MS = 800;

export async function performSendRedPacket(page, { duration, expectation, signal, sleep, onIrreversible,
  readbackTimeoutMs, baselineRecheckMs } = {}) {
  if (!isValidExpectation(expectation)) {
    return fail(new Error('预览快照无效（金额必须为正数、身份不能为空）：请重新预览并确认金额后再投放'));
  }
  if (typeof duration !== 'string' || duration.trim() === '') {
    return fail(new Error('请选择限时领取时长'));
  }
  // 档位白名单：非法值绝不拼进选择器（选择器注入 + 误选其它项）
  if (!isValidDuration(duration)) {
    return fail(new Error('限时领取时长必须是 ' + RED_PACKET_DURATION_WHITELIST.join(' / ') +
      ' 之一：本次输入「' + String(duration) + '」已拒绝，未执行任何操作'));
  }
  // 提交点：记录首个已真实点击的不可逆动作，供失败分支判断"是否已经收不回"
  let committedAt = null;
  const commit = (stage) => {
    if (!committedAt) committedAt = stage;
    notifyIrreversible();
  };
  const notifyIrreversible = createIrreversibleNotifier(onIrreversible);
  const nap = async (ms) => {
    if (typeof sleep !== 'function') return;
    const r = await sleep(ms, signal);
    if (r && r.ok === false) throw r.error;
  };

  try {
    // 1+2. 打开发红包面板 → 店铺红包
    const opened = await openShopRedPacketPanel(page, { signal, sleep });
    if (!isOk(opened)) return opened;

    // 3. 作废「生效中」红包：D-14 只作废唯一目标。
    //    旧实现遍历所有生效中行逐条作废，会把用户已有资产全部清空且不可恢复。
    //    这里先拍基线快照（供第 8 步判断「相对基线新增」），再按档位选唯一目标；
    //    多条且无法按档位唯一判定时**在作废之前**停止——绝不盲撤，绝不退化成撤第一条。
    const baselineSnap = await readActiveRows(page);
    if (baselineSnap.listError) {
      // ??. 读取失败不等于「没有生效行」：当成空基线的话，投放后任何旧行都会被算作新增
      return fail(new Error(
        '读取「生效中」红包列表失败（' + (baselineSnap.listError.message || String(baselineSnap.listError)) +
        '）：无法快照投放前的基线，作废前已停止，请人工核对中控台红包列表',
      ));
    }
    if (baselineSnap.unreadable > 0) {
      return fail(new Error(
        '有 ' + baselineSnap.unreadable + ' 条「生效中」红包读不到文本，无法快照身份、' +
        '也就无法判断投放后新增的生效行是否属于本次：作废前已停止，请人工核对中控台红包列表',
      ));
    }
    // R1：基线读到 0 条时不能直接当成「没有生效行」——面板刚打开、表格还没渲染完也会是 0 条，
    // 而实际上可能已有别人的生效红包在跑：那样投放后旧行会被算成「本次新增」→ 假成功，
    // 且一条都不会作废（名额根本没腾）。
    // 因此 0 条基线要先短等再读一次确认；仍为 0 条才当作真空。读不到（listError/unreadable）已在上面拦掉。
    let baselineRecheck = baselineSnap;
    if (baselineSnap.candidates.length === 0) {
      const reloadWait = Number.isFinite(baselineRecheckMs) ? baselineRecheckMs : BASELINE_RECHECK_MS;
      if (reloadWait > 0 && typeof sleep === 'function') {
        const r = await sleep(reloadWait, signal);
        if (r && r.ok === false) throw r.error;
      }
      baselineRecheck = await readActiveRows(page);
      if (baselineRecheck.listError) {
        return fail(new Error(
          '读取「生效中」红包列表失败（' + (baselineRecheck.listError.message || String(baselineRecheck.listError)) +
          '）：无法确认投放前是否已有生效红包，作废前已停止，请人工核对中控台红包列表',
        ));
      }
      if (baselineRecheck.unreadable > 0) {
        return fail(new Error(
          '有 ' + baselineRecheck.unreadable + ' 条「生效中」红包读不到文本：无法确认投放前基线，作废前已停止，请人工核对',
        ));
      }
      // 两次都空：可能是表确实为空（正常：还没有生效红包），也可能是表没渲染。
      // 这里不做硬失败（否则「首次投放」这条主流程永远走不通），改由第 8 步的成功判据兜住：
      // 只有回读里出现**与本次预览 expectation 完全一致**的那一条，才算本次投放生效。
      // 若基线是假空，旧行的键不会等于本次预期，因此不会把旧行误认成「本次新增」。
    }
    let baselineKeys = new Set(baselineRecheck.candidates.map(c => c.key));
    const choice = selectVoidTarget(baselineRecheck.candidates, duration);
    if (choice.action === 'stop') return fail(new Error(choice.reason));
    let voided = 0;
    if (choice.action === 'void' && choice.target) {
      // 防御：selected 的目标必须带稳定键（来自 readActiveRows）。缺键时基线无法精确移除，
      // 会让第 8 步把同键重投误判成旧行 → 把真实投放说成失败。缺键就停，不猜。
      if (typeof choice.target.key !== 'string' || choice.target.key === '') {
        return fail(new Error(
          '待作废红包缺少可核对的稳定身份（身份+金额+份数读不全）：作废前已停止，请人工核对中控台红包列表',
        ));
      }
      const voidBtn = await choice.target.row.$('button:has-text("作废")').catch(() => null);
      if (!voidBtn) {
        // 唯一候选行没有作废按钮：不能静默跳过后再报投放成功（那会把"未腾位"说成成功）
        return fail(new Error(
          '唯一一条「生效中」红包没有「作废」按钮，无法腾出名额：作废前已停止，请人工核对中控台红包列表',
        ));
      }
      assertNotAborted(signal);
      await voidBtn.click();
      await nap(1000);
      // 作废确认框必须限定在「像红包作废」的当前模态里；找不到就按「无确认弹窗」分支走回查，
      // 绝不在全页范围里找 button.auxo-btn-primary（可能点到别的不可逆确认）
      let confirm = null;
      for (let i = 0; i < 10 && !confirm; i++) {
        confirm = await findModalButton(page, ['作废'], ['作废', '红包']).catch(() => null);
        if (!confirm) await nap(500);
      }
      if (confirm) {
        assertNotAborted(signal);
        await confirm.click();
        // 作废确认一发出即不可逆：立刻回调，不等后面的等待
        commit('作废确认');
        await nap(1500);
        // 点了确认不等于作废真的生效。必须回读该行是否已不再是「生效中」，
        // 否则「确认弹窗点过、列表原样不动」会被当成作废成功，而基线又被减 1，
        // 使后面的投放回读凭「数量净增」报出假成功（独立探针实测复现过）。
        const afterVoid = await readActiveRows(page);
        if (afterVoid.listError) {
          return fail(new Error(
            '作废「' + choice.target.text + '」后读取「生效中」列表失败（' +
            (afterVoid.listError.message || String(afterVoid.listError)) +
            '）：作废结果未确认，请人工核对中控台红包列表',
          ));
        }
        if (afterVoid.unreadable > 0) {
          return fail(new Error(
            '作废「' + choice.target.text + '」后回读列表有生效行读不到文本：作废结果未确认，请人工核对中控台红包列表',
          ));
        }
        if (afterVoid.candidates.some(c => c.key === choice.target.key)) {
          return fail(new Error(
            '作废「' + choice.target.text + '」后该行仍为「生效中」：作废未生效，已停止，请人工核对中控台红包列表',
          ));
        }
        // 到这里该行已不再出现在「生效中」列表里（含「已作废」后缀的那种已被排除），
        // 才认作废落定。见 readActiveRows 的排除口径。
        voided = 1;
      } else {
        // 平台可能点击作废即生效、无确认弹窗：不能凭「回读同一行 textContent 为 null」就当已作废
        // （节点脱离 DOM / 句柄失效同样会得到 null）。按原文本回查生效中列表判真伪：
        // 文本消失才算作废成功；仍在生效中则判作废失败；重查读不到则报「作废未确认」。
        const recheck = await readActiveRows(page);
        if (recheck.listError) {
          return fail(new Error(
            '作废「' + choice.target.text + '」后重查「生效中」列表失败（' +
            (recheck.listError.message || String(recheck.listError)) +
            '）：作废未确认，请人工核对中控台红包列表',
          ));
        }
        if (recheck.unreadable > 0) {
          return fail(new Error(
            '作废「' + choice.target.text + '」后重查列表有生效行读不到文本：作废未确认，请人工核对',
          ));
        }
        if (recheck.candidates.some(c => c.key === choice.target.key)) {
          return fail(new Error(
            '作废「' + choice.target.text + '」后未出现确认弹窗且该行仍为「生效中」：作废失败，请人工核对',
          ));
        }
        // 行确实已不再生效中：作废已落定，此刻才具备「不可逆已发生」的证据
        commit('作废');
        voided = 1;
      }
      // 成功作废的那条从基线移除：撤掉后同键重投时，新行会与旧行同键，
      // 若旧键留在基线里，第 8 步会把本次新行误判成旧行而报失败。
      // 注意：基线只维护「行身份键集合」，不维护计数——数量差不能作为「本次新增」的判据
      // （作废未生效或同键重投都会让数量差说谎）。
      const remaining = new Set(baselineKeys);
      remaining.delete(choice.target.key);
      baselineKeys = remaining;
    }
    // 4. 按预览快照定位同一行，点击前重读复核
    const target = await findByExpectation(page, expectation);
    if (!target) {
      return fail(new Error('找不到预览时的那个未生效红包（' + expectation.identity + ' / ¥' + expectation.amount + '）：表格可能已刷新，请重新预览后再投放'));
    }
    if (!(await verifyRowStillMatches(target.row, expectation))) {
      return fail(new Error('投放前复核未通过（' + expectation.identity + ' / ¥' + expectation.amount + ' 的内容已变化）：已停止，请重新预览后再投放'));
    }
    const deployBtn = await target.row.$('button:has-text("投放")').catch(() => null);
    if (!deployBtn) return fail(new Error('找不到「投放」按钮：该红包可能已投放或不可用'));
    assertNotAborted(signal);
    await deployBtn.click();
    await nap(1500);

    // 5. 投放设置弹窗里的「限时领取」下拉（弹窗内有两个 select，靠当前值 10分钟 精确定位）
    let dropdown = await page.waitForSelector(RED_PACKET_SELECTORS.durationDropdown, { timeout: 5000 }).catch(() => null);
    if (!dropdown && typeof page.evaluateHandle === 'function') {
      const handle = await page.evaluateHandle(() => {
        const modal = document.querySelector('.auxo-modal-body');
        if (!modal) return null;
        const selectors = modal.querySelectorAll('.auxo-select-selector');
        return selectors.length >= 2 ? selectors[selectors.length - 1] : (selectors[0] || null);
      }).catch(() => null);
      const el = handle && typeof handle.asElement === 'function' ? handle.asElement() : null;
      if (el) dropdown = el;
    }
    if (!dropdown) return fail(new Error('找不到「限时领取」下拉框：投放设置弹窗可能已改版'));
    await dropdown.click();
    await nap(1000);

    // 6. 选择限时时长
    let option = await page.waitForSelector(RED_PACKET_SELECTORS.durationOption(duration), { timeout: 5000 }).catch(() => null);
    if (!option) option = await page.waitForSelector(RED_PACKET_SELECTORS.durationOptionFallback(duration), { timeout: 3000 }).catch(() => null);
    if (!option) return fail(new Error('找不到「' + duration + '」选项：可选项可能已变化'));
    await option.click();
    await nap(500);

    // 7. 确定（不可逆）：同样限定在「投放设置」模态内
    let confirmBtn = null;
    for (let i = 0; i < 10 && !confirmBtn; i++) {
      confirmBtn = await findModalButton(page, ['确定'], ['投放', '红包', '限时']).catch(() => null);
      if (!confirmBtn) await nap(500);
    }
    if (!confirmBtn) {
      return fail(new Error('找不到投放确认弹窗的「确定」按钮（已用容器限定查找，未做全页回退）：投放设置弹窗可能已改版，本次未提交'));
    }
    assertNotAborted(signal);
    await confirmBtn.click();
    // 投放确定是不可逆提交点：必须在任何 sleep / 取消判断 / 可能失败的动作之前上报，
    // 否则"点了确定又被取消"会被当成什么也没发生（资金侧真实发生过投放）。
    commit('投放确定');
    await nap(1000);

    // 8. 点完确定不再直接报成功——弹窗关闭只说明提交完成，不代表平台已把红包置为
    //    「生效中」（可能仍在审核/已下架）。旧实现只 nap(500) 就 return ok，属于假成功。
    //    先查确认弹窗是否真的关掉，再回读列表要求出现「相对基线新增的生效中行」。
    const confirmBack = await findModalButton(page, ['确定'], ['投放', '红包', '限时']).catch(() => null);
    if (confirmBack) {
      return fail(new Error(
        '红包投放确认弹窗未关闭，投放结果未确认：请到中控台人工核对本次投放是否生效后，再清除不可逆标记',
      ));
    }
    assertNotAborted(signal);
    // 本次应当“变成生效中”的那一条 = 预览时的那一行（身份 + 金额 + 份数）。
    // 这就是成功判据的唯一目标：只有它出现，才说明本次投放真的生效。
    const expectKey = composeRowKey(expectation.identity, expectation.amount, expectation.count ?? null);
    const readback = await waitForNewActiveRow(page, {
      sleep, baselineKeys, expectKey,
      // 回读窗口可注入：测试用 0 立即超时（否则每个失败用例都要真等 5 秒）
      timeoutMs: Number.isFinite(readbackTimeoutMs) ? readbackTimeoutMs : READBACK_TIMEOUT_MS, pollMs: 500,
    });
    if (!readback.ok) {
      const why = readback.reason === 'list-error'
        ? '回读「生效中」列表失败（' + (readback.detail?.message || String(readback.detail)) + '），无法判定本次投放是否生效'
        : readback.reason === 'unreadable'
          ? '回读时有 ' + readback.unreadable + ' 条生效中行读不到文本，无法判定本次投放是否生效'
          : '回读窗口内未出现相对基线新增的「生效中」红包（可能仍在审核或已下架）';
      return fail(new Error(
        '本次红包投放未确认：' + why + '。已点了「确定」属不可逆操作，' +
        '请到中控台人工核对红包状态后再决定是否重试',
      ));
    }
    return ok({ voided, identity: expectation.identity, amount: expectation.amount, duration,
      irreversible: committedAt, activeCount: readback.activeCount });
  } catch (e) {
    const aborted = e?.name === 'AbortError';
    // 已提交过不可逆动作：无论随后是取消还是别的失败，都不能表述成"已取消/没有发生"，
    // 必须明确要求人工核查中控台的实际红包状态。
    if (committedAt) {
      return fail(new Error(
        (aborted ? '操作已取消，但' : '后续步骤失败，但') +
        '「' + committedAt + '」已提交，属不可逆操作：请到中控台人工核查当前红包状态后再决定是否重试',
      ));
    }
    if (aborted) return fail(e);
    return fail(new Error('投放红包失败：' + (e?.message || String(e))));
  }
}

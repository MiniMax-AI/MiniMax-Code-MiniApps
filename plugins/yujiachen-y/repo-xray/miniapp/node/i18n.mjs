// @ts-check
import { AsyncLocalStorage } from 'node:async_hooks';
/**
 * Bilingual messages for the Node side.
 *
 * The Chinese text is the key, the way it reads in the source; the value is the
 * English. Templates use {0}, {1} placeholders, filled in order. The active
 * language comes from the page, which sends it with every request.
 */

/** @type {Record<string, [string, string]>} */
const M = {
  "、": ["、", ", "],
  "{0} 个 package.json": ["{0} 个 package.json", "{0} package.json"],
  "其他 {0} 项": ["其他 {0} 项", "{0} other items"],
  "{0} 个高风险文件：既是热点，又频繁被修 bug": ["{0} 个高风险文件：既是热点，又频繁被修 bug", "High-risk files ({0}): hotspots with frequent bug fixes"],
  "{0} 个高风险文件主要由一个人维护（≥80% 提交）": ["{0} 个高风险文件主要由一个人维护（≥80% 提交）", "High-risk files ({0}) primarily maintained by one person (≥80% of commits)"],
  "{0} 个热点文件已在 HEAD 中删除或改名": ["{0} 个热点文件已在 HEAD 中删除或改名", "{0} hotspot files were deleted or renamed in HEAD"],
  "{0} 个人贡献了一半以上的提交": ["{0} 个人贡献了一半以上的提交", "{0} people contributed at least half of the commits"],
  "半年": ["半年", "6 months"],
  "本机没有找到 git，请先安装 git": ["本机没有找到 git，请先安装 git", "git was not found on this machine. Install git first."],
  "仓库 ID 不合法": ["仓库 ID 不合法", "Invalid repository ID"],
  "仓库不存在，或当前账号看不到它": ["仓库不存在，或当前账号看不到它", "The repository does not exist or is not visible to the current account"],
  "仓库不在列表里": ["仓库不在列表里", "Repository is not in the list"],
  "仓库还没有任何提交": ["仓库还没有任何提交", "The repository has no commits yet"],
  "仓库路径不合法": ["仓库路径不合法", "Invalid repository path"],
  "仓库最近 {0}没有提交": ["仓库最近 {0}没有提交", "No repository commits in the last {0}"],
  "窗口内有 {0} 次 revert / hotfix 类提交（{1}%）": ["窗口内有 {0} 次 revert / hotfix 类提交（{1}%）", "This window has {0} revert or hotfix commits ({1}%)"],
  "代理地址应类似 http://127.0.0.1:7890": ["代理地址应类似 http://127.0.0.1:7890", "The proxy address should look like http://127.0.0.1:7890"],
  "地址格式不对": ["地址格式不对", "Invalid address format"],
  "分析失败": ["分析失败", "Analysis failed"],
  "服务器要求跳转到另一个地址（仓库可能改名或迁移了）。带着访问令牌时不会跟随跳转，以免令牌发到别处：请在网页上确认仓库的新地址，用新地址重新添加": ["服务器要求跳转到另一个地址（仓库可能改名或迁移了）。带着访问令牌时不会跟随跳转，以免令牌发到别处：请在网页上确认仓库的新地址，用新地址重新添加", "The server requested a redirect to another address (the repository may have been renamed or moved). Redirects are not followed when using an access token to avoid sending it elsewhere. Confirm the new repository URL in your browser and use it to add the repository again"],
  "还没有分析结果": ["还没有分析结果", "No analysis yet"],
  "活跃贡献者比例低，存在知识集中风险": ["活跃贡献者比例低，存在知识集中风险", "low active contributor ratio — knowledge concentration risk"],
  "活跃贡献者比例偏低：{0} / {1}（{2}%）": ["活跃贡献者比例偏低：{0} / {1}（{2}%）", "Low share of active contributors: {0} / {1} ({2}%)"],
  "降幅超过 20%": ["降幅超过 20%", "Down more than 20%"],
  "接口不存在": ["接口不存在", "Unknown endpoint"],
  "解析增量": ["解析增量", "Resolving deltas"],
  "近 3 个月活跃的人不足历史总人数的 30%，知识可能集中在少数人身上": ["近 3 个月活跃的人不足历史总人数的 30%，知识可能集中在少数人身上", "Fewer than 30% of all-time contributors committed in the last 3 months — knowledge may be concentrated in a few people"],
  "近几个月环比变化平均超过 50%": ["近几个月环比变化平均超过 50%", "Month-over-month changes averaged more than 50% in recent months"],
  "救火提交比例高": ["救火提交比例高", "high firefighting rate"],
  "救火提交占 {0}%（{1} / {2}）": ["救火提交占 {0}%（{1} / {2}）", "Firefighting commits account for {0}% ({1} / {2})"],
  "历史里没有这个贡献者": ["历史里没有这个贡献者", "This contributor is not in the history"],
  "历史里没有这个文件": ["历史里没有这个文件", "This file is not in the history"],
  "没有权限访问这个仓库：请确认已用 gh / glab 登录，或在设置里为这个主机填写访问令牌": ["没有权限访问这个仓库：请确认已用 gh / glab 登录，或在设置里为这个主机填写访问令牌", "Access denied: confirm that you are signed in with gh or glab, or enter an access token for this host in settings"],
  "目录路径不合法": ["目录路径不合法", "Invalid directory path"],
  "内部错误": ["内部错误", "Internal error"],
  "请求体不是 JSON": ["请求体不是 JSON", "Request body is not JSON"],
  "请求体过大": ["请求体过大", "Request body too large"],
  "请输入仓库地址或本地路径": ["请输入仓库地址或本地路径", "Enter a repository URL or a local path"],
  "热点文件和 bug 磁铁没有重叠": ["热点文件和 bug 磁铁没有重叠", "No overlap between code hotspots and bug magnets"],
  "输入过长": ["输入过长", "Input is too long"],
  "它们的历史仍算在热点里，阅读时以现存文件为准": ["它们的历史仍算在热点里，阅读时以现存文件为准", "Their history still counts toward hotspots. Read the files that still exist."],
  "提交节奏波动大": ["提交节奏波动大", "Commit rhythm is erratic"],
  "提交节奏不稳定": ["提交节奏不稳定", "commit rhythm is unstable"],
  "提交节奏在上升：近 3 个月月均 {0}，之前 3 个月 {1}": ["提交节奏在上升：近 3 个月月均 {0}，之前 3 个月 {1}", "Commit rhythm is rising: {0} per month over the last 3 months vs. {1} over the previous 3 months"],
  "提交节奏在下降": ["提交节奏在下降", "commit rhythm is declining"],
  "提交节奏在下降：近 3 个月月均 {0}，之前 3 个月 {1}": ["提交节奏在下降：近 3 个月月均 {0}，之前 3 个月 {1}", "Commit rhythm is declining: {0} per month over the last 3 months vs. {1} over the previous 3 months"],
  "统计对象": ["统计对象", "Counting objects"],
  "网络连接失败：内网地址可能需要在设置里配置代理": ["网络连接失败：内网地址可能需要在设置里配置代理", "Network connection failed: internal addresses may require a proxy in settings"],
  "文件路径不合法": ["文件路径不合法", "Invalid file path"],
  "无法识别：请输入 https 地址、owner/repo，或本地仓库的绝对路径": ["无法识别：请输入 https 地址、owner/repo，或本地仓库的绝对路径", "Unrecognized input: enter an https URL, owner/repo, or the absolute path to a local repository"],
  "下载对象": ["下载对象", "Receiving objects"],
  "压缩对象": ["压缩对象", "Compressing objects"],
  "一年": ["一年", "1 year"],
  "已取消": ["已取消", "Cancelled"],
  "增幅超过 20%": ["增幅超过 20%", "Up more than 20%"],
  "找不到这个目录": ["找不到这个目录", "That directory was not found"],
  "这个目录不是 git 仓库": ["这个目录不是 git 仓库", "This directory is not a git repository"],
  "只接受本机页面的请求": ["只接受本机页面的请求", "Only requests from this page are accepted"],
  "主机名不合法": ["主机名不合法", "Invalid host name"],
  "最后一次提交在 {0}，分析窗口改为以它为终点": ["最后一次提交在 {0}，分析窗口改为以它为终点", "Last commit: {0}. The analysis window now ends at that commit."],
  "git 启动失败": ["git 启动失败", "Failed to start git"],
  "git 输出过大": ["git 输出过大", "git produced too much output"],
  "git 执行超时": ["git 执行超时", "git timed out"],
  "git 执行失败": ["git 执行失败", "git failed"],
  "HEAD 中没有这个目录（可能已删除或改名）": ["HEAD 中没有这个目录（可能已删除或改名）", "This directory is not in HEAD (it may have been deleted or renamed)"],
  "skill 原话：No files appear in both lists — good sign.": ["skill 原话：No files appear in both lists — good sign.", "From the skill: No files appear in both lists — good sign."],
};

/** The language of the request being served; each request runs in its own context. */
const store = new AsyncLocalStorage();

/**
 * Run a handler in a language.
 * @param {string | undefined} l 'en' or 'zh'; anything else falls back to Chinese.
 * @param {() => void} fn
 * @returns {void}
 */
export function withLang(l, fn) {
  store.run(l === 'en' ? 'en' : 'zh', fn);
}

/**
 * The language of the running request.
 * @returns {'en' | 'zh'}
 */
export function getLang() {
  return store.getStore() === 'en' ? 'en' : 'zh';
}

/**
 * Fill the placeholders in one pass, so a value that looks like one is left alone.
 * @param {string} template
 * @param {unknown[]} args
 * @returns {string}
 */
function fill(template, args) {
  return template.replace(/\{(\d+)\}/g, (whole, i) => (Number(i) < args.length ? String(args[Number(i)]) : whole));
}

/**
 * The message for the language of the running request.
 * @param {string} key Chinese text, or a template using {0}, {1} placeholders.
 * @param {...unknown} args Values for the placeholders.
 * @returns {string}
 */
export function msg(key, ...args) {
  const e = M[key];
  return fill(e ? e[getLang() === 'en' ? 1 : 0] : key, args);
}

/**
 * The message for a given language, whatever the running one is.
 * @param {'en' | 'zh'} l
 * @param {string} key
 * @param {...unknown} args
 * @returns {string}
 */
export function msgIn(l, key, ...args) {
  const e = M[key];
  return fill(e ? e[l === 'en' ? 1 : 0] : key, args);
}

/**
 * The message in both languages, for text that outlives the request that asked for it.
 * @param {string} key
 * @param {...unknown} args
 * @returns {{ zh: string, en: string }}
 */
export function msgBoth(key, ...args) {
  const e = M[key];
  return { zh: fill(e ? e[0] : key, args), en: fill(e ? e[1] : key, args) };
}

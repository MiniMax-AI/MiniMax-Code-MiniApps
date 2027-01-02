/* 万能提醒 — Mini App 客户端（原生 JS，无第三方依赖） */
(() => {
  'use strict';

  // ---------- 常量 ----------
  // 批次 C26：界面语言（en 默认；zh 可选）。用户选择存 localStorage + 服务端 settings.uiLang（供 MCP 引导模板语言用）
  const UI_LANG_KEY = 'wn_ui_lang';
  function readStoredUiLang() {
    try {
      const v = localStorage.getItem(UI_LANG_KEY);
      return v === 'zh' || v === 'en' ? v : '';
    } catch {
      return '';
    }
  }
  let UI_LANG = readStoredUiLang() || 'en';
  function T(zh, en) {
    return UI_LANG === 'zh' ? zh : en === undefined ? zh : en;
  }
  function applyUiLangToDocument() {
    document.documentElement.lang = UI_LANG === 'zh' ? 'zh-CN' : 'en';
    document.title = T('万能提醒', 'Wanneng Reminder');
  }
  function setUiLang(lang) {
    const next = lang === 'zh' ? 'zh' : 'en';
    if (next === UI_LANG) return;
    UI_LANG = next;
    try {
      localStorage.setItem(UI_LANG_KEY, UI_LANG);
    } catch {
      /* ignore */
    }
    applyUiLangToDocument();
    renderApp();
    // 同步到服务端 settings.uiLang（失败静默；供 MCP 判断该给中文还是英文模板）
    api('/api/settings', { method: 'PUT', body: { uiLang: UI_LANG } }).catch(() => {});
  }
  const STATUTORY = ['元旦', '春节', '清明节', '劳动节', '端午节', '中秋节', '国庆节'];
  const DOC_PRESETS = ['身份证', '护照', '港澳通行证', '台湾通行证', '驾照', '行驶证', '居住证', '签证', '保险单', '其他'];
  const GEN_PRESETS = ['年检', '续保', '会员到期', '合同', '考试', '还款', '其他'];
  // 记录 #2 分类方案 A：健康提醒使用独立分类集合（预设就这七个）；倒计时复用常规分类
  const HEALTH_PRESETS = ['喝水', '久坐', '跑步', '睡眠', '护眼', '冥想', '其他'];
  // 批次 C29：内置分类的英文显示名（键是中文存储值；只影响显示，不改变存储值）
  const CATEGORY_LABELS_EN = {
    身份证: 'ID Card',
    护照: 'Passport',
    港澳通行证: 'HK/Macao Travel Permit',
    台湾通行证: 'Taiwan Travel Permit',
    驾照: "Driver's License",
    行驶证: 'Vehicle Registration',
    居住证: 'Residence Permit',
    签证: 'Visa',
    保险单: 'Insurance Policy',
    年检: 'Annual Inspection',
    续保: 'Insurance Renewal',
    会员到期: 'Membership Expiry',
    合同: 'Contract',
    考试: 'Exam',
    还款: 'Repayment',
    喝水: 'Drink Water',
    久坐: 'Stand Up',
    跑步: 'Running',
    睡眠: 'Sleep',
    护眼: 'Eye Care',
    冥想: 'Meditation',
    其他: 'Other',
  };
  const REMINDER_TYPES = ['general', 'document', 'health', 'countdown'];
  const TYPE_LABELS = { general: '常规', document: '证件', health: '健康', countdown: '倒计时' };
  // 批次 C26：英文标签（键与 TYPE_LABELS 一致；只影响显示，不改变存储值）
  const TYPE_LABELS_EN = { general: 'General', document: 'Documents', health: 'Health', countdown: 'Countdown' };
  const typeLabel = (type) => T(TYPE_LABELS[type] || '常规', TYPE_LABELS_EN[type] || 'General');
  const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const isValidTimeStr = (v) => typeof v === 'string' && TIME_HHMM_RE.test(v.trim());
  const POLICY_LABELS = { none: '不调整', advance: '提前到节前最近工作日', delay: '顺延到节后最近工作日' };
  const POLICY_LABELS_EN = { none: 'None', advance: 'Move earlier to the previous workday', delay: 'Move later to the next workday' };
  const POLICY_SHORT = { none: '不调整', advance: '提前', delay: '顺延' };
  const POLICY_SHORT_EN = { none: 'None', advance: 'Advance', delay: 'Delay' };
  const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const WEEKDAY_NAMES_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function weekdayName(d) {
    return T(WEEKDAY_NAMES[d] || '', WEEKDAY_NAMES_EN[d] || '');
  }
  // 批次 C24：设置页「周末」勾选的显示顺序 周一..周日；值沿用 Date.getDay()（0 = 周日）
  const WEEKEND_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
  const DEFAULT_WEEKEND_DAYS = [0, 6];
  const SINGLE_POLICY_LABELS = {
    none: '不调整',
    advance: '提前到最近工作日',
    delay: '顺延到最近工作日',
    advanceWeekday: '提前到最近星期的同天',
    delayWeekday: '顺延到最近星期的同天',
  };
  const SINGLE_POLICY_LABELS_EN = {
    none: 'None',
    advance: 'Move earlier to the nearest workday',
    delay: 'Move later to the nearest workday',
    advanceWeekday: 'Move earlier to the same weekday',
    delayWeekday: 'Move later to the same weekday',
  };
  const WEEKEND_POLICY_VALUES = ['none', 'advance', 'delay'];
  const HOLIDAY_POLICY_VALUES = ['none', 'advance', 'delay', 'advanceWeekday', 'delayWeekday'];
  const DUE_CYCLE_UNITS = ['week', 'month', 'quarter', 'halfYear', 'year'];
  const DUE_CYCLE_DAY_UNITS = ['month', 'quarter', 'halfYear', 'year'];
  const DUE_CYCLE_DAY_CAPS = { month: 28, quarter: 90, halfYear: 181, year: 365 };
  const CYCLE_UNIT_LABELS = { week: '每周', month: '每月', quarter: '每季度', halfYear: '每半年', year: '每年' };
  const CYCLE_UNIT_LABELS_EN = { week: 'Weekly', month: 'Monthly', quarter: 'Quarterly', halfYear: 'Half-yearly', year: 'Yearly' };
  const PHOTO_LABELS = ['正面', '背面', '其他'];
  const PHOTO_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'];
  const MAX_PHOTO = 8 * 1024 * 1024;
  const MAX_DATA_FILE = 5 * 1024 * 1024;
  const DATA_FILE_EXTS = ['xlsx', 'csv', 'json'];
  const TABS = ['overview', 'docs', 'general', 'health', 'countdown', 'holidays', 'settings'];
  // 记录 #14：备注模板语法提示（备注编辑框旁与预览结果区共用同一段文案）
  // 批次 C20：改成独立提示块（带浅底色/边框），不再是很容易被忽略的 .hint 一行小字
  const NOTE_SYNTAX_HINT =
    '<div class="note-syntax-hint">备注语法：[列名] 取本行值（如 [pension]）；算式必须写在 { } 里才会计算，如 {[pension] + [medical] - [subsidy]}，不写花括号只会原样输出；可用 + - * / ( ) 与 四舍五入(x, n)、向上取整(x)、向下取整(x)，乘号写 *。</div>';
  // 批次 C26：英文版提示块（与中文同一结构）；显示处用 noteSyntaxHint() 按当前语言取
  const NOTE_SYNTAX_HINT_EN =
    '<div class="note-syntax-hint">Note syntax: [column] reads the value from the current row (e.g. [pension]); a formula must be wrapped in { } to be calculated, e.g. {[pension] + [medical] - [subsidy]} — without the braces it is printed as-is; you can use + - * / ( ) and round(x, n), ceil(x), floor(x), with * for multiplication.</div>';
  function noteSyntaxHint() {
    return T(NOTE_SYNTAX_HINT, NOTE_SYNTAX_HINT_EN);
  }

  const ICON = (d) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICONS = {
    shield: ICON('<path d="M12 3l7 3v5c0 4.4-2.9 7.4-7 9-4.1-1.6-7-4.6-7-9V6z"/><path d="M9 12l2 2 4-4"/>'),
    grid: ICON('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>'),
    card: ICON('<rect x="2.5" y="5" width="19" height="14" rx="2"/><circle cx="8.5" cy="11" r="1.8"/><path d="M5.6 16c.6-1.5 1.7-2.2 2.9-2.2s2.3.7 2.9 2.2M14.5 10h4M14.5 13.5h4"/>'),
    bell: ICON('<path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 004 0"/>'),
    calendar: ICON('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
    gear: ICON('<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.2M12 19v2.2M2.8 12h2.2M19 12h2.2M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6"/>'),
    lock: ICON('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>'),
    plus: ICON('<path d="M12 5v14M5 12h14"/>'),
    play: ICON('<path d="M7 5l12 7-12 7z"/>'),
    x: ICON('<path d="M6 6l12 12M18 6L6 18"/>'),
    alert: ICON('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>'),
    info: ICON('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.5"/>'),
    copy: ICON('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 16V5a2 2 0 012-2h8"/>'),
    heart: ICON('<path d="M12 20s-7-4.2-7-9.5A3.9 3.9 0 0112 8a3.9 3.9 0 017 2.5C19 15.8 12 20 12 20z"/>'),
    hourglass: ICON('<path d="M7 3h10M7 21h10M8 3c0 4.5 4 5.5 4 9s-4 4.5-4 9M16 3c0 4.5-4 5.5-4 9s4 4.5 4 9"/>'),
  };

  // ---------- 小工具 ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad2 = (n) => String(n).padStart(2, '0');

  // ---------- 批次 C27：服务端中文报错 → 英文（仅英文界面用；未命中则原样返回中文，不崩） ----------
  // 静态中文原文 → 英文（与 server.mjs 里 new HttpError(status, '…') 的静态串逐条对应）
  const SERVER_ERROR_EN = {
    '请求内容过大': 'Request body is too large',
    '请求体不是有效的 JSON': 'Request body is not valid JSON',
    '分类列表无效：每项 1–30 字，最多 50 个': 'Invalid category list: each entry must be 1–30 characters, at most 50 entries',
    '周末设置无效：星期取值需为 0–6 的整数（0=周日…6=周六）': 'Invalid weekend setting: weekday must be an integer 0–6 (0 = Sunday … 6 = Saturday)',
    '周末不能选满 7 天，至少保留 1 个工作日': 'The weekend cannot cover all 7 days; at least 1 workday must remain',
    '界面语言无效（仅支持 en / zh）': 'Invalid interface language (only en / zh are supported)',
    '缺少有效的提醒类型': 'Missing or invalid reminder type',
    '请填写名称': 'Please enter a name',
    '名称不能超过 80 个字': 'The name cannot exceed 80 characters',
    '起始行需为 ≥1 的整数': 'The start row must be an integer ≥ 1',
    '请选择有效的到期日': 'Please choose a valid due date',
    '至少需要一条提醒规则': 'At least one reminder rule is required',
    '提醒规则最多 16 条': 'At most 16 reminder rules are allowed',
    '健康提醒必须提供 cadence（提醒节奏）': 'Health reminders require cadence (the reminder rhythm)',
    '仅支持 xlsx / csv / json 数据文件': 'Only xlsx / csv / json data files are supported',
    '文件内容为空': 'The file content is empty',
    '数据文件不能超过 5MB': 'The data file cannot exceed 5MB',
    'Webhook 地址格式无效': 'Invalid webhook URL format',
    'Webhook 地址必须是 https 链接': 'The webhook URL must be an https link',
    '请填写飞书群机器人 Webhook 地址（open.feishu.cn 开头）': 'Please enter the Feishu group bot webhook URL (starting with open.feishu.cn)',
    '不像飞书群机器人 Webhook 地址，请检查是否复制完整': 'This does not look like a Feishu group bot webhook URL. Please check that you copied it in full',
    '部署模式无效（需为 cloud 或 local）': 'Invalid deployment mode (must be cloud or local)',
    '未找到资源': 'Resource not found',
    '年份超出范围': 'Year is out of range',
    '节假日名称过长': 'The holiday name is too long',
    '确认时至少需要填写一条节假日': 'At least one holiday is required when confirming',
    '提醒不存在': 'Reminder not found',
    '请填写本机数据文件路径': 'Please enter the local data file path',
    '不支持的数据文件格式（仅支持 xlsx / csv / json）': 'Unsupported data file format (only xlsx / csv / json are supported)',
    '数据源读取失败：文件不存在': 'Failed to read the data source: file not found',
    '目标目录已有数据，无法复制。请换一个空目录，或取消勾选「把当前数据复制到新目录」只切换目录': 'The target folder already contains data, so it cannot be copied into. Please choose an empty folder, or uncheck "copy current data to the new folder" to only switch the folder',
    '每条提醒最多保存 12 张照片': 'At most 12 photos can be saved per reminder',
    '仅支持 JPG / PNG / WebP / GIF / BMP 图片': 'Only JPG / PNG / WebP / GIF / BMP images are supported',
    '图片内容为空': 'The image content is empty',
    '单张照片不能超过 8 MB': 'A single photo cannot exceed 8 MB',
    '图片数据无效': 'Invalid image data',
    '照片不存在': 'Photo not found',
    '照片文件不存在': 'The photo file does not exist',
    '照片解密失败（密钥可能不匹配）': 'Failed to decrypt the photo (the key may not match)',
    '仅常规提醒支持数据表格': 'Only general reminders support data tables',
    '尚未上传数据文件': 'No data file has been uploaded yet',
    '只有 xlsx 文件可以选择工作表': 'Only xlsx files allow choosing a worksheet',
    '工作表不存在': 'Worksheet not found',
    '数据文件解析失败：数据文件无法读取或解密': 'Failed to parse the data file: the data file cannot be read or decrypted',
    '默认发送时刻格式无效（HH:mm）': 'Invalid default send time format (HH:mm)',
    '默认避让策略无效': 'Invalid default adjustment policy',
    '默认周末避让无效': 'Invalid default weekend adjustment',
    '默认法定节假日避让无效': 'Invalid default public holiday adjustment',
    '年度提醒时刻格式无效（HH:mm）': 'Invalid annual reminder time format (HH:mm)',
    '年度提醒日期格式无效': 'Invalid annual reminder date format',
    '跨天补发天数无效（0–7）': 'Invalid cross-day catch-up days (0–7)',
    '每周健康汇总设置无效': 'Invalid weekly health summary setting',
    '汇总开关需为 true 或 false': 'The summary switch must be true or false',
    '汇总星期需为 0–6 的整数': 'The summary weekday must be an integer 0–6',
    '汇总时刻格式应为 HH:MM': 'The summary time must use the HH:MM format',
    '部署设置无效': 'Invalid deployment setting',
    '当前数据目录由环境变量或运行环境指定，界面无法修改；请修改 WANNENG_DATA_DIR 或移除该环境变量后再试': 'The current data directory is set by an environment variable or the runtime and cannot be changed here; change WANNENG_DATA_DIR or remove that environment variable and try again',
    '目录不存在，请先在电脑上创建这个文件夹': 'The folder does not exist; please create it on this computer first',
    '目标路径不是文件夹': 'The target path is not a folder',
    '该目录不可写，请换一个目录': 'This folder is not writable; please choose another one',
    '新目录与当前数据目录相同，无需更改': 'The new folder is the same as the current data folder; no change needed',
    '分类类型无效': 'Invalid category type',
    '分类名称不能为空': 'The category name cannot be empty',
    '新分类名不能超过 30 个字': 'The new category name cannot exceed 30 characters',
    '分类不存在': 'Category not found',
    '新分类名与原分类相同': 'The new category name is the same as the original one',
    '「未分类」不可删除': 'The "Uncategorized" category cannot be deleted',
    '签名密钥过长': 'The signing key is too long',
    '没有可保存的飞书配置': 'There is no Feishu configuration to save',
    '请先保存飞书 Webhook 地址': 'Please save the Feishu webhook URL first',
    '飞书配置解密失败（密钥可能已更换），请重新保存配置': 'Failed to decrypt the Feishu configuration (the key may have changed); please save the configuration again',
    '未找到 Node.js 运行时，无法执行发送器': 'The Node.js runtime was not found, so the sender cannot run',
    '发送记录不存在': 'Delivery record not found',
    '周期规则设置无效': 'Invalid cycle rule setting',
    '缺少健康提醒 ID': 'Missing health reminder ID',
    '该提醒不是健康提醒，不能打卡': 'This reminder is not a health reminder and cannot be checked in',
    '打卡次数需为 1–99 的整数': 'The check-in count must be an integer between 1 and 99',
    '接口不存在': 'Endpoint not found',
    '参数 type 无效：只能是 general、document、health 或 countdown': 'Invalid parameter type: must be general, document, health or countdown',
    '参数 status 无效：只能是 active、archived 或 all': 'Invalid parameter status: must be active, archived or all',
    'dueDate 需为 YYYY-MM-DD 格式的日期': 'dueDate must be a date in YYYY-MM-DD format',
    '只能给健康提醒打卡': 'Only health reminders can be checked in',
    '请填写本机图片文件的完整路径（filePath）；如果图片不在本机或读不到，请改用 dataBase64 上传': 'Please enter the full path of the image file on this computer (filePath); if the image is not on this computer or cannot be read, upload it with dataBase64 instead',
    '请提供本机图片文件路径 filePath，或图片 base64（dataBase64）': 'Please provide the local image path filePath, or the image as base64 (dataBase64)',
    '图片内容不是有效的 base64': 'The image content is not valid base64',
    '参数 items 为空': 'Parameter items is empty',
    '单次最多创建 200 条提醒': 'At most 200 reminders can be created in one call',
    '参数 year 必须是整数年份，如 2026': 'Parameter year must be an integer year, e.g. 2026',
    '参数 year 必填，且必须是整数年份，如 2026': 'Parameter year is required and must be an integer year, e.g. 2026',
    '参数 id 必填（提醒 id 可从 list_reminders 获取）': 'Parameter id is required (reminder ids are available from list_reminders)',
    '参数需为一个对象': 'The parameter must be an object',
    '至少提供一个要修改的字段：mode / host / user / sshPort / localPort / remotePort': 'Provide at least one field to update: mode / host / user / sshPort / localPort / remotePort',
    '缺少或无效的访问令牌': 'Missing or invalid access token',
    '不支持的请求方法': 'Unsupported request method',
    // 下面几条不是 HttpError 静态串（三元分支 / err?.message 兜底 / 非 HttpError 的 error 字面量），一并覆盖
    '服务器内部错误': 'Internal server error',
    '该健康提醒没有可撤销的打卡记录': 'This health reminder has no check-in record to undo',
    '数据目录路径无效': 'Invalid data folder path',
    '测试发送失败': 'Test send failed',
    '未知错误': 'unknown error',
    '无效请求': 'Invalid request',
    '无效请求：缺少 method': 'Invalid request: missing method',
    '解析错误': 'Parse error',
  };
  // 动态消息里的中文 label（server.mjs 的 parseDeployPort / cleanRemoteText 传入的标签）
  const SERVER_ERROR_LABELS = {
    '云端主机': 'Cloud host',
    'SSH 用户': 'SSH user',
    'SSH 端口': 'SSH port',
    '本地端口': 'Local port',
    '远端端口': 'Remote port',
  };
  // 内嵌的 err.message / result.error 先查字典，查不到就原样保留（多半是系统英文串）
  function translateServerErrorInner(value) {
    const s = String(value == null ? '' : value);
    return Object.prototype.hasOwnProperty.call(SERVER_ERROR_EN, s) ? SERVER_ERROR_EN[s] : s;
  }
  function serverErrorLabel(zh) {
    return SERVER_ERROR_LABELS[zh] || zh;
  }
  // 动态消息：正则 + 回调（m[0] 整个匹配，m[1..] 捕获组）
  const SERVER_ERROR_PATTERNS = [
    [/^缺少参数：(.+)$/, (m) => `Missing parameter: ${m[1]}`],
    [/^(.+)需为 1–65535 的整数$/, (m) => `${serverErrorLabel(m[1])} must be an integer between 1 and 65535`],
    [/^(.+)需为文本$/, (m) => `${serverErrorLabel(m[1])} must be text`],
    [/^(.+)最多 (\d+) 个字符$/, (m) => `${serverErrorLabel(m[1])} can contain at most ${m[2]} characters`],
    [/^第 (\d+) 条提醒规则的提前天数无效（0–3650）$/, (m) => `Reminder rule #${m[1]}: invalid days before (0–3650)`],
    [/^第 (\d+) 条提醒规则的发送时刻无效（HH:mm）$/, (m) => `Reminder rule #${m[1]}: invalid reminder time (HH:mm)`],
    [/^第 (\d+) 条提醒规则的间隔天数无效（1–365）$/, (m) => `Reminder rule #${m[1]}: invalid interval days (1–365)`],
    [/^第 (\d+) 条提醒规则提前天数超过本周期上限（最多 (\d+) 天）$/, (m) => `Reminder rule #${m[1]}: days before exceeds the limit of this cycle (at most ${m[2]} days)`],
    [/^第 (\d+) 条节假日缺少名称$/, (m) => `Holiday #${m[1]} is missing a name`],
    [/^「(.+)」的起止日期不完整或格式无效$/, (m) => `"${m[1]}": start and end dates are incomplete or have an invalid format`],
    [/^「(.+)」的日期必须在 (\d+) 年内$/, (m) => `"${m[1]}": dates must fall within ${m[2]}`],
    [/^「(.+)」的结束日期不能早于开始日期$/, (m) => `"${m[1]}": the end date cannot be earlier than the start date`],
    [/^调休上班日「(.+)」格式无效$/, (m) => `Make-up workday "${m[1]}" has an invalid format`],
    [/^调休上班日 (.+) 不在 (\d+) 年内$/, (m) => `Make-up workday ${m[1]} is not within ${m[2]}`],
    [/^目标次数 (\d+) 超过可用日 (\d+)（请增加每周提醒天数或降低目标次数）$/, (m) => `Target count ${m[1]} exceeds the available days ${m[2]} (add more reminder days per week or lower the target count)`],
    [/^起始行需为 1–(\d+) 的整数$/, (m) => `The start row must be an integer between 1 and ${m[1]}`],
    [/^年度提醒日期「(.+)」格式无效（MM-DD）$/, (m) => `Annual reminder date "${m[1]}" has an invalid format (MM-DD)`],
    [/^周期规则设置无效：第 (\d+) 天需在 1–(\d+) 之间$/, (m) => `Invalid cycle rule setting: day ${m[1]} must be between 1 and ${m[2]}`],
    // 带中文尾注的三条（图片上传提示）要排在通用「文件不存在：…」「文件无法读取：…」之前
    [/^文件不存在：(.+)（若图片不在本服务所在电脑上，请改用 dataBase64 上传）$/, (m) => `File not found: ${m[1]} (if the image is not on the computer running this service, upload it with dataBase64 instead)`],
    [/^不是文件：(.+)（请传图片文件本身的路径，或改用 dataBase64 上传）$/, (m) => `Not a file: ${m[1]} (pass the path of the image file itself, or upload it with dataBase64 instead)`],
    [/^文件无法读取：(.+)（请检查路径与权限，或改用 dataBase64 上传）$/, (m) => `Cannot read file: ${translateServerErrorInner(m[1])} (please check the path and permissions, or upload it with dataBase64 instead)`],
    [/^健康提醒不存在：(.+)$/, (m) => `Health reminder not found: ${m[1]}`],
    [/^打卡记录不存在：(.+)$/, (m) => `Check-in record not found: ${m[1]}`],
    [/^提醒不存在：(.+)$/, (m) => `Reminder not found: ${m[1]}`],
    [/^照片不存在：(.+)$/, (m) => `Photo not found: ${m[1]}`],
    [/^文件不存在：(.+)$/, (m) => `File not found: ${m[1]}`],
    [/^文件无法读取：(.+)$/, (m) => `Cannot read file: ${translateServerErrorInner(m[1])}`],
    [/^数据源读取失败：(.+)$/, (m) => `Failed to read the data source: ${translateServerErrorInner(m[1])}`],
    [/^复制数据失败：(.+)$/, (m) => `Failed to copy data: ${translateServerErrorInner(m[1])}`],
    [/^数据文件解析失败：(.+)$/, (m) => `Failed to parse the data file: ${translateServerErrorInner(m[1])}`],
    [/^恢复默认数据目录失败：(.+)$/, (m) => `Failed to restore the default data folder: ${translateServerErrorInner(m[1])}`],
    [/^保存数据目录设置失败：(.+)$/, (m) => `Failed to save the data folder setting: ${translateServerErrorInner(m[1])}`],
    [/^安装计划任务失败：(.+)$/, (m) => `Failed to install the scheduled task: ${translateServerErrorInner(m[1])}`],
    [/^卸载计划任务失败：(.+)$/, (m) => `Failed to uninstall the scheduled task: ${translateServerErrorInner(m[1])}`],
    [/^发送器执行失败：(.+)$/, (m) => `Failed to run the sender: ${m[1]}`],
    [/^工具执行失败：(.+)$/, (m) => `Tool execution failed: ${m[1]}`],
    [/^内部错误：(.+)$/, (m) => `Internal error: ${m[1]}`],
  ];
  function translateServerError(msg) {
    const s = String(msg == null ? '' : msg);
    if (!s || UI_LANG === 'zh') return s;
    if (Object.prototype.hasOwnProperty.call(SERVER_ERROR_EN, s)) return SERVER_ERROR_EN[s];
    for (const [re, rep] of SERVER_ERROR_PATTERNS) {
      if (re.test(s)) return typeof rep === 'function' ? s.replace(re, (...a) => rep(a)) : s.replace(re, rep);
    }
    return s;
  }

  async function api(path, opts = {}) {
    let res;
    try {
      res = await fetch(path, {
        method: opts.method || 'GET',
        headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        cache: 'no-store',
      });
    } catch {
      throw new Error(T('无法连接本地服务，请刷新或重新打开页面', 'Cannot reach the local service. Please refresh or reopen the page.'));
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      if (res.status === 401) throw new Error(T('访问凭据已失效，请刷新或重新打开万能提醒', 'Your access has expired. Please refresh or reopen Wanneng Reminder.'));
      const raw = data && data.error ? String(data.error) : '';
      throw new Error(raw ? T(raw, translateServerError(raw)) : T(`请求失败（${res.status}）`, `Request failed (${res.status})`));
    }
    return data;
  }

  function fmtDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function fmtSize(n) {
    if (n === null || n === undefined) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  function ruleText(r) {
    const base = r.daysBefore === 0 ? T('到期当天', 'On the due date') : T(`提前 ${r.daysBefore} 天`, `${r.daysBefore} ${r.daysBefore === 1 ? 'day' : 'days'} before`);
    const freq =
      r.repeat === 'daily'
        ? T('起每天', ', then daily')
        : r.repeat === 'interval'
          ? T(`起每 ${r.intervalDays || 1} 天`, `, then every ${r.intervalDays || 1} ${(r.intervalDays || 1) === 1 ? 'day' : 'days'}`)
          : '';
    return `${base}${freq} · ${r.time}`;
  }

  // ---------- 健康提醒文案（记录 #2 / #4：cadence + quota 摘要） ----------
  function healthCadenceOf(r) {
    const cad = (r && r.cadence) || {};
    const mode = cad.mode === 'weeklyQuota' ? 'weeklyQuota' : 'interval';
    const everyNum = Number(cad.everyMinutes);
    const everyMinutes = Number.isInteger(everyNum) && everyNum >= 1 ? everyNum : 60;
    const startTime = isValidTimeStr(cad.startTime) ? cad.startTime : '09:00';
    const endTime = isValidTimeStr(cad.endTime) ? cad.endTime : '21:00';
    const time = isValidTimeStr(cad.time) ? cad.time : '09:00';
    const rawWd = Array.isArray(cad.weekDays)
      ? cad.weekDays.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
      : [];
    const set = new Set(rawWd.length ? rawWd : [0, 1, 2, 3, 4, 5, 6]);
    return { mode, everyMinutes, startTime, endTime, time, weekDays: Array.from(set) };
  }

  function healthWeekDaysText(weekDays) {
    const set = new Set(Array.isArray(weekDays) ? weekDays : []);
    if (!set.size || set.size >= 7) return T('每天', 'Every day');
    const order = [1, 2, 3, 4, 5, 6, 0];
    const days = order.filter((d) => set.has(d));
    return T(`每${days.map((d) => WEEKDAY_NAMES[d]).join('、')}`, `Every ${days.map((d) => WEEKDAY_NAMES_EN[d]).join(', ')}`);
  }

  function healthCadenceLine(r) {
    const c = healthCadenceOf(r);
    const day = healthWeekDaysText(c.weekDays);
    if (c.mode === 'weeklyQuota') return `${day} ${c.time}`;
    return T(
      `${day} ${c.startTime}–${c.endTime} 每 ${c.everyMinutes} 分钟`,
      `${day} ${c.startTime}–${c.endTime} every ${c.everyMinutes} ${c.everyMinutes === 1 ? 'minute' : 'minutes'}`,
    );
  }

  function healthQuotaLine(r) {
    const q = (r && r.quota) || {};
    const period = q.period === 'week' ? 'week' : 'day';
    const t = Number(q.target);
    const target = Number.isInteger(t) && t >= 1 ? t : 1;
    return T(
      `${period === 'week' ? '每周' : '每日'}目标 ${target} 次`,
      `Goal: ${target} ${target === 1 ? 'time' : 'times'} per ${period === 'week' ? 'week' : 'day'}`,
    );
  }

  function healthSummaryLine(r) {
    return `${healthCadenceLine(r)} · ${healthQuotaLine(r)}`;
  }

  // 长期有效（无到期日）时提醒规则不生效（编辑弹窗里已置灰）→ 不列出规则，避免误导
  function ruleLine(r) {
    if (r.type === 'health') return healthSummaryLine(r);
    if (r.longTerm) return '—';
    return (r.rules || []).map(ruleText).join(' · ') || T('未设置', 'Not set');
  }

  // 与 engine.dueCycleLabel 同逻辑同文案（客户端无 engine 模块）
  function cycleLabel(cycle) {
    if (!cycle || typeof cycle !== 'object') return '';
    if (cycle.mode === 'day') {
      const prefix = { month: '每月', quarter: '每季度', halfYear: '每半年', year: '每年' }[cycle.unit];
      const prefixEn = { month: 'Monthly', quarter: 'Quarterly', halfYear: 'Half-yearly', year: 'Yearly' }[cycle.unit];
      return prefix ? T(`${prefix}第${Number(cycle.day)}天`, `${prefixEn} · day ${Number(cycle.day)}`) : '';
    }
    const wd = WEEKDAY_NAMES[Number(cycle.weekday)] || '';
    const wdEn = WEEKDAY_NAMES_EN[Number(cycle.weekday)] || '';
    const nth = Number(cycle.nth) || 1;
    const mi = Number(cycle.monthInPeriod) || 1;
    if (cycle.unit === 'week') return T(`每${wd}`, `Every ${wdEn}`);
    if (cycle.unit === 'month') return T(`每月第${nth}个${wd}`, `Every month: ${wdEn} #${nth}`);
    if (cycle.unit === 'quarter') return T(`每季度第${mi}个月的第${nth}个${wd}`, `Every quarter: month ${mi}, ${wdEn} #${nth}`);
    if (cycle.unit === 'halfYear') return T(`每半年第${mi}个月的第${nth}个${wd}`, `Every half-year: month ${mi}, ${wdEn} #${nth}`);
    if (cycle.unit === 'year') return T(`每年${mi}月的第${nth}个${wd}`, `Every year: month ${mi}, ${wdEn} #${nth}`);
    return '';
  }

  function generalPolicyText(r) {
    if (!r || r.type !== 'general') return '';
    const parts = [];
    if (r.weekendPolicy && r.weekendPolicy !== 'inherit') {
      parts.push(
        T(
          `周末 ${SINGLE_POLICY_LABELS[r.weekendPolicy] || r.weekendPolicy}`,
          `Weekend: ${SINGLE_POLICY_LABELS_EN[r.weekendPolicy] || r.weekendPolicy}`,
        ),
      );
    }
    if (r.holidayPolicy && r.holidayPolicy !== 'inherit') {
      parts.push(
        T(
          `法定节假日 ${SINGLE_POLICY_LABELS[r.holidayPolicy] || r.holidayPolicy}`,
          `Public holidays: ${SINGLE_POLICY_LABELS_EN[r.holidayPolicy] || r.holidayPolicy}`,
        ),
      );
    }
    if (r.pointPolicy === 'advance') parts.push(T('提醒点提前', 'Reminder time moved earlier'));
    return parts.length ? T(`避让：${parts.join(' · ')}`, `Adjustment: ${parts.join(' · ')}`) : '';
  }

  function statusInfo(r) {
    if (r.status === 'archived') return { text: T('已归档', 'Archived'), cls: '' };
    if (r.type === 'health') return { text: T('进行中', 'Active'), cls: 'badge-accent' };
    if (r.longTerm) return { text: T('长期有效', 'No expiry'), cls: '' };
    if (r.daysLeft === null || r.daysLeft === undefined) return { text: '', cls: '' };
    const n = r.daysLeft;
    if (n < 0) return { text: T(`已过期 ${-n} 天`, `${-n} ${-n === 1 ? 'day' : 'days'} overdue`), cls: 'badge-danger' };
    if (n === 0) return { text: T('今天到期', 'Due today'), cls: 'badge-danger' };
    if (n <= 7) return { text: T(`剩 ${n} 天`, `${n} ${n === 1 ? 'day' : 'days'} left`), cls: 'badge-danger' };
    if (n <= 30) return { text: T(`剩 ${n} 天`, `${n} ${n === 1 ? 'day' : 'days'} left`), cls: 'badge-warning' };
    return { text: T(`剩 ${n} 天`, `${n} ${n === 1 ? 'day' : 'days'} left`), cls: 'badge-success' };
  }

  // ---------- 视图状态（仅视图偏好，不含业务数据） ----------
  const VIEW_KEY = 'wn.view.v1';
  function loadSavedView() {
    try {
      return JSON.parse(localStorage.getItem(VIEW_KEY) || '{}') || {};
    } catch {
      return {};
    }
  }
  const savedView = loadSavedView();
  // 批次 C14：总览页「数据默认保存在……」一次性轻提示，点「不再提示」后记在这里
  const DATADIR_HINT_KEY = 'wn.datadirHint.v1';
  function readDatadirHintDismissed() {
    try {
      return localStorage.getItem(DATADIR_HINT_KEY) === '1';
    } catch {
      return false;
    }
  }
  const state = {
    tab: TABS.includes(savedView.tab) ? savedView.tab : 'overview',
    filters: Object.assign(
      {
        docQuery: '',
        docCategory: 'all',
        docShowArchived: false,
        genQuery: '',
        genCategory: 'all',
        genShowArchived: false,
        healthQuery: '',
        healthCategory: 'all',
        healthShowArchived: false,
        cdQuery: '',
        cdCategory: 'all',
        cdShowArchived: false,
      },
      savedView.filters || {},
    ),
    holidayYear: Number.isInteger(savedView.holidayYear) ? savedView.holidayYear : null,
    // 记录 #1：历史年份折叠区是否展开（默认收起；选中历史年份时渲染层强制展开）
    holidayHistoryOpen: savedView.holidayHistoryOpen === true,
    data: null,
    loading: true,
    error: null,
    holidayDrafts: {},
    // 批次 C25：节假日配置库（GET /api/holiday-presets），未加载/失败时为 null
    holidayPresets: null,
    healthProgress: { day: {}, week: {}, loaded: false },
    remoteConfig: null,
    // 批次 C14：数据存储位置信息（GET /api/datadir）与总览提示是否已点「不再提示」
    datadirInfo: null,
    datadirHintDismissed: readDatadirHintDismissed(),
  };
  function persistView() {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify({ tab: state.tab, filters: state.filters, holidayYear: state.holidayYear, holidayHistoryOpen: state.holidayHistoryOpen }));
    } catch {
      /* ignore */
    }
  }

  // ---------- 主题 ----------
  const themeMq = window.matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    document.documentElement.dataset.theme = themeMq.matches ? 'dark' : 'light';
  }
  applyTheme();
  applyUiLangToDocument();
  if (themeMq.addEventListener) themeMq.addEventListener('change', applyTheme);

  // ---------- Toast / 表单错误 ----------
  function showToast(message, kind = 'ok') {
    const root = $('#toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = `toast${kind === 'error' ? ' toast-error' : ''}`;
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el.textContent = message;
    root.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, kind === 'error' ? 4200 : 2600);
  }

  // 批次 C20：弹窗底部固定告警条（.modal-alert-bar）——只在里面有条目时显示，全部隐藏时不占空间
  function syncModalAlertBar() {
    const bar = document.getElementById('modal-alert-bar');
    if (!bar) return;
    const hasVisible = Array.from(bar.children || []).some((el) => !el.hidden);
    bar.hidden = !hasVisible;
  }
  function showFormError(msg) {
    const el = $('#reminder-error');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    syncModalAlertBar();
  }
  function hideFormError() {
    const el = $('#reminder-error');
    if (el) {
      el.hidden = true;
      syncModalAlertBar();
    }
  }

  // 照片相关错误显示在「照片」区域的操作行旁边，避免在表单顶部看不到
  function showPhotoError(msg) {
    const el = $('#rm-photo-error');
    if (el) {
      el.textContent = msg;
      el.hidden = false;
      return;
    }
    showFormError(msg);
  }
  function hidePhotoError() {
    const el = $('#rm-photo-error');
    if (el) el.hidden = true;
  }

  // ---------- 节假日草稿捕获 ----------
  let skipHolidayCapture = false;

  // 批次 C25：与 server.mjs 的 CHINA_COUNTRY_ALIASES / isChinaCountry 保持一致 —— 空串或这些别名视为中国大陆
  const CHINA_COUNTRY_ALIASES = ['中国', '中国大陆', '中华人民共和国', '中国内地', 'cn', 'chn', 'china', 'prc'];
  function isChinaCountryLike(value) {
    const v = typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, '') : '';
    if (!v) return true;
    return CHINA_COUNTRY_ALIASES.includes(v);
  }

  // 批次 C29：节假日配置库 —— 国家/地区显示名（zh 用 country，en 用 countryEn，缺省回退）
  function holidayPresetCountry(preset) {
    const p = preset || {};
    const zh = p.country || p.id || '';
    return T(zh, p.countryEn || zh);
  }

  // 批次 C29：配置库收录的合法年份（数值升序）
  function holidayPresetYears(preset) {
    const years = (preset && preset.years) || {};
    return Object.keys(years)
      .filter((k) => /^\d{4}$/.test(k))
      .sort((a, b) => Number(a) - Number(b));
  }

  // 批次 C29：取最早收录年份的节假日名称（按界面语言；去重保持顺序；跳过空名）
  function holidayPresetYearNames(preset) {
    const years = holidayPresetYears(preset);
    const first = years.length ? preset.years[years[0]] : null;
    const holidays = first && Array.isArray(first.holidays) ? first.holidays : [];
    const names = [];
    for (const h of holidays) {
      const name = String(h ? T(h.name || '', h.nameEn || h.name || '') || '' : '').trim();
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  }

  // 批次 C29：套用配置库的纯逻辑。
  //   mode='full'      该年有收录数据 → draft 为完整草稿（含日期/调休/来源）
  //   mode='preserved' 该年未收录、但已有保存数据 → 保留不覆盖，不产出草稿
  //   mode='names'     该年未收录、也没有已有数据 → 只填节假日名称，日期留空
  //   mode='empty'     该年未收录、也没有名称模板可用 → 不覆盖
  function buildHolidayPresetDraft(preset, year, existingSaved) {
    const p = preset || {};
    const country = holidayPresetCountry(p);
    const yd = p.years && p.years[String(year)];
    if (yd) {
      return {
        mode: 'full',
        draft: {
          entries: (Array.isArray(yd.holidays) ? yd.holidays : []).map((h) => ({
            name: String(h ? T(h.name || '', h.nameEn || h.name || '') || '' : ''),
            ranges: [{ start: (h && h.start) || '', end: (h && h.end) || '' }],
          })),
          workdays: Array.isArray(yd.workdays) ? yd.workdays.slice() : [],
          country,
          sourceUrl: typeof yd.sourceUrl === 'string' ? yd.sourceUrl : '',
        },
      };
    }
    const saved = existingSaved || null;
    const savedHolidays = saved && Array.isArray(saved.holidays) ? saved.holidays.length : 0;
    const savedWorkdays = saved && Array.isArray(saved.workdays) ? saved.workdays.length : 0;
    if (savedHolidays > 0 || savedWorkdays > 0) return { mode: 'preserved' };
    const names = holidayPresetYearNames(p);
    if (!names.length) return { mode: 'empty' };
    return {
      mode: 'names',
      count: names.length,
      draft: {
        entries: names.map((name) => ({ name, ranges: [{ start: '', end: '' }] })),
        workdays: [],
        country,
        sourceUrl: '',
      },
    };
  }

  // 批次 C25：节假日配置库（GET /api/holiday-presets）；失败静默用空列表兜底
  async function loadHolidayPresets() {
    try {
      const res = await api('/api/holiday-presets');
      state.holidayPresets = res && Array.isArray(res.presets) ? res : { presets: [] };
    } catch {
      state.holidayPresets = { presets: [] };
    }
  }

  // 节假日草稿结构：{ entries: [{ name, ranges: [{ start, end }] }], workdays: [], country, sourceUrl }
  function draftFromData(saved) {
    const entries = [];
    const byName = new Map();
    for (const h of (saved && saved.holidays) || []) {
      const name = String((h && h.name) || '');
      const range = { start: (h && h.start) || '', end: (h && h.end) || '' };
      if (byName.has(name)) byName.get(name).ranges.push(range);
      else {
        const entry = { name, ranges: [range] };
        byName.set(name, entry);
        entries.push(entry);
      }
    }
    if (!entries.length) {
      // 空年份：中国大陆（或未指定）给 7 类默认空行；其他国家/地区给 1 条空行（名称可编辑）
      if (isChinaCountryLike(saved && saved.country)) {
        for (const n of STATUTORY) entries.push({ name: n, ranges: [{ start: '', end: '' }] });
      } else {
        entries.push({ name: '', ranges: [{ start: '', end: '' }] });
      }
    }
    return {
      entries,
      workdays: Array.isArray(saved && saved.workdays) ? saved.workdays.slice() : [],
      country: typeof (saved && saved.country) === 'string' ? saved.country : '',
      sourceUrl: typeof (saved && saved.sourceUrl) === 'string' ? saved.sourceUrl : '',
    };
  }

  function readHolidayForm(form) {
    const draft = { entries: [], workdays: [], country: '', sourceUrl: '' };
    if (!form) return draft;
    for (const row of $$('.holiday-row', form)) {
      const nameInput = $('.holiday-name-input', row);
      const name = nameInput ? nameInput.value || '' : '';
      const ranges = $$('.range', row).map((rg) => ({
        start: $('.range-start', rg)?.value || '',
        end: $('.range-end', rg)?.value || '',
      }));
      draft.entries.push({ name, ranges: ranges.length ? ranges : [{ start: '', end: '' }] });
    }
    for (const chip of $$('[data-workday]', form)) {
      const d = chip.dataset.workday;
      if (d && !draft.workdays.includes(d)) draft.workdays.push(d);
    }
    draft.workdays.sort();
    const countryEl = form.querySelector('#holiday-country');
    draft.country = (countryEl ? countryEl.value : '').trim();
    draft.sourceUrl = form.dataset.sourceUrl || '';
    return draft;
  }

  function captureHolidayDraft() {
    if (skipHolidayCapture) {
      skipHolidayCapture = false;
      return;
    }
    const form = document.getElementById('holiday-form');
    if (!form) return;
    const year = Number(form.dataset.year);
    if (!year) return;
    state.holidayDrafts[year] = readHolidayForm(form);
  }

  // 批次 C25：确保当前年份有草稿对象（表单未捕获到时用已保存数据兜底）
  function ensureHolidayDraft(year) {
    if (!state.holidayDrafts[year]) {
      const saved = state.data && state.data.holidays && state.data.holidays.years ? state.data.holidays.years[String(year)] : null;
      state.holidayDrafts[year] = draftFromData(saved);
    }
    return state.holidayDrafts[year];
  }

  // ---------- 数据加载与渲染 ----------
  function healthProgressMapFromRes(res) {
    const map = {};
    for (const it of (res && res.items) || []) {
      if (it && it.healthId) map[it.healthId] = it;
    }
    return map;
  }

  // 健康进度：day / week 两套并行拉取；失败不阻塞主界面（保留已有，无则空）
  async function loadHealthProgress() {
    const hasHealth = !!(state.data && (state.data.reminders || []).some((r) => r.type === 'health'));
    if (!hasHealth) {
      state.healthProgress = { day: {}, week: {}, loaded: true };
      return;
    }
    try {
      const [dayRes, weekRes] = await Promise.all([
        api('/api/health-progress?period=day'),
        api('/api/health-progress?period=week'),
      ]);
      state.healthProgress = { day: healthProgressMapFromRes(dayRes), week: healthProgressMapFromRes(weekRes), loaded: true };
    } catch {
      if (!state.healthProgress) state.healthProgress = { day: {}, week: {}, loaded: true };
    }
  }

  // 记录 #16：云端连接配置（host/user 只存本机非同步的 remote.json，不进 settings）；失败静默用空兜底
  async function loadRemoteConfig() {
    try {
      const res = await api('/api/remote');
      state.remoteConfig = res && res.remote ? res : null;
    } catch {
      state.remoteConfig = null;
    }
  }

  // 批次 C14：数据存储位置信息（当前目录、默认目录、来源、待生效目录）；失败静默
  async function loadDatadirInfo() {
    try {
      const res = await api('/api/datadir');
      state.datadirInfo = res && res.ok ? res : null;
    } catch {
      state.datadirInfo = null;
    }
  }

  function healthProgressOf(r) {
    const hp = state.healthProgress || {};
    const day = hp.day && hp.day[r.id];
    if (day) return day;
    return (hp.week && hp.week[r.id]) || null;
  }

  let loadingPromise = null;
  function load() {
    if (loadingPromise) return loadingPromise;
    loadingPromise = (async () => {
      captureHolidayDraft();
      try {
        const data = await api('/api/state');
        state.data = data;
        // 批次 C26：本机没选过界面语言时，采用服务端 settings.uiLang 记住的选择（不写 localStorage）
        if (!readStoredUiLang() && data && data.settings && (data.settings.uiLang === 'zh' || data.settings.uiLang === 'en')) {
          if (UI_LANG !== data.settings.uiLang) {
            UI_LANG = data.settings.uiLang;
            applyUiLangToDocument();
          }
        }
        state.error = null;
        state.loading = false;
        if (state.holidayYear == null) {
          state.holidayYear = (data.meta && data.meta.holidays && data.meta.holidays.nextYear) || new Date().getFullYear() + 1;
        }
        await loadHealthProgress();
        await loadRemoteConfig();
        await loadHolidayPresets();
        await loadDatadirInfo();
      } catch (err) {
        state.error = err.message || T('加载失败', 'Failed to load');
        state.loading = false;
      } finally {
        renderApp();
        loadingPromise = null;
      }
    })();
    return loadingPromise;
  }

  function renderApp() {
    const app = $('#app');
    if (!app) return;
    if (!state.data) {
      if (state.error) {
        app.setAttribute('aria-busy', 'false');
        app.innerHTML = `<div class="error-panel" role="alert"><h2>${T('加载失败', 'Failed to load')}</h2><p class="muted">${esc(state.error)}</p><button type="button" class="btn btn-primary" data-action="reload">${T('重试', 'Retry')}</button></div>`;
      } else {
        app.innerHTML = `<div class="boot"><span class="spinner" aria-hidden="true"></span><span>${T('正在加载…', 'Loading…')}</span></div>`;
      }
      return;
    }
    const scrollY = window.scrollY;
    app.setAttribute('aria-busy', state.loading ? 'true' : 'false');
    app.innerHTML = shellHtml();
    window.scrollTo(0, scrollY);
  }

  function navItem(tab, label, icon, count) {
    const current = state.tab === tab;
    return `<button type="button" class="nav-item" data-nav="${tab}" ${current ? 'aria-current="page"' : ''}>${icon}<span>${label}</span>${
      count ? `<span class="nav-count">${count}</span>` : ''
    }</button>`;
  }

  function shellHtml() {
    const d = state.data;
    const docsCount = d.reminders.filter((r) => r.type === 'document' && r.status === 'active').length;
    const genCount = d.reminders.filter((r) => r.type === 'general' && r.status === 'active').length;
    const healthCount = d.reminders.filter((r) => r.type === 'health' && r.status === 'active').length;
    const cdCount = d.reminders.filter((r) => r.type === 'countdown' && r.status === 'active').length;
    let body = '';
    if (state.tab === 'overview') body = overviewHtml();
    else if (state.tab === 'docs') body = remindersTabHtml('document');
    else if (state.tab === 'general') body = remindersTabHtml('general');
    else if (state.tab === 'health') body = remindersTabHtml('health');
    else if (state.tab === 'countdown') body = remindersTabHtml('countdown');
    else if (state.tab === 'holidays') body = holidaysHtml();
    else body = settingsHtml();
    return `<div class="app">
      <aside class="sidebar" aria-label="${T('侧边栏', 'Sidebar')}">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true"><img src="/assets/icon.png" alt="" width="32" height="32" /></span>
          <div><div class="brand-name">${T('万能提醒', 'Wanneng Reminder')}</div><div class="brand-sub">${T('本地加密 · 到点提醒', 'Encrypted locally · On-time reminders')}</div></div>
        </div>
        <nav class="nav" aria-label="${T('功能导航', 'Navigation')}">
          ${navItem('overview', T('总览', 'Overview'), ICONS.grid, '')}
          ${navItem('docs', T('证件', 'Documents'), ICONS.card, docsCount)}
          ${navItem('general', T('常规提醒', 'General'), ICONS.bell, genCount)}
          ${navItem('health', T('健康', 'Health'), ICONS.heart, healthCount)}
          ${navItem('countdown', T('倒计时', 'Countdown'), ICONS.hourglass, cdCount)}
          ${navItem('holidays', T('节假日', 'Holidays'), ICONS.calendar, '')}
          ${navItem('settings', T('设置', 'Settings'), ICONS.gear, '')}
        </nav>
        <div class="sidebar-foot">${T('照片与敏感字段加密后保存在本机指定目录；密钥和设置文件只保存在本机，不上传。', 'Photos and sensitive fields are encrypted and saved in the folder you choose on this computer. The key and settings files stay on this computer and are never uploaded.')}</div>
      </aside>
      <div class="main-col">
        <div class="top-bar"><div class="lang-switch" role="group" aria-label="${T('界面语言', 'Interface language')}">
          <button type="button" class="lang-btn${UI_LANG === 'zh' ? ' is-active' : ''}" data-action="set-ui-lang" data-lang="zh" aria-pressed="${UI_LANG === 'zh' ? 'true' : 'false'}">中文</button>
          <button type="button" class="lang-btn${UI_LANG === 'en' ? ' is-active' : ''}" data-action="set-ui-lang" data-lang="en" aria-pressed="${UI_LANG === 'en' ? 'true' : 'false'}">EN</button>
        </div></div>
        <main class="content" id="main-content">${body}</main>
      </div>
    </div>`;
  }

  // ---------- 总览 ----------
  function dueSortKey(r) {
    if (r.longTerm || r.daysLeft === null || r.daysLeft === undefined) return 1e9;
    return r.daysLeft;
  }

  function dueLine(r) {
    if (r.type === 'health') {
      const base = healthSummaryLine(r);
      return r.status === 'archived' ? T(`${base}（已归档）`, `${base} (archived)`) : base;
    }
    if (r.longTerm) return T('长期有效', 'No expiry');
    const isGeneral = r.type === 'general';
    const isCycle = isGeneral && r.dueMode === 'cycle' && r.dueCycle;
    const adjSuffix =
      isGeneral && r.adjustedDueDate && r.dueDate && r.adjustedDueDate !== r.dueDate
        ? T(`（调整后 ${r.adjustedDueDate}）`, ` (adjusted: ${r.adjustedDueDate})`)
        : '';
    if (r.status === 'archived') {
      if (isCycle) return T(`下次到期 ${r.dueDate || '—'}${adjSuffix}（已归档）`, `Next due ${r.dueDate || '—'}${adjSuffix} (archived)`);
      return T(`到期日 ${r.expiryDate || '—'}（已归档）`, `Due date ${r.expiryDate || '—'} (archived)`);
    }
    let due;
    if (isCycle) {
      due = T(`下次到期 ${r.dueDate}${adjSuffix} · ${cycleLabel(r.dueCycle)}`, `Next due ${r.dueDate}${adjSuffix} · ${cycleLabel(r.dueCycle)}`);
    } else if (r.repeatYearly) {
      due = T(`下次到期 ${r.dueDate}${adjSuffix}`, `Next due ${r.dueDate}${adjSuffix}`);
    } else {
      due = T(`到期日 ${r.expiryDate}${adjSuffix}`, `Due date ${r.expiryDate}${adjSuffix}`);
    }
    return r.daysLeft !== null && r.daysLeft !== undefined
      ? `${due} · ${
          r.daysLeft < 0
            ? T(`已过期 ${-r.daysLeft} 天`, `${-r.daysLeft} ${-r.daysLeft === 1 ? 'day' : 'days'} overdue`)
            : r.daysLeft === 0
              ? T('今天到期', 'Due today')
              : T(`剩 ${r.daysLeft} 天`, `${r.daysLeft} ${r.daysLeft === 1 ? 'day' : 'days'} left`)
        }`
      : due;
  }

  // 记录 #9：提醒点晚于避让后到期日的告警标注（列表 / 卡片 / 总览共用）
  function reminderWarningsOf(r) {
    return r && Array.isArray(r.warnings) ? r.warnings : [];
  }
  function reminderWarningBadge(r) {
    const ws = reminderWarningsOf(r);
    if (!ws.length) return '';
    return `<span class="badge badge-warning" title="${esc(ws.map((w) => (w && w.message) || '').join('\n'))}">${T('⚠️ 提醒点晚于到期日', '⚠️ Reminder time is after the due date')}</span>`;
  }
  function reminderWarningLine(r) {
    const ws = reminderWarningsOf(r);
    if (!ws.length) return '';
    const first = ws[0] && ws[0].message ? ws[0].message : T('提醒点晚于避让后的到期日', 'The reminder time is after the adjusted due date');
    const text =
      ws.length > 1
        ? T(
            `${first}（另有 ${ws.length - 1} 条提醒点同样晚于到期日）`,
            `${first} (${ws.length - 1} more reminder times are also after the due date)`,
          )
        : first;
    return `<div class="rule-warning">⚠️ ${esc(text)}</div>`;
  }

  function reminderRowHtml(r) {
    const st = statusInfo(r);
    const next = r.nextInstances && r.nextInstances[0];
    const pol = generalPolicyText(r);
    return `<div class="row">
      <div class="row-main">
        <div class="row-title"><span>${esc(r.name)}</span><span class="badge">${esc(categoryDisplay(r.category))}</span><span class="badge">${esc(typeLabel(r.type))}</span>${reminderWarningBadge(r)}</div>
        <div class="row-sub">${esc(dueLine(r))}${next ? T(` · 下次发送 ${esc(next.finalDate)} ${esc(next.time)}`, ` · Next send ${esc(next.finalDate)} ${esc(next.time)}`) : ''}${pol ? ` · ${esc(pol)}` : ''}</div>
        ${reminderWarningLine(r)}
      </div>
      <div class="row-side"><span class="badge ${st.cls}">${esc(st.text)}</span></div>
      <div class="row-actions">
        <button type="button" class="btn btn-sm" data-action="open-reminder" data-id="${esc(r.id)}">${T('查看', 'View')}</button>
        ${
          r.status === 'archived'
            ? `<button type="button" class="btn btn-sm btn-ghost" data-action="toggle-archive" data-id="${esc(r.id)}" data-archived="1">${T('恢复', 'Restore')}</button>`
            : `<button type="button" class="btn btn-sm btn-ghost" data-action="toggle-archive" data-id="${esc(r.id)}" data-archived="0">${T('归档', 'Archive')}</button>`
        }
      </div>
    </div>`;
  }

  // 批次 C36：运行在非 Windows（如云端服务器）时，系统计划任务不可用、数据目录也不适合在远程界面里改
  function isRemoteManaged() {
    const m = state.data && state.data.meta;
    if (!m) return false;
    if (m.schedulerSupported === false) return true;
    return typeof m.platform === 'string' && m.platform !== 'win32';
  }

  function overviewAlerts() {
    const d = state.data;
    const h = d.meta.holidays;
    const remoteManaged = isRemoteManaged();
    const alerts = [];
    if (!h.nextConfirmed) {
      alerts.push(`<div class="alert alert-warning" role="status">${ICONS.calendar}<span class="alert-text">${T(`${h.nextYear} 年节假日尚未录入，该年的提醒无法避开节假日。`, `Holidays for ${h.nextYear} have not been entered yet, so reminders in that year cannot avoid holidays.`)}</span><button type="button" class="btn btn-sm" data-action="go-holidays" data-year="${h.nextYear}">${T('去填写', 'Fill in')}</button></div>`);
    }
    if (!h.currentConfirmed && h.currentMonitorOpen !== false) {
      alerts.push(`<div class="alert alert-warning" role="status">${ICONS.calendar}<span class="alert-text">${T(`${h.currentYear} 年节假日尚未录入，今年余下日期的提醒无法避开节假日。`, `Holidays for ${h.currentYear} have not been entered yet, so reminders on the remaining days of this year cannot avoid holidays.`)}</span><button type="button" class="btn btn-sm" data-action="go-holidays" data-year="${h.currentYear}">${T('去填写', 'Fill in')}</button></div>`);
    }
    if (!d.meta.scheduler.installed) {
      alerts.push(`<div class="alert alert-accent" role="status">${ICONS.alert}<span class="alert-text">${T('后台发送器未安装：关闭本页后不会定时发送提醒。', 'The background sender is not installed: reminders will not be sent on schedule once you close this page.')}${remoteManaged ? T('如已使用 AI Agent 建立定时提醒的发送，请忽略此提示。', ' If you already set up scheduled delivery through an AI Agent, you can ignore this notice.') : ''}</span>${remoteManaged ? '' : `<button type="button" class="btn btn-sm" data-action="go-settings">${T('去安装', 'Install')}</button>`}</div>`);
    }
    // 批次 C14：数据默认位置的轻提示（仅默认位置且可编辑、未点「不再提示」时显示）
    const ddi = state.datadirInfo;
    if (ddi && ddi.editable && ddi.source === 'default' && !state.datadirHintDismissed) {
      alerts.push(`<div class="alert alert-accent" role="status">${ICONS.info}<span class="alert-text">${T(`数据默认保存在 文档\\万能提醒（${esc(ddi.current)}），可在设置里更改。`, `Data is saved in Documents\\Wanneng Reminder by default (${esc(ddi.current)}). You can change this in Settings.`)}${remoteManaged ? T('如本页面是通过 AI Agent 远程连接打开的，用户需要通过 AI Agent 来更改，请忽略此提示。', ' If you opened this page through an AI Agent remote connection, ask the AI Agent to change it and ignore this notice.') : ''}</span>${remoteManaged ? '' : `<button type="button" class="btn btn-sm" data-action="go-settings-tab">${T('去设置', 'Open Settings')}</button>`}<button type="button" class="btn btn-sm btn-ghost" data-action="dismiss-datadir-hint">${T('不再提示', 'Do not show again')}</button></div>`);
    }
    return alerts.length ? `<div class="alerts">${alerts.join('')}</div>` : '';
  }

  function upcomingRowHtml(inst) {
    const badges = [];
    if (inst.kind === 'health') badges.push(`<span class="badge badge-accent">${T('健康', 'Health')}</span>`);
    if (inst.kind === 'annual') badges.push(`<span class="badge badge-warning">${T('节假日录入', 'Holiday entry')}</span>`);
    if (inst.kind === 'healthSummary') badges.push(`<span class="badge badge-accent">${T('每周汇总', 'Weekly summary')}</span>`);
    if (inst.adjusted) badges.push(`<span class="badge badge-accent">${T('已避让', 'Adjusted')}</span>`);
    if (inst.missingHolidayYear) badges.push(`<span class="badge badge-warning">${T('节假日未录入', 'Holidays not entered')}</span>`);
    if (inst.pointAfterDue || (Array.isArray(inst.warnings) && inst.warnings.length)) {
      badges.push(`<span class="badge badge-warning">${T('提醒点晚于到期日', 'Reminder time is after the due date')}</span>`);
    }
    const kindBadge =
      inst.kind === 'annual' || inst.kind === 'health' || inst.kind === 'healthSummary'
        ? ''
        : `<span class="badge">${esc(typeLabel(inst.type))}</span>`;
    return `<div class="row">
      <div class="row-side"><span class="row-date">${esc(inst.finalDate)} ${esc(inst.time)}</span></div>
      <div class="row-main">
        <div class="row-title"><span>${esc(inst.name)}</span>${kindBadge}${badges.join('')}</div>
        <div class="row-sub">${esc(inst.summary || '')}</div>
      </div>
    </div>`;
  }

  // 记录 #6：总览页「本周健康执行情况」卡片（无健康提醒或无进度数据时不渲染）
  function overviewWeeklyHealthHtml() {
    const hp = state.healthProgress || {};
    const weekMap = hp.week && typeof hp.week === 'object' ? hp.week : {};
    // 批次 C20：取消勾选「参与每周汇总」的健康提醒不计入总览页本周健康执行情况（与弹窗 weeklyIncluded 判断一致）
    const activeHealth = (state.data.reminders || []).filter(
      (r) => r && r.type === 'health' && r.status === 'active' && !(r.weeklySummary && r.weeklySummary.included === false),
    );
    if (!activeHealth.length) return '';
    const items = activeHealth.map((r) => ({ r, prog: weekMap[r.id] })).filter((x) => x.prog);
    if (!items.length) return '';
    const metCount = items.filter((x) => {
      const w = x.prog.week || x.prog;
      return Number(w.done) >= Number(w.target);
    }).length;
    const rows = items
      .map(({ r, prog }) => {
        const w = prog.week || prog;
        const done = Math.max(0, Number(w.done) || 0);
        const target = Math.max(1, Number(w.target) || 1);
        const pct = Math.min(100, Math.round((done / target) * 100));
        const streakNum = Number(prog.streak);
        const streak = Number.isFinite(streakNum) && streakNum >= 0 ? Math.trunc(streakNum) : 0;
        const met = done >= target;
        const gap = Math.max(0, target - done);
        const statusText = met
          ? T(`达标 · 连续达标 ${streak} 天`, `Goal met · ${streak}-day streak`)
          : T(`还差 ${gap} 次 · 连续达标 ${streak} 天`, `${gap} to go · ${streak}-day streak`);
        return `<div class="weekly-health-item">
          <div class="weekly-health-head">
            <span class="weekly-health-name">${esc(r.name)}</span>
            <span class="badge ${met ? 'badge-success' : 'badge-warning'}">${met ? T('达标', 'Goal met') : T(`还差 ${gap} 次`, `${gap} to go`)}</span>
          </div>
          <div class="health-progress" role="status">
            <div class="health-progress-text">${T(`本周 ${done}/${target}（${pct}%） · ${esc(statusText)}`, `This week ${done}/${target} (${pct}%) · ${esc(statusText)}`)}</div>
            <div class="health-progress-bar" aria-hidden="true"><span style="width:${pct}%"></span></div>
          </div>
        </div>`;
      })
      .join('');
    return `<section class="section" aria-labelledby="ov-health-week">
        <div class="section-head"><h2 id="ov-health-week">${T('本周健康执行情况', "This week's health progress")}</h2><span class="muted small">${T(`本周达标 ${metCount}/${items.length} 条 · 每周汇总提醒在设置页配置`, `Weekly goal met ${metCount}/${items.length} · Configure the weekly summary in Settings`)}</span></div>
        <div class="weekly-health-list">${rows}</div>
      </section>`;
  }

  function overviewHtml() {
    const d = state.data;
    const active = d.reminders.filter((r) => r.status === 'active');
    const expiring = active.filter((r) => !r.longTerm && r.daysLeft !== null && r.daysLeft >= 0 && r.daysLeft <= 30).length;
    const overdue = active.filter((r) => !r.longTerm && r.daysLeft !== null && r.daysLeft < 0).length;
    const sorted = active.slice().sort((a, b) => dueSortKey(a) - dueSortKey(b) || String(a.name).localeCompare(String(b.name), 'zh'));
    const reminderRows = sorted.slice(0, 8).map(reminderRowHtml).join('');
    const upcomingRows = d.upcoming.map(upcomingRowHtml).join('');
    return `${overviewAlerts()}
      <header class="page-head">
        <div><h1>${T('总览', 'Overview')}</h1><div class="page-desc">${T(`今天 ${esc(d.today)}。最近要到期的事、接下来会发出的提醒都在这里。`, `Today is ${esc(d.today)}. Everything that is coming due and every reminder that will be sent next is here.`)}</div></div>
      </header>
      <div class="stats">
        <div class="stat"><div class="stat-label">${T('30 天内到期', 'Due within 30 days')}</div><div class="stat-value">${expiring}</div><div class="stat-hint">${T('证件与常规提醒合计', 'Documents and general reminders combined')}</div></div>
        <div class="stat"><div class="stat-label">${T('已过期未处理', 'Overdue')}</div><div class="stat-value">${overdue}</div><div class="stat-hint">${T('仍在生效列表中的过期项', 'Overdue items still in the active list')}</div></div>
        <div class="stat"><div class="stat-label">${T('生效提醒', 'Active reminders')}</div><div class="stat-value">${active.length}</div><div class="stat-hint">${T(`已归档 ${d.reminders.length - active.length} 条`, `${d.reminders.length - active.length} archived`)}</div></div>
      </div>
      ${overviewWeeklyHealthHtml()}
      <section class="section" aria-labelledby="ov-rem">
        <div class="section-head"><h2 id="ov-rem">${T('要到期的事', 'Coming due')}</h2><span class="muted small">${active.length > 8 ? T(`显示前 8 / 共 ${active.length} 条`, `Showing the first 8 of ${active.length}`) : T(`共 ${active.length} 条`, `${active.length} in total`)}</span></div>
        ${active.length ? `<div class="row-list">${reminderRows}</div>` : `<div class="empty">${ICONS.shield}<div>${T('还没有提醒。', 'No reminders yet.')}<br/>${T('先添加一个证件或一条常规提醒吧。', 'Start by adding a document or a general reminder.')}</div><button type="button" class="btn btn-primary btn-sm" data-action="new-reminder" data-type="document">${ICONS.plus}<span>${T('新增第一条提醒', 'Add your first reminder')}</span></button></div>`}
      </section>
      <section class="section" aria-labelledby="ov-next">
        <div class="section-head"><h2 id="ov-next">${T('接下来的发送', 'Upcoming sends')}</h2><span class="muted small">${T('按计划发送时间排序，已避开节假日的会标注', 'Sorted by planned send time; holiday-adjusted dates are marked')}</span></div>
        ${d.upcoming.length ? `<div class="row-list">${upcomingRows}</div>` : `<div class="empty">${ICONS.bell}<div>${T('暂时没有待发送的提醒。', 'Nothing to send yet.')}<br/>${T('为提醒设置提醒规则后，这里会列出接下来的发送时间。', 'Once a reminder has rules, its next send times are listed here.')}</div></div>`}
      </section>`;
  }

  // ---------- 提醒列表（证件 / 常规 / 健康 / 倒计时） ----------
  const FILTER_PREFIX = { document: 'doc', general: 'gen', health: 'health', countdown: 'cd' };
  function filterPrefix(type) {
    return FILTER_PREFIX[type] || 'gen';
  }

  const TAB_META = {
    document: {
      title: '证件',
      desc: '保存证件照片与有效期（照片与证件号码加密存储），按自定义时间点与频率提醒你续期。',
      addLabel: '新增证件',
      emptyTitle: '还没有证件。',
      emptyHint: '添加证件照片与有效期，按自己的节奏提前提醒。',
      icon: 'card',
    },
    general: {
      title: '常规提醒',
      desc: '年检、续保、合同、会员等到期事项，同样支持自定义提醒时间点与节假日避让。',
      addLabel: '新增提醒',
      emptyTitle: '还没有提醒。',
      emptyHint: '添加年检、续保、合同等事项的到期提醒。',
      icon: 'bell',
    },
    health: {
      title: '健康提醒',
      desc: '喝水、站立、跑步、睡眠等健康习惯按自己的节奏提醒，可在这里手动打卡查看今日 / 本周进度。',
      addLabel: '新增健康提醒',
      emptyTitle: '还没有健康提醒。',
      emptyHint: '添加喝水、站立、跑步等健康习惯，按节奏提醒并打卡。',
      icon: 'heart',
    },
    countdown: {
      title: '倒计时提醒',
      desc: '考试、项目截止等有到期日的事项：按提前天数与频率反复提醒，到期当天可询问是否完成。',
      addLabel: '新增倒计时提醒',
      emptyTitle: '还没有倒计时提醒。',
      emptyHint: '添加考试、项目截止等倒计时事项，按提前天数反复提醒。',
      icon: 'hourglass',
    },
  };

  // 批次 C26：英文版标签页文案（TAB_META 中文原值保留；tabMeta 按当前界面语言取一份）
  const TAB_META_EN = {
    document: {
      title: 'Documents',
      desc: 'Store document photos and expiry dates (photos and document numbers are encrypted) and get renewal reminders at your own times and frequency.',
      addLabel: 'Add document',
      emptyTitle: 'No documents yet.',
      emptyHint: 'Add a document photo and expiry date, and get reminded ahead of time at your own pace.',
    },
    general: {
      title: 'General',
      desc: 'Annual checks, renewals, contracts, memberships and other due dates — with the same custom reminder times and holiday adjustments.',
      addLabel: 'Add reminder',
      emptyTitle: 'No reminders yet.',
      emptyHint: 'Add due-date reminders for annual checks, renewals, contracts and more.',
    },
    health: {
      title: 'Health',
      desc: 'Water, standing, running, sleep and other healthy habits at your own pace. Check in here to see today / this week progress.',
      addLabel: 'Add health reminder',
      emptyTitle: 'No health reminders yet.',
      emptyHint: 'Add healthy habits like water, standing or running, and check in at your own pace.',
    },
    countdown: {
      title: 'Countdown',
      desc: 'Exams, project deadlines and other dated events: repeated reminders by days before and frequency, and a check whether it is done on the due date.',
      addLabel: 'Add countdown',
      emptyTitle: 'No countdowns yet.',
      emptyHint: 'Add countdowns like exams or project deadlines, repeated by days before the due date.',
    },
  };

  function tabMeta(type) {
    const zh = TAB_META[type] || TAB_META.general;
    if (UI_LANG === 'zh') return zh;
    const en = TAB_META_EN[type] || TAB_META_EN.general;
    return { ...en, icon: zh.icon };
  }

  function filteredReminders(type) {
    const p = filterPrefix(type);
    const f = state.filters;
    const query = String(f[`${p}Query`] || '').trim().toLowerCase();
    const category = f[`${p}Category`] || 'all';
    const showArchived = !!f[`${p}ShowArchived`];
    const all = state.data.reminders.filter((r) => r.type === type);
    const list = all.filter((r) => {
      if (!showArchived && r.status === 'archived') return false;
      if (category !== 'all' && r.category !== category) return false;
      if (query) {
        const hay = `${r.name} ${r.category} ${r.note}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      const az = a.status === 'archived' ? 1 : 0;
      const bz = b.status === 'archived' ? 1 : 0;
      if (az !== bz) return az - bz;
      return dueSortKey(a) - dueSortKey(b) || String(a.name).localeCompare(String(b.name), 'zh');
    });
    return { all, list };
  }

  function docCardHtml(r) {
    const st = statusInfo(r);
    const thumbs = (r.photos || [])
      .slice(0, 2)
      .map(
        (p) => `<button type="button" class="thumb-btn" data-action="toggle-thumb" data-photo-label="${esc(p.label)}" data-photo-name="${esc(p.name)}" aria-label="${esc(T(`查看${p.label}照片原图`, `View full-size ${p.label} photo`))}" title="${T('点击查看原图', 'Click to view full size')}">
          <img src="/api/reminders/${esc(r.id)}/photos/${esc(p.id)}" alt="${esc(T(`${p.label}照片（模糊）`, `${p.label} photo (blurred)`))}" loading="lazy" /><span class="thumb-tag">${esc(p.label)}</span></button>`,
      )
      .join('');
    const next = r.nextInstances && r.nextInstances[0];
    return `<article class="rem-card${r.status === 'archived' ? ' is-archived' : ''}" data-id="${esc(r.id)}">
      <div class="rem-head">
        <div class="rem-title"><h3>${esc(r.name)}</h3><span class="badge">${esc(categoryDisplay(r.category))}</span>${reminderWarningBadge(r)}</div>
        <span class="badge ${st.cls}">${esc(st.text)}</span>
      </div>
      ${thumbs ? `<div class="thumb-wrap">${thumbs}</div>` : ''}
      <div class="rem-meta">
        <div>${esc(dueLine(r))}</div>
        <div class="muted small">${T(`提醒：${esc(ruleLine(r))}`, `Rules: ${esc(ruleLine(r))}`)}</div>
        ${r.holidayPolicy !== 'inherit' ? `<div class="muted small">${T(`节假日避让：${esc(POLICY_LABELS[r.holidayPolicy] || r.holidayPolicy)}`, `Holiday adjustment: ${esc(POLICY_LABELS_EN[r.holidayPolicy] || r.holidayPolicy)}`)}</div>` : ''}
        ${next ? `<div class="muted small">${T(`下次发送：${esc(next.finalDate)} ${esc(next.time)}（${esc(next.summary)}）`, `Next send: ${esc(next.finalDate)} ${esc(next.time)} (${esc(next.summary)})`)}</div>` : ''}
      </div>
      ${reminderWarningLine(r)}
      ${r.note ? `<p class="rem-note">${esc(r.note)}</p>` : ''}
      <div class="card-actions">
        <button type="button" class="btn btn-sm" data-action="open-reminder" data-id="${esc(r.id)}">${T('查看 / 编辑', 'View / Edit')}</button>
        ${
          r.status === 'archived'
            ? `<button type="button" class="btn btn-sm btn-ghost" data-action="toggle-archive" data-id="${esc(r.id)}" data-archived="1">${T('恢复', 'Restore')}</button>`
            : `<button type="button" class="btn btn-sm btn-ghost" data-action="toggle-archive" data-id="${esc(r.id)}" data-archived="0">${T('归档', 'Archive')}</button>`
        }
      </div>
    </article>`;
  }

  function healthCardHtml(r) {
    const st = statusInfo(r);
    const prog = healthProgressOf(r);
    // C12 撤销打卡：有最近一条打卡记录时才显示「撤销」按钮（服务端 lastCheckin 字段）
    const last = prog && prog.lastCheckin;
    const quota = r.quota || {};
    const period = quota.period === 'week' ? 'week' : 'day';
    const qt = Number(quota.target);
    const quotaTarget = Number.isInteger(qt) && qt >= 1 ? qt : 1;
    const todayObj = (prog && prog.today) || { done: 0, target: quotaTarget };
    const weekObj = (prog && prog.week) || { done: 0, target: quotaTarget };
    const streakNum = prog ? Number(prog.streak) : 0;
    const streak = Number.isFinite(streakNum) && streakNum >= 0 ? streakNum : 0;
    const pctOf = (o) => (o && Number(o.target) > 0 ? Math.min(100, Math.round((Number(o.done) / Number(o.target)) * 100)) : 0);
    const cur = period === 'week' ? weekObj : todayObj;
    const curPct = pctOf(cur);
    const progressText =
      period === 'week'
        ? T(
            `本周 ${weekObj.done}/${weekObj.target}（${pctOf(weekObj)}%） · 连续达标 ${streak} 天`,
            `This week ${weekObj.done}/${weekObj.target} (${pctOf(weekObj)}%) · ${streak}-day streak`,
          )
        : T(
            `今日 ${todayObj.done}/${todayObj.target}（${pctOf(todayObj)}%） · 连续达标 ${streak} 天`,
            `Today ${todayObj.done}/${todayObj.target} (${pctOf(todayObj)}%) · ${streak}-day streak`,
          );
    return `<article class="rem-card health-card${r.status === 'archived' ? ' is-archived' : ''}" data-id="${esc(r.id)}">
      <div class="rem-head">
        <div class="rem-title"><h3>${esc(r.name)}</h3><span class="badge">${esc(categoryDisplay(r.category))}</span><span class="badge">${T('健康', 'Health')}</span>${reminderWarningBadge(r)}</div>
        <span class="badge ${st.cls}">${esc(st.text)}</span>
      </div>
      <div class="rem-meta">
        <div>${esc(dueLine(r))}</div>
      </div>
      <div class="health-progress" role="status">
        <div class="health-progress-text">${esc(progressText)}</div>
        <div class="health-progress-bar" aria-hidden="true"><span style="width:${curPct}%"></span></div>
      </div>
      ${r.note ? `<p class="rem-note">${esc(r.note)}</p>` : ''}
      <div class="card-actions">
        ${
          r.status === 'archived'
            ? ''
            : `<button type="button" class="btn btn-sm btn-primary" data-action="checkin-health" data-id="${esc(r.id)}">${T('打卡', 'Check in')}</button>${
                last
                  ? `<button type="button" class="btn btn-sm btn-ghost" data-action="undo-checkin" data-id="${esc(r.id)}" title="${esc(T(`撤销最近一次打卡（${last.date || ''}）`, `Undo the latest check-in (${last.date || ''})`))}">${T('撤销', 'Undo')}</button>`
                  : ''
              }`
        }
        <button type="button" class="btn btn-sm" data-action="open-reminder" data-id="${esc(r.id)}">${T('查看 / 编辑', 'View / Edit')}</button>
        ${
          r.status === 'archived'
            ? `<button type="button" class="btn btn-sm btn-ghost" data-action="toggle-archive" data-id="${esc(r.id)}" data-archived="1">${T('恢复', 'Restore')}</button>`
            : `<button type="button" class="btn btn-sm btn-ghost" data-action="toggle-archive" data-id="${esc(r.id)}" data-archived="0">${T('归档', 'Archive')}</button>`
        }
      </div>
    </article>`;
  }

  function remindersListHtml(type) {
    const { all, list } = filteredReminders(type);
    const meta = tabMeta(type);
    if (!all.length) {
      return `<div class="empty">${ICONS[meta.icon] || ICONS.bell}<div>${esc(meta.emptyTitle)}<br/>${esc(meta.emptyHint)}</div><button type="button" class="btn btn-primary btn-sm" data-action="new-reminder" data-type="${esc(type)}">${ICONS.plus}<span>${esc(meta.addLabel)}</span></button></div>`;
    }
    if (!list.length) {
      return `<div class="empty">${ICONS.info}<div>${T(`没有符合当前筛选条件的${esc(meta.title)}。`, `No ${esc(meta.title)} match the current filters.`)}<br/>${T('试试清空搜索或切换分类。', 'Try clearing the search or switching the category.')}</div></div>`;
    }
    if (type === 'document') {
      return `<div class="card-grid">${list.map(docCardHtml).join('')}</div>`;
    }
    if (type === 'health') {
      return `<div class="card-grid">${list.map(healthCardHtml).join('')}</div>`;
    }
    const typeBadge = type === 'countdown' ? `<span class="badge">${T('倒计时', 'Countdown')}</span>` : '';
    return `<div class="row-list">${list
      .map((r) => {
        const st = statusInfo(r);
        const next = r.nextInstances && r.nextInstances[0];
        const pol = generalPolicyText(r);
        return `<div class="row">
          <div class="row-main">
            <div class="row-title"><span>${esc(r.name)}</span><span class="badge">${esc(categoryDisplay(r.category))}</span>${typeBadge}${r.status === 'archived' ? `<span class="badge">${T('已归档', 'Archived')}</span>` : ''}${reminderWarningBadge(r)}</div>
            <div class="row-sub">${esc(dueLine(r))}${T(' · 提醒：', ' · Rules: ')}${esc(ruleLine(r))}${next ? T(` · 下次发送 ${esc(next.finalDate)} ${esc(next.time)}`, ` · Next send ${esc(next.finalDate)} ${esc(next.time)}`) : ''}</div>
            ${pol ? `<div class="row-sub">${esc(pol)}</div>` : ''}
            ${reminderWarningLine(r)}
            ${r.note ? `<div class="row-sub">${esc(r.note)}</div>` : ''}
          </div>
          <div class="row-side"><span class="badge ${st.cls}">${esc(st.text)}</span></div>
          <div class="row-actions">
            <button type="button" class="btn btn-sm" data-action="open-reminder" data-id="${esc(r.id)}">${T('查看 / 编辑', 'View / Edit')}</button>
            ${
              r.status === 'archived'
                ? `<button type="button" class="btn btn-sm btn-ghost" data-action="toggle-archive" data-id="${esc(r.id)}" data-archived="1">${T('恢复', 'Restore')}</button>`
                : `<button type="button" class="btn btn-sm btn-ghost" data-action="toggle-archive" data-id="${esc(r.id)}" data-archived="0">${T('归档', 'Archive')}</button>`
            }
          </div>
        </div>`;
      })
      .join('')}</div>`;
  }

  function categoryOptions(type, selected) {
    const cats = Array.from(new Set(state.data.reminders.filter((r) => r.type === type).map((r) => r.category).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'zh'));
    return `<option value="all"${selected === 'all' ? ' selected' : ''}>${T('全部分类', 'All categories')}</option>${cats
      .map((c) => `<option value="${esc(c)}"${selected === c ? ' selected' : ''}>${esc(categoryDisplay(c))}</option>`)
      .join('')}`;
  }

  function remindersTabHtml(type) {
    const meta = tabMeta(type);
    const p = filterPrefix(type);
    const f = state.filters;
    const query = f[`${p}Query`] || '';
    const category = f[`${p}Category`] || 'all';
    const showArchived = !!f[`${p}ShowArchived`];
    return `<header class="page-head">
        <div>
          <h1>${esc(meta.title)}</h1>
          <div class="page-desc">${esc(meta.desc)}</div>
        </div>
        <button type="button" class="btn btn-primary" data-action="new-reminder" data-type="${esc(type)}">${ICONS.plus}<span>${esc(meta.addLabel)}</span></button>
      </header>
      <div class="toolbar" role="search">
        <input type="search" class="input" id="${p}-search" data-filter="${p}-query" value="${esc(query)}" placeholder="${T('搜索名称、分类或备注', 'Search name, category or note')}" aria-label="${esc(T(`搜索${meta.title}`, `Search ${meta.title}`))}" />
        <select class="input" id="${p}-category" data-filter="${p}-category" aria-label="${T('按分类筛选', 'Filter by category')}">${categoryOptions(type, category)}</select>
        <label class="check"><input type="checkbox" data-filter="${p}-archived" ${showArchived ? 'checked' : ''} /> ${T('显示已归档', 'Show archived')}</label>
      </div>
      <div id="reminder-list">${remindersListHtml(type)}</div>`;
  }

  function tabReminderType() {
    if (state.tab === 'docs') return 'document';
    if (state.tab === 'general') return 'general';
    if (state.tab === 'health') return 'health';
    if (state.tab === 'countdown') return 'countdown';
    return '';
  }

  function refreshListOnly(type) {
    const box = document.getElementById('reminder-list');
    if (!box) return;
    if (tabReminderType() !== type) return;
    box.innerHTML = remindersListHtml(type);
    persistView();
  }

  // ---------- 节假日页 ----------
  // 记录 #1：主区固定「当年 + 下一年」；历史年份由 yearsData 里 < 当年且有内容的记录构成
  function holidayYearHistoryList(yearsData, currentYear) {
    const map = yearsData && typeof yearsData === 'object' ? yearsData : {};
    return Object.keys(map)
      .map(Number)
      .filter((y) => {
        if (!Number.isInteger(y) || y < 2015 || y > 2100 || !(y < currentYear)) return false;
        const entry = map[String(y)];
        if (!entry || typeof entry !== 'object') return false;
        // 空壳条目（存在键但节假日/调休/确认全空）不算历史年份
        return (
          (Array.isArray(entry.holidays) && entry.holidays.length > 0) ||
          (Array.isArray(entry.workdays) && entry.workdays.length > 0) ||
          entry.confirmed === true
        );
      })
      .sort((a, b) => a - b);
  }
  function holidayYearGroups(yearsData, currentYear, nextYear, selected, historyOpen) {
    const mainYears = [currentYear, nextYear].filter((y) => Number.isInteger(y)).sort((a, b) => a - b);
    const historyYears = holidayYearHistoryList(yearsData, currentYear);
    const fallbackYear = Number.isInteger(nextYear) ? nextYear : currentYear;
    const year = Number.isInteger(selected) && (mainYears.includes(selected) || historyYears.includes(selected)) ? selected : fallbackYear;
    const yearInHistory = historyYears.includes(year);
    return {
      mainYears,
      historyYears,
      year,
      yearInHistory,
      open: !!historyOpen || yearInHistory,
      hasHistory: historyYears.length > 0,
    };
  }

  function holidaysHtml() {
    const d = state.data;
    const yearsData = d.holidays.years || {};
    const cy = d.meta.holidays.currentYear;
    const ny = d.meta.holidays.nextYear;
    const yearGroups = holidayYearGroups(yearsData, cy, ny, state.holidayYear, state.holidayHistoryOpen);
    const year = yearGroups.year;
    // 越界兜底：停在旧年份（如 2028/2029）时钳回下一年，并同步写回视图偏好
    if (state.holidayYear !== year) {
      state.holidayYear = year;
      persistView();
    }
    const savedYear = yearsData[String(year)];
    const draft = state.holidayDrafts[year] || draftFromData(savedYear);
    let statusHtml = `<span class="badge">${T('未录入', 'Not entered')}</span>`;
    if (savedYear && savedYear.confirmed) statusHtml = `<span class="badge badge-success">${T('已确认', 'Confirmed')}</span>`;
    else if (savedYear && ((savedYear.holidays || []).length || (savedYear.workdays || []).length)) {
      statusHtml = `<span class="badge badge-warning">${T('草稿（不参与避让）', 'Draft (not used for adjustments)')}</span>`;
    }

    // 批次 C25：节假日条目由用户自定义（名称可改、可增删、每条可多时段）
    const entries =
      Array.isArray(draft.entries) && draft.entries.length ? draft.entries : [{ name: '', ranges: [{ start: '', end: '' }] }];
    const rows = entries
      .map((entry, i) => {
        const eName = entry && typeof entry.name === 'string' ? entry.name : '';
        const ranges = entry && Array.isArray(entry.ranges) && entry.ranges.length ? entry.ranges : [{ start: '', end: '' }];
        const rangesHtml = ranges
          .map(
            (rg, j) => `<div class="range">
            <input type="date" class="input range-start" aria-label="${T('放假开始日期', 'Holiday start date')}" value="${esc((rg && rg.start) || '')}" min="${year}-01-01" max="${year}-12-31" />
            <span class="muted small">${T('至', 'to')}</span>
            <input type="date" class="input range-end" aria-label="${T('放假结束日期', 'Holiday end date')}" value="${esc((rg && rg.end) || '')}" min="${year}-01-01" max="${year}-12-31" />
            ${ranges.length > 1 ? `<button type="button" class="btn btn-sm btn-ghost" data-action="remove-range" data-entry="${i}" data-range="${j}" aria-label="${T('移除该时段', 'Remove this period')}">${T('移除', 'Remove')}</button>` : ''}
          </div>`,
          )
          .join('');
        return `<div class="holiday-row" data-entry="${i}">
        <div class="holiday-name-cell">
          <input class="input holiday-name-input" type="text" maxlength="20" value="${esc(eName)}" placeholder="${T('节假日名称', 'Holiday name')}" aria-label="${T('节假日名称', 'Holiday name')}" data-entry="${i}" />
          <button type="button" class="btn btn-sm btn-ghost" data-action="remove-holiday" data-entry="${i}" aria-label="${esc(T(`删除节假日 ${eName}`, `Delete holiday ${eName}`))}">${T('删除', 'Delete')}</button>
        </div>
        <div class="ranges">${rangesHtml}<button type="button" class="btn btn-sm btn-ghost" data-action="add-range" data-entry="${i}">${T('+ 添加时段', '+ Add period')}</button></div>
      </div>`;
      })
      .join('');

    const workdays = draft.workdays || [];
    const chips = workdays.length
      ? workdays
          .map(
            (w) => `<span class="chip" data-workday="${esc(w)}">${esc(w)}<button type="button" data-action="remove-workday" data-date="${esc(w)}" aria-label="${esc(T(`移除调休上班日 ${w}`, `Remove make-up workday ${w}`))}">${ICONS.x}</button></span>`,
          )
          .join('')
      : `<span class="muted small">${T('暂无（可选）', 'None (optional)')}</span>`;

    const yearPillHtml = (y) =>
      `<button type="button" class="year-pill" data-action="set-holiday-year" data-year="${y}" aria-pressed="${y === year ? 'true' : 'false'}">${T(`${y} 年`, `${y}`)}${yearsData[String(y)] && yearsData[String(y)].confirmed ? ' ✓' : ''}</button>`;
    const historyPillsHtml = yearGroups.open ? yearGroups.historyYears.map(yearPillHtml).join('') : '';
    // 折叠按钮仅在存在历史年份时渲染；收起态 «，展开态 »
    const historyToggleHtml = yearGroups.hasHistory
      ? `<button type="button" class="year-pill year-pills-toggle" data-action="toggle-holiday-history" aria-label="${yearGroups.open ? T('隐藏历史年份', 'Hide past years') : T('显示历史年份', 'Show past years')}" aria-expanded="${yearGroups.open ? 'true' : 'false'}">${yearGroups.open ? '»' : '«'}</button>`
      : '';

    // 批次 C25：配置库套用区（下拉 + 套用按钮）；配置库未加载/为空时只渲染占位项
    const presets =
      state.holidayPresets && Array.isArray(state.holidayPresets.presets) ? state.holidayPresets.presets.filter((p) => p && p.id) : [];
    const presetOptions = presets.map((p) => `<option value="${esc(p.id)}">${esc(holidayPresetCountry(p))}</option>`).join('');

    return `<header class="page-head">
        <div>
          <h1>${T('节假日', 'Holidays')}</h1>
          <div class="page-desc">${T('对照当地官方公布的节假日安排，填写放假日期与调休上班日（如适用）。只有「已确认」的年份才参与提醒日期的避让；遇到周末或节假日时按提醒的避让策略提前或顺延。', 'Fill in public holidays and make-up workdays (if any) from the official schedule for your region. Only "confirmed" years are used when adjusting reminder dates; when a date falls on a weekend or holiday it is moved earlier or later according to the adjustment policy of that reminder.')}</div>
        </div>
        <div>${statusHtml}</div>
      </header>
      <div class="year-pills" role="group" aria-label="${T('选择年份', 'Select year')}">
        ${historyPillsHtml}${historyToggleHtml}${yearGroups.mainYears.map(yearPillHtml).join('')}
      </div>
      <form id="holiday-form" data-year="${year}" data-source-url="${esc(draft.sourceUrl || '')}" novalidate>
        <div class="holiday-preset-bar">
          <label for="holiday-preset-select">${T('按国家/地区套用配置库', 'Apply a preset by country/region')}</label>
          <select id="holiday-preset-select" class="input">
            <option value="">${T('选择国家/地区…', 'Select country/region…')}</option>${presetOptions}
          </select>
          <button type="button" class="btn btn-sm" data-action="apply-holiday-preset">${T('套用预设', 'Apply preset')}</button>
          <span class="hint">${T('从配置库套用会覆盖当前表单内容，套用后请核对再保存；也可以直接在下方增删条目、改名称。配置库未收录的年份会自动填入该地区的节假日名称（日期留空），已有数据的年份保留不覆盖。', 'Applying a preset overwrites the current form. Please review it before saving; you can also add, remove or rename items below. For years not yet in the preset library, holiday names are filled in with dates left blank; years that already have data are left unchanged.')}</span>
        </div>
        <div class="field holiday-country-field">
          <label for="holiday-country">${T('国家/地区', 'Country/Region')}</label>
          <input id="holiday-country" class="input" type="text" maxlength="40" value="${esc(draft.country || '')}" placeholder="${T('例如：中国大陆', 'e.g. Mainland China')}" />
          <span class="hint">${T('留空按中国大陆处理', 'Leave empty to use Mainland China')}</span>
        </div>
        <div class="holiday-card">
          ${rows}
          <div class="holiday-add-row">
            <button type="button" class="btn btn-sm" data-action="add-holiday">${T('+ 添加节假日', '+ Add holiday')}</button>
          </div>
          <div class="workday-row">
            <span class="holiday-name">${T('调休上班日', 'Make-up workdays')}</span>
            <div class="workday-list">
              ${chips}
              <input type="date" class="input" id="workday-date-input" aria-label="${T('添加调休上班日', 'Add make-up workday')}" value="" min="${year}-01-01" max="${year}-12-31" />
              <button type="button" class="btn btn-sm" data-action="add-workday">${T('添加', 'Add')}</button>
            </div>
          </div>
        </div>
        <p class="form-error" id="holiday-error" role="alert" hidden></p>
        <div class="inline-actions">
          <button type="button" class="btn btn-primary" data-action="save-holiday" data-confirm="1">${T('保存并确认', 'Save and confirm')}</button>
          <button type="button" class="btn" data-action="save-holiday" data-confirm="0">${T('保存为草稿', 'Save as draft')}</button>
          <button type="button" class="btn btn-danger-text" data-action="clear-holiday">${T('清空该年', 'Clear this year')}</button>
          <span class="hint">${T('新的一年安排通常在前一年年末公布；每年 12 月 31 日会提醒录入下一年。', "The next year's schedule is usually published at the end of the previous year; you will be reminded on December 31 each year to enter it.")}</span>
        </div>
      </form>`;
  }

  function showHolidayError(msg) {
    const el = $('#holiday-error');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }
  function hideHolidayError() {
    const el = $('#holiday-error');
    if (el) el.hidden = true;
  }

  function buildHolidayPayload(year, draft, confirmed) {
    const holidays = [];
    // 批次 C25：节假日条目由用户自定义 —— 按条目数组收集，空名称空行允许存在（直接跳过）
    const entries = draft && Array.isArray(draft.entries) ? draft.entries : [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i] || {};
      const name = String(entry.name || '').trim();
      const label = name || `第 ${i + 1} 个节假日`;
      const labelEn = name || `holiday ${i + 1}`;
      const filled = [];
      const ranges = Array.isArray(entry.ranges) ? entry.ranges : [];
      for (let j = 0; j < ranges.length; j++) {
        const rg = ranges[j] || {};
        const start = String(rg.start || '').trim();
        const end = String(rg.end || '').trim();
        if (!start && !end) continue;
        if (!start || !end)
          throw new Error(
            T(
              `「${label}」第 ${j + 1} 个时段只填了一半，请补全开始和结束日期`,
              `"${labelEn}": period ${j + 1} is only half filled in. Please fill in both the start and end dates.`,
            ),
          );
        if (end < start)
          throw new Error(T(`「${label}」的结束日期不能早于开始日期`, `The end date of "${labelEn}" cannot be earlier than the start date.`));
        if (start.slice(0, 4) !== String(year) || end.slice(0, 4) !== String(year))
          throw new Error(T(`「${label}」的日期必须在 ${year} 年内`, `The dates of "${labelEn}" must be within ${year}.`));
        filled.push({ start, end });
      }
      if (!name && !filled.length) continue;
      if (!name)
        throw new Error(
          T(
            `第 ${i + 1} 个节假日缺少名称，请填写名称或删除该行`,
            `Holiday ${i + 1} has no name. Please enter a name or delete that row.`,
          ),
        );
      if (name.length > 20)
        throw new Error(T(`节假日名称「${name}」超过 20 字，请缩短`, `The holiday name "${name}" exceeds 20 characters. Please shorten it.`));
      for (const rg of filled) holidays.push({ name, start: rg.start, end: rg.end });
    }
    if (confirmed && holidays.length === 0)
      throw new Error(T('确认时至少需要填写一条节假日', 'At least one holiday is required to confirm.'));
    const workdays = Array.from(new Set((draft.workdays || []).map((s) => String(s).trim()).filter(Boolean))).sort();
    for (const w of workdays) {
      if (w.slice(0, 4) !== String(year))
        throw new Error(T(`调休上班日 ${w} 不在 ${year} 年内`, `Make-up workday ${w} is not within ${year}.`));
    }
    const country = String((draft && draft.country) || '').trim().slice(0, 40);
    const sourceUrl = typeof (draft && draft.sourceUrl) === 'string' ? draft.sourceUrl.trim().slice(0, 500) : '';
    return { holidays, workdays, confirmed, country, sourceUrl };
  }

  async function saveHoliday(confirmed) {
    const form = document.getElementById('holiday-form');
    if (!form) return;
    const year = Number(form.dataset.year);
    hideHolidayError();
    let payload;
    try {
      const draft = readHolidayForm(form);
      payload = buildHolidayPayload(year, draft, confirmed);
    } catch (err) {
      showHolidayError(err.message);
      return;
    }
    try {
      const res = await api(`/api/holidays/${year}`, { method: 'PUT', body: payload });
      skipHolidayCapture = true;
      delete state.holidayDrafts[year];
      const missing = confirmed && res && Array.isArray(res.missingStatutory) ? res.missingStatutory : [];
      if (missing.length) {
        showToast(
          T(
            `${year} 年节假日已保存并确认（提示：还缺常见节假日 ${missing.join('、')}）`,
            `${year} holidays saved and confirmed (note: still missing common holidays: ${missing.join(', ')})`,
          ),
        );
      } else {
        showToast(
          confirmed
            ? T(`${year} 年节假日已保存并确认`, `${year} holidays saved and confirmed`)
            : T(`${year} 年节假日草稿已保存`, `${year} holiday draft saved`),
        );
      }
      await load();
      skipHolidayCapture = false;
    } catch (err) {
      skipHolidayCapture = false;
      showHolidayError(err.message || T('保存失败', 'Save failed'));
    }
  }

  // ---------- 设置页 ----------
  function deliveryStatus(rec) {
    if (rec.status === 'sent') return { text: T('已发送', 'Sent'), cls: 'badge-success' };
    if (rec.status === 'retry') return { text: T('待重试', 'Retry pending'), cls: 'badge-warning' };
    if (rec.status === 'failed' && (rec.attempts || 0) < 3) return { text: T('待重试', 'Retry pending'), cls: 'badge-warning' };
    if (rec.status === 'failed') return { text: T('发送失败', 'Send failed'), cls: 'badge-danger' };
    return { text: rec.status || '', cls: '' };
  }

  function settingsHtml() {
    const d = state.data;
    const s = d.settings;
    const meta = d.meta;
    const remoteManaged = isRemoteManaged();
    const installed = !!(meta.scheduler && meta.scheduler.installed);
    const deliveries = d.deliveries || [];
    const deliveryRows = deliveries.length
      ? deliveries
          .map((rec) => {
            const st = deliveryStatus(rec);
            const canRetry = rec.status === 'failed' || rec.status === 'retry';
            return `<tr>
              <td class="mono" style="white-space:nowrap">${esc(fmtDateTime(rec.lastAttemptAt || rec.sentAt))}</td>
              <td><div>${esc(rec.title || '')}</div><div class="muted small">${esc(rec.summary || '')}</div>${rec.error ? `<div class="err">${esc(rec.error)}</div>` : ''}</td>
              <td><span class="badge ${st.cls}">${esc(st.text)}</span></td>
              <td>${rec.attempts || 0}</td>
              <td>${canRetry ? `<button type="button" class="btn btn-sm" data-action="retry-delivery" data-key="${esc(rec.key)}">${T('重试', 'Retry')}</button>` : ''}</td>
            </tr>`;
          })
          .join('')
      : `<tr><td colspan="5" class="muted">${T('还没有发送记录。安装后台发送器后，发送结果会记录在这里。', 'No delivery records yet. Once the background sender is installed, send results are recorded here.')}</td></tr>`;

    const defaultWeekend = s.defaultWeekendPolicy || s.defaultPolicy || 'advance';
    const defaultHoliday = s.defaultHolidayPolicy || s.defaultPolicy || 'advance';
    // 批次 C24：周末日（按天自定义；缺省回退默认 [0,6] = 周六 + 周日）
    const weekendDaysRaw = Array.isArray(s.weekendDays) ? s.weekendDays : DEFAULT_WEEKEND_DAYS;
    const weekendDaySet = new Set(
      weekendDaysRaw.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6),
    );
    // 记录 #6：每周健康汇总设置（缺省兜底为 每周日 20:00 开启）
    const wsRaw = s.weeklySummary && typeof s.weeklySummary === 'object' ? s.weeklySummary : {};
    const ws = {
      enabled: wsRaw.enabled !== false,
      day: Number.isInteger(wsRaw.day) && wsRaw.day >= 0 && wsRaw.day <= 6 ? wsRaw.day : 0,
      time: isValidTimeStr(wsRaw.time) ? wsRaw.time : '20:00',
    };
    const weekdayOptions = (selected) =>
      WEEKDAY_NAMES.map((n, i) => `<option value="${i}"${i === selected ? ' selected' : ''}>${weekdayName(i)}</option>`).join('');
    const singleOptions = (selected, values) =>
      values
        .map(
          (p) =>
            `<option value="${p}"${selected === p ? ' selected' : ''}>${T(SINGLE_POLICY_LABELS[p] || p, SINGLE_POLICY_LABELS_EN[p] || p)}</option>`,
        )
        .join('');
    // 记录 #16：云端连接（host/user 来自本机 remote.json，端口/模式来自 remote 响应或 settings.deployment）
    const portOr = (v, fb) => {
      const n = Number(v);
      return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fb;
    };
    const rc = state.remoteConfig || {};
    const rcRemote = rc.remote && typeof rc.remote === 'object' ? rc.remote : {};
    const rcDeploy = (rc.deployment && typeof rc.deployment === 'object' ? rc.deployment : null) || s.deployment || {};
    const deployMode = rcDeploy.mode === 'local' ? 'local' : 'cloud';
    const remoteHost = typeof rcRemote.host === 'string' ? rcRemote.host : '';
    const remoteUser = typeof rcRemote.user === 'string' ? rcRemote.user : '';
    const remoteSshPort = portOr(rcRemote.sshPort ?? rcDeploy.sshPort, 22);
    const remoteLocalPort = portOr(rcRemote.localPort ?? rcDeploy.localPort, 8787);
    const remoteRemotePort = portOr(rcRemote.remotePort ?? rcDeploy.remotePort, 8787);
    // 批次 C14：数据存储位置（GET /api/datadir；未加载到时退回 meta.dataRoot 只读展示）
    const ddi = state.datadirInfo;
    const ddCurrent = (ddi && ddi.current) || meta.dataRoot;
    const ddDefault = (ddi && ddi.defaultDir) || '';
    const ddSource = (ddi && ddi.source) || 'default';
    const ddSourceLabel =
      ddSource === 'file'
        ? T('自定义（data-root.txt）', 'Custom (data-root.txt)')
        : ddSource === 'env' || ddSource === 'runtime'
          ? T('由环境变量/运行环境指定', 'Set by environment variable / runtime')
          : T('默认位置', 'Default location');
    const ddEditable = ddi ? ddi.editable !== false && !ddi.envControlled && !remoteManaged : false;
    const ddPending = (ddi && ddi.pendingDir) || ddCurrent;
    const ddPendingRestart = !!(ddi && (ddi.pendingRestart || ddi.restartRequired));
    const ddInputValue = ddPending || ddCurrent;

    return `<header class="page-head">
        <div><h1>${T('设置', 'Settings')}</h1><div class="page-desc">${T('默认提醒规则、后台发送器与数据备份。', 'Default reminder rules, background sender and data backup.')}</div></div>
      </header>

      <section class="settings-card" aria-labelledby="set-defaults">
        <div class="card-head"><h2 id="set-defaults">${T('默认提醒规则', 'Default rules')}</h2></div>
        <div class="settings-grid">
          <div class="field"><label for="set-default-time">${T('默认发送时刻', 'Default send time')}</label><input id="set-default-time" class="input" type="time" value="${esc(s.defaultTime)}" /></div>
          <div class="field"><label for="set-default-weekend">${T('默认周末避让', 'Default weekend adjustment')}</label><select id="set-default-weekend" class="input">${singleOptions(defaultWeekend, WEEKEND_POLICY_VALUES)}</select></div>
          <div class="field"><label for="set-default-holiday">${T('默认法定节假日避让', 'Default public holiday adjustment')}</label><select id="set-default-holiday" class="input">${singleOptions(defaultHoliday, HOLIDAY_POLICY_VALUES)}</select></div>
          <div class="field"><label for="set-catchup">${T('跨天补发（天）', 'Catch-up after missed days')}</label><input id="set-catchup" class="input" type="number" min="0" max="7" step="1" value="${esc(s.catchupDays)}" /><span class="hint">${T('0 = 只在计划当天发送；1–7 = 开机后 N 天内补发并标注。', '0 = only send on the planned day; 1–7 = catch up within N days after startup and mark it.')}</span></div>
          <div class="field"><label for="set-annual-time">${T('年度录入提醒时刻', 'Yearly holiday entry reminder time')}</label><input id="set-annual-time" class="input" type="time" value="${esc(s.annualPromptTime)}" /></div>
        </div>
        <div class="field"><label for="set-annual-dates">${T('年度录入提醒日期（MM-DD，逗号分隔）', 'Yearly holiday entry reminder dates (MM-DD, comma separated)')}</label><input id="set-annual-dates" class="input" type="text" value="${esc((s.annualPromptDates || []).join(', '))}" placeholder="12-31, 12-01" spellcheck="false" /><span class="hint">${T('默认每年 12 月 31 日提醒录入下一年节假日；未确认时的每周一追催只到每年 10 月 8 日（此后当年已无法定节假日，不再提示当年）。', "By default you are reminded on December 31 each year to enter the next year's holidays; the weekly Monday follow-up stops after October 8 each year (no public holidays remain in the current year after that, so it is no longer prompted).")}</span></div>
        <div class="field"><label>${T('周末（按天自定义）', 'Weekend (custom by day)')}</label><div class="weekday-checks weekend-checks">${WEEKEND_DAY_ORDER.map(
          (d) => `<label class="check"><input type="checkbox" class="set-weekend-day" id="set-weekend-${d}" value="${d}"${weekendDaySet.has(d) ? ' checked' : ''} /> ${T(WEEKDAY_NAMES[d], WEEKDAY_NAMES_EN[d])}</label>`,
        ).join('')}</div><span class="hint">${T('选中的星期算「周末」：到期日落在周末时按「默认周末避让」调整，也用于判断工作日；默认周六和周日。不能 7 天全选（至少要留 1 个工作日）。', 'The selected weekdays count as the weekend: a due date that falls on a weekend is adjusted by "Default weekend adjustment", and they are also used to decide workdays; Saturday and Sunday by default. You cannot select all 7 days (at least 1 workday must remain).')}</span></div>
        <p class="hint">${T('工作日判定：不在所选「周末」日内、且不在节假日表内的日期算工作日；调休上班日算工作日；普通周末与法定节假日都算非工作日。常规提醒的到期日分别按「默认周末避让」「默认法定节假日避让」调整；即选择「提前」或「顺延」到最近工作日，顺延不设上限；未录入节假日表的年份不调整并注明。证件沿用旧版单一避让策略（随「默认法定节假日避让」同步保存）。每个提醒可单独覆盖。', 'Workdays: a date that is not on one of the selected weekend days and not in the holiday table counts as a workday; make-up workdays count as workdays; ordinary weekends and public holidays do not. General reminder due dates are adjusted by "Default weekend adjustment" and "Default public holiday adjustment" respectively — that is, moved to the nearest workday earlier or later, with no limit when moving later; years without a holiday table are not adjusted and are noted. Documents keep the legacy single adjustment policy (saved together with "Default public holiday adjustment"). Each reminder can override these.')}</p>
        <p class="hint">${T('「到期日避让」与「提醒点避让」是两个独立开关：到期日避让后，提醒点可能落在到期日之后；出现这种情况时，提醒卡片和规则旁会有告警提示，可把提醒点也改为提前避让，或调小提前天数。', '"Due-date adjustment" and "reminder time adjustment" are two independent switches: after a due date is adjusted, the reminder time may fall after the due date; when that happens a warning appears on the reminder card and next to the rules, and you can either also move the reminder time earlier or reduce the days before.')}</p>
        <h3 class="settings-sub-head">${T('每周健康汇总', 'Weekly health summary')}</h3>
        <label class="check"><input type="checkbox" id="set-weekly-enabled"${ws.enabled ? ' checked' : ''} /> ${T('每周发送一次健康执行情况汇总', 'Send a weekly summary of health progress')}</label>
        <div class="settings-grid">
          <div class="field"><label for="set-weekly-day">${T('汇总星期', 'Summary day')}</label><select id="set-weekly-day" class="input">${weekdayOptions(ws.day)}</select></div>
          <div class="field"><label for="set-weekly-time">${T('汇总时刻', 'Summary time')}</label><input id="set-weekly-time" class="input" type="time" value="${esc(ws.time)}" /></div>
        </div>
        <p class="hint">${T('在选定的星期与时刻，把这一周所有健康提醒的执行情况汇总成一条消息发送；已关闭「参与每周汇总」的健康提醒不计入。与上面的默认规则一起，点下方「保存默认设置」保存。', 'On the selected weekday and time, all health reminders for the week are combined into one summary message; health reminders that turned off "Include in weekly summary" are not counted. It is saved together with the default rules above by clicking "Save default settings" below.')}</p>
        <div class="inline-actions"><button type="button" class="btn btn-primary" data-action="save-settings">${T('保存默认设置', 'Save default settings')}</button></div>
      </section>

      <section class="settings-card" aria-labelledby="set-remote">
        <div class="card-head"><h2 id="set-remote">${T('云端连接', 'Cloud connection')}</h2></div>
        <p class="hint">${T('此处配置的云端主机 / SSH 用户用于生成打开界面的 SSH 隧道命令（get_ui_launch_info）；若界面已在云端运行，这里通常由 AI Agent 写入，无需手动改。', 'The cloud host / SSH user configured here is used to build the SSH tunnel command for opening the UI (get_ui_launch_info). If the UI is already running in the cloud, this is normally written by the AI Agent — no need to edit it manually.')}</p>
        <div class="settings-grid">
          <div class="field"><label for="set-deploy-mode">${T('打开界面方式', 'How to open the UI')}</label><select id="set-deploy-mode" class="input"><option value="cloud"${deployMode === 'cloud' ? ' selected' : ''}>${T('云端（需要 SSH 隧道）', 'Cloud (needs an SSH tunnel)')}</option><option value="local"${deployMode === 'local' ? ' selected' : ''}>${T('本机直接打开', 'Open directly on this computer')}</option></select></div>
          <div class="field"><label for="set-remote-host">${T('云端主机', 'Cloud host')}</label><input id="set-remote-host" class="input" type="text" value="${esc(remoteHost)}" placeholder="${T('云端主机地址', 'Cloud host address')}" spellcheck="false" autocomplete="off" /></div>
          <div class="field"><label for="set-remote-user">${T('SSH 用户', 'SSH user')}</label><input id="set-remote-user" class="input" type="text" value="${esc(remoteUser)}" placeholder="${T('例如 ubuntu', 'e.g. ubuntu')}" spellcheck="false" autocomplete="off" /><span class="hint">${T('主机与用户名仅保存在本机，不写入同步的设置文件。', 'The host and user name are stored only on this computer and are not written to the synced settings file.')}</span></div>
          <div class="field"><label for="set-remote-ssh-port">${T('SSH 端口', 'SSH port')}</label><input id="set-remote-ssh-port" class="input" type="number" min="1" max="65535" step="1" value="${remoteSshPort}" /></div>
          <div class="field"><label for="set-remote-local-port">${T('本地端口', 'Local port')}</label><input id="set-remote-local-port" class="input" type="number" min="1" max="65535" step="1" value="${remoteLocalPort}" /></div>
          <div class="field"><label for="set-remote-remote-port">${T('远端端口', 'Remote port')}</label><input id="set-remote-remote-port" class="input" type="number" min="1" max="65535" step="1" value="${remoteRemotePort}" /></div>
        </div>
        <p class="hint">${T('模式为「云端」时需先填写云端主机与 SSH 用户（也可由环境变量 WANNENG_REMOTE_HOST、WANNENG_REMOTE_USER 提供）。访问令牌不会保存在页面或启动脚本里，启动脚本应在运行时读取环境变量 WANNENG_API_TOKEN。改完请点下方「保存云端连接」。', 'In "Cloud" mode you need to fill in the cloud host and SSH user first (they can also come from the environment variables WANNENG_REMOTE_HOST and WANNENG_REMOTE_USER). The access token is never stored in the page or the launcher script; the launcher should read the WANNENG_API_TOKEN environment variable at runtime. After editing, click "Save cloud connection" below.')}</p>
        <div class="inline-actions"><button type="button" class="btn btn-primary" data-action="save-remote">${T('保存云端连接', 'Save cloud connection')}</button></div>
        <p class="form-status" id="remote-status" role="status"></p>
      </section>

      <section class="settings-card" aria-labelledby="set-scheduler">
        <div class="card-head"><h2 id="set-scheduler">${T('后台发送器', 'Background sender')}</h2><span class="badge ${installed ? 'badge-success' : 'badge-warning'}">${installed ? T('已安装', 'Installed') : T('未安装', 'Not installed')}</span></div>
        ${remoteManaged ? `<div class="alert alert-accent" role="status">${ICONS.alert}<span class="alert-text">${T('当前运行环境不是 Windows（如云端服务器），不支持系统计划任务，因此无法在这里安装 / 卸载后台发送器。如已使用 AI Agent 建立定时提醒的发送，请忽略此项。', 'This environment is not Windows (e.g. a cloud server), so system scheduled tasks are not supported and the background sender cannot be installed or removed here. If you already set up scheduled delivery through an AI Agent, you can ignore this notice.')}</span></div>` : ''}
        <dl class="kv">
          <dt>${T('任务名称', 'Task name')}</dt><dd>${esc((meta.scheduler && meta.scheduler.taskName) || T('万能提醒-后台发送器', 'Wanneng Reminder Background Sender'))}</dd>
          <dt>${T('运行方式', 'How it runs')}</dt><dd>${T('登录后 1 分钟启动，此后每 10 分钟检查一次；隐藏窗口运行，结果写入发送记录。', 'Starts 1 minute after sign-in, then checks every 10 minutes; it runs in a hidden window and writes results to the delivery log.')}</dd>
          <dt>${T('运行前提', 'Requirements')}</dt><dd>${T('电脑开机并登录当前 Windows 账户。关机或没网时不发送；开机后同一天内会照发，跨天按上面的「跨天补发」设置处理。', 'The computer must be on and signed in to the current Windows account. Nothing is sent while the computer is off or offline; once it starts up, same-day sends still go out, and missed days follow the "Catch-up after missed days" setting above.')}</dd>
          <dt>${T('Node 运行时', 'Node runtime')}</dt><dd class="mono">${esc(meta.nodePath || T('未找到', 'Not found'))}</dd>
        </dl>
        <div class="inline-actions">
          <button type="button" class="btn ${installed ? '' : 'btn-primary'}" data-action="install-scheduler"${remoteManaged ? ' disabled' : ''}>${installed ? T('修复 / 更新定时任务', 'Repair / update scheduled task') : T('安装定时任务', 'Install scheduled task')}</button>
          <button type="button" class="btn" data-action="run-notifier"${remoteManaged ? ' disabled' : ''}>${ICONS.play}<span>${T('立即检查并发送', 'Check and send now')}</span></button>
          <button type="button" class="btn btn-danger-text" data-action="uninstall-scheduler" ${installed && !remoteManaged ? '' : 'disabled'}>${T('卸载定时任务', 'Uninstall scheduled task')}</button>
        </div>
        <p class="form-status" id="scheduler-status" role="status"></p>
      </section>

      <section class="settings-card" aria-labelledby="set-data">
        <div class="card-head"><h2 id="set-data">${T('数据与备份', 'Data and backup')}</h2></div>
        <dl class="kv">
          <dt>${T('数据目录', 'Data folder')}</dt><dd class="mono">${esc(meta.dataRoot)}</dd>
          <dt>${T('密钥位置', 'Key location')}</dt><dd class="mono">${esc(meta.keyFile)}</dd>
          <dt>${T('最近备份', 'Latest backup')}</dt><dd>${s.lastBackupAt ? esc(fmtDateTime(s.lastBackupAt)) : T('尚未备份', 'No backup yet')}</dd>
        </dl>
        <p class="hint">${T('照片、证件号码等敏感内容均以 AES-256-GCM 加密后再写入数据目录；同步盘只会同步到密文。密钥和设置文件只保存在本机，丢失后加密数据无法恢复，建议抄录一份恢复密钥妥善保管。', 'Sensitive content such as photos and document numbers is encrypted with AES-256-GCM before being written to the data folder, so a synced drive only ever receives ciphertext. The key and settings files stay on this computer; if they are lost the encrypted data cannot be recovered, so copy down the recovery key and keep it safe.')}</p>
        <div class="inline-actions">
          <button type="button" class="btn" data-action="backup-now">${T('立即备份', 'Back up now')}</button>
          <button type="button" class="btn" data-action="export-key">${T('查看恢复密钥', 'View recovery key')}</button>
        </div>
        <div id="key-export-wrap" hidden>
          <pre class="key-box" id="key-export-box"></pre>
          <div class="inline-actions" style="margin-top:8px"><button type="button" class="btn btn-sm" data-action="copy-key">${ICONS.copy}<span>${T('复制', 'Copy')}</span></button></div>
        </div>
      </section>

      <section class="settings-card" aria-labelledby="set-datadir">
        <div class="card-head"><h2 id="set-datadir">${T('数据存储位置', 'Data storage location')}</h2></div>
        ${remoteManaged ? `<div class="alert alert-accent" role="status">${ICONS.alert}<span class="alert-text">${T('本页面运行在远程 / 云端环境，数据目录由服务器上的配置决定；如需更改，请通过 AI Agent 或服务器终端修改，并在服务器上重启万能提醒后生效。下方控件已禁用。', 'This page is running in a remote / cloud environment: the data folder is determined by the configuration on the server. To change it, ask the AI Agent or edit it from a server terminal, then restart Wanneng Reminder on the server for it to take effect. The controls below are disabled.')}</span></div>` : ''}
        <dl class="kv">
          <dt>${T('当前数据目录', 'Current data folder')}</dt><dd class="mono">${esc(ddCurrent)}</dd>
          <dt>${T('默认目录', 'Default folder')}</dt><dd class="mono">${esc(ddDefault || T('（暂未获取）', '(not available yet)'))}</dd>
          <dt>${T('目录来源', 'Folder source')}</dt><dd>${esc(ddSourceLabel)}</dd>
        </dl>
        ${ddPendingRestart ? `<div class="alert alert-accent" role="status">${ICONS.alert}<span class="alert-text">${T('已保存新目录：', 'New folder saved: ')}<span class="mono">${esc(ddPending)}</span>${T('（重启万能提醒后生效）', ' (takes effect after restarting Wanneng Reminder)')}</span></div>` : ''}
        ${
          !ddi
            ? `<p class="hint">${T('暂时无法读取数据目录设置，请刷新页面后重试。', 'Cannot read the data folder settings right now. Please refresh the page and try again.')}</p>`
            : ddEditable
            ? `<div class="field">
            <label for="set-datadir-path">${T('更改数据目录', 'Change data folder')}</label>
            <input id="set-datadir-path" class="input" type="text" value="${esc(ddInputValue)}" placeholder="${T('例如 D:\\万能提醒', 'e.g. D:\\Wanneng Reminder')}" spellcheck="false" autocomplete="off" />
            <span class="hint">${T('请填写电脑上已存在、可写入的文件夹完整路径（例如 D:\\万能提醒）。', 'Enter the full path of an existing, writable folder on this computer (e.g. D:\\万能提醒).')}</span>
          </div>
          <label class="check"><input type="checkbox" id="set-datadir-copy" checked /> ${T('同时把当前目录的数据复制到新目录', 'Also copy the data from the current folder to the new folder')}</label>
          <p class="hint">${T('复制内容：提醒、节假日、打卡、完成记录、发送记录、加密照片、数据表格文件；不复制备份与工具脚本。目标目录已有数据时不会覆盖，会提示换目录或取消勾选。旧目录的数据不会被删除，改回旧路径可再次读取。', 'Copied: reminders, holidays, check-ins, completion records, delivery log, encrypted photos and data table files; backups and tool scripts are not copied. Existing data in the target folder is never overwritten — you will be asked to pick another folder or to untick the box. Data in the old folder is not deleted, and switching back to the old path reads it again.')}</p>
          <div class="inline-actions">
            <button type="button" class="btn btn-primary" data-action="change-datadir">${T('保存目录', 'Save folder')}</button>
            <button type="button" class="btn" data-action="reset-datadir">${T('恢复默认', 'Restore default')}</button>
          </div>`
            : remoteManaged
            ? `<p class="hint">${T('当前页面运行在远程 / 云端环境，数据目录由服务器上的配置决定，无法在界面修改；请通过 AI Agent 或服务器终端处理。', 'This page is running in a remote / cloud environment: the data folder is determined by the server configuration and cannot be changed here. Use the AI Agent or a server terminal instead.')}</p>`
            : `<p class="hint">${T(`当前由环境变量或运行环境指定，界面无法修改（${esc(ddCurrent)}）。如需更改，请修改环境变量 WANNENG_DATA_DIR 或移除该环境变量后再试。`, `Currently set by an environment variable or the runtime and cannot be changed here (${esc(ddCurrent)}). To change it, edit or remove the WANNENG_DATA_DIR environment variable and try again.`)}</p>`
        }
        <p class="hint">${T('更改后需要重启万能提醒（关闭后重新打开）才生效。提醒内容、备注等文本在数据目录内是明文（照片、数据表格、证件号加密），如放在同步盘/共享盘请注意。', 'A change takes effect after restarting Wanneng Reminder (close and reopen it). Text such as reminder content and notes is stored in plain text in the data folder (photos, data tables and document numbers are encrypted), so be careful if you keep it on a synced or shared drive.')}</p>
      </section>

      <section class="settings-card" aria-labelledby="set-history">
        <div class="card-head"><h2 id="set-history">${T('发送记录', 'Delivery log')}</h2><button type="button" class="btn btn-sm" data-action="run-notifier">${ICONS.play}<span>${T('立即检查并发送', 'Check and send now')}</span></button></div>
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>${T('最近尝试', 'Last attempt')}</th><th>${T('内容', 'Content')}</th><th>${T('状态', 'Status')}</th><th>${T('尝试', 'Attempts')}</th><th>${T('操作', 'Actions')}</th></tr></thead>
            <tbody>${deliveryRows}</tbody>
          </table>
        </div>
      </section>`;
  }

  function setStatus(selector, text, kind) {
    const el = $(selector);
    if (!el) return;
    el.textContent = text;
    el.className = `form-status${kind ? ` ${kind}` : ''}`;
  }

  // 批次 C14：保存新的数据目录（可选同时把当前目录的数据复制到新目录）；写入 data-root.txt，重启后生效
  async function changeDatadir(btn) {
    const path = ($('#set-datadir-path')?.value || '').trim();
    const copyData = !!$('#set-datadir-copy')?.checked;
    if (!path) {
      showToast(T('请填写数据目录路径', 'Please enter a data folder path'), 'error');
      return;
    }
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/datadir', { method: 'PUT', body: { path, copyData } });
      if (res && res.ok) {
        state.datadirInfo = res;
        showToast(
          res.copied
            ? T('目录已保存，重启万能提醒后生效，数据已复制', 'Folder saved. It takes effect after restarting Wanneng Reminder; data has been copied.')
            : T('目录已保存，重启万能提醒后生效', 'Folder saved. It takes effect after restarting Wanneng Reminder.'),
        );
        renderApp();
      } else {
        showToast(T('保存目录失败', 'Failed to save the folder'), 'error');
      }
    } catch (err) {
      showToast(err.message || T('保存目录失败', 'Failed to save the folder'), 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // 批次 C14：恢复默认数据目录（删除 data-root.txt，重启后生效）
  async function resetDatadir(btn) {
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/datadir', { method: 'PUT', body: { reset: true } });
      if (res && res.ok) {
        state.datadirInfo = res;
        showToast(
          res.pendingRestart || res.restartRequired
            ? T('已恢复默认目录，重启万能提醒后生效', 'Restored the default folder. It takes effect after restarting Wanneng Reminder.')
            : T('已恢复默认目录', 'Restored the default folder.'),
        );
        renderApp();
      } else {
        showToast(T('恢复默认目录失败', 'Failed to restore the default folder'), 'error');
      }
    } catch (err) {
      showToast(err.message || T('恢复默认目录失败', 'Failed to restore the default folder'), 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function saveSettings() {
    const defaultWeekendPolicy = $('#set-default-weekend')?.value || 'advance';
    const defaultHolidayPolicy = $('#set-default-holiday')?.value || 'advance';
    // 旧版 defaultPolicy 只接受 none/advance/delay（证件仍走旧逻辑）；法定节假日选同星期策略时按方向映射
    const legacyDefaultPolicy = ['none', 'advance', 'delay'].includes(defaultHolidayPolicy)
      ? defaultHolidayPolicy
      : defaultHolidayPolicy === 'delayWeekday'
        ? 'delay'
        : 'advance';
    const wsDayNum = Number($('#set-weekly-day')?.value);
    // 批次 C24：周末日（按天自定义）—— 勾满 7 天没有工作日，前端先拦下不提交
    const weekendDays = $$('.set-weekend-day')
      .filter((x) => x.checked)
      .map((x) => Number(x.value))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
    if (weekendDays.length >= 7) {
      showToast(T('周末不能选满 7 天，至少保留 1 个工作日', 'You cannot select all 7 days as the weekend; keep at least 1 workday.'), 'error');
      return;
    }
    const weekendDaysSorted = Array.from(new Set(weekendDays)).sort((a, b) => a - b);
    const body = {
      defaultTime: ($('#set-default-time')?.value || '').trim(),
      defaultPolicy: legacyDefaultPolicy,
      defaultWeekendPolicy,
      defaultHolidayPolicy,
      weekendDays: weekendDaysSorted,
      catchupDays: Number($('#set-catchup')?.value),
      annualPromptTime: ($('#set-annual-time')?.value || '').trim(),
      annualPromptDates: ($('#set-annual-dates')?.value || '')
        .split(/[,，\s]+/)
        .map((x) => x.trim())
        .filter(Boolean),
      weeklySummary: {
        enabled: !!$('#set-weekly-enabled')?.checked,
        day: Number.isInteger(wsDayNum) && wsDayNum >= 0 && wsDayNum <= 6 ? wsDayNum : 0,
        time: ($('#set-weekly-time')?.value || '').trim() || '20:00',
      },
    };
    try {
      // 批次 C20：这里只保存默认设置；云端连接改由「云端连接」卡片自己的「保存云端连接」按钮保存（saveRemote）
      await api('/api/settings', { method: 'PUT', body });
      showToast(T('默认设置已保存', 'Default settings saved.'));
      await load();
    } catch (err) {
      showToast(err.message || T('保存失败', 'Save failed'), 'error');
    }
  }

  // 批次 C20：云端连接单独保存（host/user 写本机 remote.json，端口/模式同步进 settings.deployment）
  async function saveRemote(btn) {
    const remoteBody = {
      mode: $('#set-deploy-mode')?.value === 'local' ? 'local' : 'cloud',
      host: ($('#set-remote-host')?.value || '').trim(),
      user: ($('#set-remote-user')?.value || '').trim(),
      sshPort: Number($('#set-remote-ssh-port')?.value),
      localPort: Number($('#set-remote-local-port')?.value),
      remotePort: Number($('#set-remote-remote-port')?.value),
    };
    if (btn) btn.disabled = true;
    setStatus('#remote-status', T('正在保存云端连接…', 'Saving cloud connection…'), '');
    try {
      const res = await api('/api/remote', { method: 'PUT', body: remoteBody });
      const remote = res && res.remote && typeof res.remote === 'object' ? res.remote : {};
      const deployment = res && res.deployment && typeof res.deployment === 'object' ? res.deployment : null;
      // 与 loadRemoteConfig 保持同一形状：settingsHtml 读取 rc.remote 与 rc.deployment
      state.remoteConfig = { ok: true, remote, deployment };
      setStatus('#remote-status', '', '');
      showToast(T('云端连接已保存', 'Cloud connection saved.'));
      await load();
    } catch (err) {
      const msg = err.message || T('保存云端连接失败', 'Failed to save the cloud connection');
      setStatus('#remote-status', msg, 'error');
      showToast(msg, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function installScheduler() {
    setStatus('#scheduler-status', T('正在安装定时任务…', 'Installing the scheduled task…'), '');
    try {
      await api('/api/scheduler/install', { method: 'POST' });
      showToast(T('后台发送器已安装：登录后 1 分钟启动，每 10 分钟检查一次', 'Background sender installed: it starts 1 minute after sign-in and checks every 10 minutes.'));
      await load();
    } catch (err) {
      setStatus('#scheduler-status', err.message || T('安装失败', 'Installation failed'), 'error');
    }
  }

  async function uninstallScheduler() {
    const ok = await confirmDialog({
      title: T('卸载定时任务', 'Uninstall scheduled task'),
      message: T(
        '卸载后关闭本页就不会再自动发送提醒。确定卸载吗？',
        'Once uninstalled, closing this page means reminders are no longer sent automatically. Uninstall now?',
      ),
      confirmText: T('卸载', 'Uninstall'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api('/api/scheduler/uninstall', { method: 'POST' });
      showToast(T('已卸载定时任务', 'Scheduled task uninstalled.'));
      await load();
    } catch (err) {
      setStatus('#scheduler-status', err.message || T('卸载失败', 'Uninstall failed'), 'error');
    }
  }

  async function runNotifierNow() {
    setStatus('#scheduler-status', T('正在检查并发送…', 'Checking and sending…'), '');
    try {
      const res = await api('/api/notifier/run', { method: 'POST' });
      const sm = res.summary || {};
      let msg;
      if (sm.reason === 'webhook_not_configured') msg = T('未配置推送通道，无法发送。', 'No push channel is configured, so nothing can be sent.');
      else if (!sm.sent && !sm.failed) msg = T('已检查：当前没有到点需要发送的提醒。', 'Checked: no reminder is due for sending right now.');
      else
        msg = T(
          `已检查：发送 ${sm.sent || 0} 条${sm.failed ? `，失败 ${sm.failed} 条` : ''}${sm.errors && sm.errors.length ? `（${sm.errors[0]}）` : ''}`,
          `Checked: sent ${sm.sent || 0}${sm.failed ? `, failed ${sm.failed}` : ''}${sm.errors && sm.errors.length ? ` (${sm.errors[0]})` : ''}`,
        );
      setStatus('#scheduler-status', msg, sm.failed ? 'error' : 'ok');
      showToast(msg, sm.failed ? 'error' : 'ok');
      await load();
    } catch (err) {
      setStatus('#scheduler-status', err.message || T('执行失败', 'Run failed'), 'error');
    }
  }

  async function backupNow() {
    try {
      const res = await api('/api/backup', { method: 'POST' });
      showToast(T(`已备份：${res.name}`, `Backed up: ${res.name}`));
      await load();
    } catch (err) {
      showToast(err.message || T('备份失败', 'Backup failed'), 'error');
    }
  }

  async function exportKey() {
    try {
      const res = await api('/api/key/export');
      const wrap = $('#key-export-wrap');
      const box = $('#key-export-box');
      if (!wrap || !box) return;
      box.textContent = T(
        `万能提醒 恢复密钥（Base64，请离线妥善保管）\n${res.keyBase64}\n\n原密钥文件位置：${res.keyFile}\n提示：换电脑时把此密钥写入新机的同名密钥文件，再同步数据目录即可解密。`,
        `Wanneng Reminder recovery key (Base64 — keep it offline and safe)\n${res.keyBase64}\n\nOriginal key file: ${res.keyFile}\nTip: when moving to a new computer, write this key into a file with the same name on the new machine, then sync the data folder to decrypt.`,
      );
      wrap.hidden = false;
    } catch (err) {
      showToast(err.message || T('读取密钥失败', 'Failed to read the key'), 'error');
    }
  }

  async function copyKey() {
    const box = $('#key-export-box');
    if (!box) return;
    try {
      await navigator.clipboard.writeText(box.textContent || '');
      showToast(T('恢复密钥已复制', 'Recovery key copied.'));
    } catch {
      showToast(T('复制失败，请手动选择文本复制', 'Copy failed. Please select the text and copy it manually.'), 'error');
    }
  }

  async function retryDelivery(key) {
    try {
      await api(`/api/deliveries/${encodeURIComponent(key)}/retry`, { method: 'POST' });
      showToast(T('已加入重试队列，可点击「立即检查并发送」马上发送', 'Added to the retry queue. Click "Check and send now" to send it right away.'));
      await load();
    } catch (err) {
      showToast(err.message || T('操作失败', 'Action failed'), 'error');
    }
  }

  // ---------- 确认对话框 ----------
  function confirmDialog({ title, message, confirmText = T('确认', 'Confirm'), danger = false }) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog');
      dlg.className = 'modal modal-sm';
      dlg.innerHTML = `<div class="modal-head"><h2>${esc(title)}</h2></div><div class="modal-body"><p>${esc(message)}</p></div><div class="modal-foot"><button type="button" class="btn" data-cf="0">${T('取消', 'Cancel')}</button><button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-cf="1">${esc(confirmText)}</button></div>`;
      document.getElementById('modal-root').appendChild(dlg);
      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        if (dlg.open) dlg.close();
        dlg.remove();
        resolve(val);
      };
      dlg.addEventListener('click', (e) => {
        const b = e.target.closest('[data-cf]');
        if (!b) return;
        finish(b.dataset.cf === '1');
      });
      dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        finish(false);
      });
      dlg.showModal();
    });
  }

  // ---------- 文本输入对话框（分类新增 / 重命名） ----------
  function promptDialog({ title, label, value = '', placeholder = '', maxLength = 30, confirmText = T('确定', 'OK') }) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog');
      dlg.className = 'modal modal-sm';
      dlg.innerHTML = `<div class="modal-head"><h2>${esc(title)}</h2></div>
        <div class="modal-body">
          <div class="field"><label for="prompt-dialog-input">${esc(label || '')}</label><input id="prompt-dialog-input" class="input" type="text" autocomplete="off" spellcheck="false" value="${esc(value)}" placeholder="${esc(placeholder)}" /></div>
          <p class="form-error" id="prompt-dialog-error" role="alert" hidden></p>
        </div>
        <div class="modal-foot"><button type="button" class="btn" data-pd="0">${T('取消', 'Cancel')}</button><button type="button" class="btn btn-primary" data-pd="1">${esc(confirmText)}</button></div>`;
      document.getElementById('modal-root').appendChild(dlg);
      const input = $('#prompt-dialog-input', dlg);
      const errEl = $('#prompt-dialog-error', dlg);
      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        if (dlg.open) dlg.close();
        dlg.remove();
        resolve(val);
      };
      const showErr = (msg) => {
        if (!errEl) return;
        errEl.textContent = msg;
        errEl.hidden = false;
      };
      const tryConfirm = () => {
        const v = (input ? input.value : '').trim();
        if (!v) {
          showErr(T('请输入名称', 'Please enter a name'));
          return;
        }
        if (v.length > maxLength) {
          showErr(T(`名称不能超过 ${maxLength} 个字`, `Name cannot be longer than ${maxLength} characters`));
          return;
        }
        finish(v);
      };
      dlg.addEventListener('click', (e) => {
        const b = e.target.closest('[data-pd]');
        if (!b) return;
        if (b.dataset.pd === '1') tryConfirm();
        else finish(null);
      });
      dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        finish(null);
      });
      if (input) {
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            tryConfirm();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            finish(null);
          }
        });
      }
      dlg.showModal();
      setTimeout(() => {
        try {
          if (input) {
            input.focus();
            input.select();
          }
        } catch {
          /* ignore */
        }
      }, 30);
    });
  }

  // ---------- 图片查看弹窗（点击缩略图查看原图） ----------
  // 批次 C26b：照片标签的显示文案（存储值仍是 PHOTO_LABELS 里的中文原值）
  const PHOTO_LABELS_EN = { 正面: 'Front', 背面: 'Back', 其他: 'Other' };
  const photoLabelText = (l) => T(l, PHOTO_LABELS_EN[l] || l);
  function openPhotoViewer(src, { label = '', name = '' } = {}) {
    if (!src) return;
    const existing = document.getElementById('photo-viewer');
    if (existing) existing.remove();
    const dlg = document.createElement('dialog');
    dlg.className = 'modal photo-viewer';
    dlg.id = 'photo-viewer';
    dlg.setAttribute('aria-label', T('照片原图', 'Original photo'));
    label = label ? photoLabelText(label) : '';
    const alt = [label, name].filter(Boolean).join(' ') || T('照片原图', 'Original photo');
    const caption = [label, name].filter(Boolean).join(' · ');
    dlg.innerHTML = `<div class="photo-viewer-frame">
        <button type="button" class="photo-viewer-close" aria-label="${T('关闭', 'Close')}" title="${T('关闭', 'Close')}">${ICONS.x}</button>
        <img class="photo-viewer-img" src="${esc(src)}" alt="${esc(alt)}" />
        ${caption ? `<div class="photo-viewer-caption">${esc(caption)}</div>` : ''}
      </div>`;
    document.getElementById('modal-root').appendChild(dlg);
    const close = () => {
      if (dlg.open) dlg.close();
      else dlg.remove();
    };
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg || e.target.closest('.photo-viewer-close')) close();
    });
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      close();
    });
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
  }

  // ---------- 提醒编辑模态框 ----------
  let modalState = null;

  // ---------- 分类列表（证件 / 常规 / 健康；倒计时复用常规） ----------
  function categoryKey(type) {
    return type === 'document' ? 'docCategories' : type === 'health' ? 'healthCategories' : 'genCategories';
  }

  // 分类写操作（重命名 / 删除）的 type：服务端只认 document / general / health
  function categoryApiType(type) {
    if (type === 'document') return 'document';
    if (type === 'health') return 'health';
    return 'general';
  }

  function categoryList(type) {
    const s = (state.data && state.data.settings) || {};
    const raw = s[categoryKey(type)];
    if (Array.isArray(raw)) return raw.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim());
    if (type === 'document') return DOC_PRESETS.slice();
    if (type === 'health') return HEALTH_PRESETS.slice();
    return GEN_PRESETS.slice();
  }

  // 方案 A（老数据兼容）：当前值不在预设/设置列表里时补进下拉并选中，但不写回 settings
  // 批次 C26b：内置分类「未分类」的显示文案（存储值仍为中文原值）
  // 批次 C29：内置默认分类（证件/常规/健康）在英文界面按 CATEGORY_LABELS_EN 显示英文名；自定义分类原样显示
  const categoryDisplay = (c) =>
    typeof c !== 'string' || !c
      ? c
      : c === '未分类'
        ? T('未分类', 'Uncategorized')
        : T(c, Object.prototype.hasOwnProperty.call(CATEGORY_LABELS_EN, c) ? CATEGORY_LABELS_EN[c] : c);
  function categoryOptionsFor(type, current) {
    const list = ['未分类'];
    for (const c of categoryList(type)) if (!list.includes(c)) list.push(c);
    const cur = current && String(current).trim();
    if (cur && !list.includes(cur)) list.push(cur);
    return { list, selected: cur || '未分类' };
  }

  function syncCategoryButtons(dlg) {
    const root = dlg || document.getElementById('reminder-dialog') || document;
    const sel = $('#rm-category', root);
    const val = sel ? sel.value : '';
    const editable = !!(val && val !== '未分类');
    $$('[data-modal-action="cat-edit"], [data-modal-action="cat-delete"]', root).forEach((b) => {
      b.disabled = !editable;
      b.title = editable ? '' : T('「未分类」不可编辑或删除', '"Uncategorized" cannot be edited or deleted');
    });
  }

  // 按最新 state.data.settings 重建当前弹窗内的分类下拉，并选中目标值
  function rebuildCategorySelect(dlg, type, selected) {
    if (!modalState) return;
    const root = dlg || document.getElementById('reminder-dialog');
    const sel = root ? $('#rm-category', root) : null;
    if (!sel) return;
    const before = sel.value;
    const curVal = selected !== undefined && selected !== null ? String(selected).trim() : '';
    const curCat = modalState.reminder && modalState.reminder.category ? String(modalState.reminder.category).trim() : '';
    const list = ['未分类'];
    for (const c of categoryList(type)) if (!list.includes(c)) list.push(c);
    if (curCat && !list.includes(curCat)) list.push(curCat);
    let target = '未分类';
    if (curVal && list.includes(curVal)) target = curVal;
    else if (curCat && list.includes(curCat)) target = curCat;
    else if (before && list.includes(before)) target = before;
    sel.innerHTML = list
      .map((c) => `<option value="${esc(c)}"${c === target ? ' selected' : ''}>${esc(categoryDisplay(c))}</option>`)
      .join('');
    sel.value = target;
    syncCategoryButtons(root);
  }

  function policySelectOptions(settings, selected) {
    const inheritLabel = T(
      `跟随全局（${POLICY_LABELS[settings.defaultPolicy] || '提前到节前最近工作日'}）`,
      `Inherit from global (${POLICY_LABELS_EN[settings.defaultPolicy] || POLICY_LABELS_EN.advance})`,
    );
    const opts = [
      ['inherit', inheritLabel],
      ['none', T(POLICY_LABELS.none, POLICY_LABELS_EN.none)],
      ['advance', T(POLICY_LABELS.advance, POLICY_LABELS_EN.advance)],
      ['delay', T(POLICY_LABELS.delay, POLICY_LABELS_EN.delay)],
    ];
    return opts.map(([v, label]) => `<option value="${v}"${selected === v ? ' selected' : ''}>${label}</option>`).join('');
  }

  // 常规提醒避让策略下拉（周末 / 法定节假日）：法定节假日额外支持「最近的相同星期」两策略
  function singlePolicySelectOptions(globalPolicy, selected, kind = 'weekend') {
    const values = kind === 'holiday' ? HOLIDAY_POLICY_VALUES : WEEKEND_POLICY_VALUES;
    const gp = values.includes(globalPolicy) ? globalPolicy : 'advance';
    const opts = [
      ['inherit', T(`跟随全局（${SINGLE_POLICY_LABELS[gp]}）`, `Inherit from global (${SINGLE_POLICY_LABELS_EN[gp]})`)],
      ...values.map((v) => [v, T(SINGLE_POLICY_LABELS[v], SINGLE_POLICY_LABELS_EN[v])]),
    ];
    return opts.map(([v, label]) => `<option value="${v}"${selected === v ? ' selected' : ''}>${esc(label)}</option>`).join('');
  }

  function intOrNull(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isInteger(n) ? n : null;
  }

  function cycleMonthRange(unit) {
    if (unit === 'quarter') return 3;
    if (unit === 'halfYear') return 6;
    if (unit === 'year') return 12;
    return 0;
  }

  function dueCycleDayCap(unit) {
    return Object.prototype.hasOwnProperty.call(DUE_CYCLE_DAY_CAPS, unit) ? DUE_CYCLE_DAY_CAPS[unit] : null;
  }

  function normalizeCycleForUi(reminder) {
    const src = reminder && reminder.dueMode === 'cycle' && reminder.dueCycle ? reminder.dueCycle : null;
    const cycle = src && typeof src === 'object' ? src : {};
    const mode = cycle.mode === 'day' ? 'day' : 'weekday';
    if (mode === 'day') {
      const unit = DUE_CYCLE_DAY_UNITS.includes(cycle.unit) ? cycle.unit : 'month';
      const cap = dueCycleDayCap(unit) || 1;
      const dayNum = intOrNull(cycle.day);
      return {
        mode: 'day',
        unit,
        monthInPeriod: null,
        nth: null,
        weekday: null,
        fallback: null,
        day: dayNum !== null && dayNum >= 1 ? Math.min(cap, dayNum) : 1,
      };
    }
    const unit = DUE_CYCLE_UNITS.includes(cycle.unit) ? cycle.unit : 'month';
    const maxMonth = cycleMonthRange(unit);
    const monthNum = intOrNull(cycle.monthInPeriod);
    const nthNum = intOrNull(cycle.nth);
    const wdNum = intOrNull(cycle.weekday);
    return {
      mode: 'weekday',
      unit,
      monthInPeriod: maxMonth > 0 ? (monthNum && monthNum >= 1 && monthNum <= maxMonth ? monthNum : 1) : null,
      nth: unit === 'week' ? null : nthNum && nthNum >= 1 && nthNum <= 5 ? nthNum : 1,
      weekday: wdNum !== null && wdNum >= 0 && wdNum <= 6 ? wdNum : 1,
      fallback: cycle.fallback === 'nextFirst' ? 'nextFirst' : 'prev',
      day: null,
    };
  }

  function readCycleFromDom() {
    const dlg = document.getElementById('reminder-dialog');
    const root = dlg || document;
    const mode = $('#rm-cycle-mode', root)?.value === 'day' ? 'day' : 'weekday';
    const unitRaw = $('#rm-cycle-unit', root)?.value || 'month';
    if (mode === 'day') {
      const dayRaw = String($('#rm-cycle-day', root)?.value ?? '').trim();
      const dayNum = dayRaw === '' ? null : Number(dayRaw);
      return {
        mode: 'day',
        unit: unitRaw,
        monthInPeriod: null,
        nth: null,
        weekday: null,
        fallback: null,
        day: dayNum,
      };
    }
    const unit = DUE_CYCLE_UNITS.includes(unitRaw) ? unitRaw : 'month';
    const monthVal = intOrNull($('#rm-cycle-month', root)?.value) || 1;
    const nthVal = intOrNull($('#rm-cycle-nth', root)?.value) || 1;
    const wdVal = intOrNull($('#rm-cycle-weekday', root)?.value);
    const fbRaw = $('#rm-cycle-fallback', root)?.value;
    return {
      mode: 'weekday',
      unit,
      monthInPeriod: cycleMonthRange(unit) > 0 ? monthVal : null,
      nth: unit === 'week' ? null : nthVal,
      weekday: wdVal !== null && wdVal >= 0 && wdVal <= 6 ? wdVal : 1,
      fallback: fbRaw === 'nextFirst' ? 'nextFirst' : 'prev',
      day: null,
    };
  }

  // 周期控件联动：按 mode/unit 重建周期选项与显隐、按 nth 显示/隐藏回退、更新「第 # 天」上限
  function syncCycleFields(dlg) {
    const root = dlg || document;
    const isDay = $('#rm-cycle-mode', root)?.value === 'day';
    const allowedUnits = isDay ? DUE_CYCLE_DAY_UNITS : DUE_CYCLE_UNITS;
    const unitSel = $('#rm-cycle-unit', root);
    let unit = unitSel?.value || 'month';
    if (!allowedUnits.includes(unit)) unit = allowedUnits[0];
    if (unitSel) {
      const curVals = Array.from(unitSel.options).map((o) => o.value);
      if (curVals.join(',') !== allowedUnits.join(',')) {
        unitSel.innerHTML = allowedUnits
          .map((u) => `<option value="${u}">${T(CYCLE_UNIT_LABELS[u] || u, CYCLE_UNIT_LABELS_EN[u] || u)}</option>`)
          .join('');
      }
      unitSel.value = unit;
    }
    const maxMonth = isDay ? 0 : cycleMonthRange(unit);
    const monthWrap = $('#rm-cycle-month-wrap', root);
    const monthSel = $('#rm-cycle-month', root);
    if (monthWrap) monthWrap.hidden = maxMonth === 0;
    if (monthSel) {
      const cur = intOrNull(monthSel.value) || 1;
      const target = Math.max(1, Math.min(maxMonth || 1, cur));
      monthSel.innerHTML = Array.from({ length: maxMonth }, (_, i) => i + 1)
        .map((n) => `<option value="${n}"${n === target ? ' selected' : ''}>${n}</option>`)
        .join('');
    }
    const nthWrap = $('#rm-cycle-nth-wrap', root);
    if (nthWrap) nthWrap.hidden = isDay || unit === 'week';
    const nthVal = intOrNull($('#rm-cycle-nth', root)?.value) || 1;
    const fallbackWrap = $('#rm-cycle-fallback-wrap', root);
    if (fallbackWrap) {
      fallbackWrap.hidden = isDay || unit === 'week' || nthVal !== 5;
      const lb = fallbackWrap.querySelector('label');
      if (lb) lb.textContent = T(`该月没有第 ${nthVal} 个时`, `If the month has no ${nthVal}th occurrence`);
    }
    const weekdayWrap = $('#rm-cycle-weekday-wrap', root);
    if (weekdayWrap) weekdayWrap.hidden = isDay;
    const dayWrap = $('#rm-cycle-day-wrap', root);
    if (dayWrap) dayWrap.hidden = !isDay;
    if (isDay) {
      const cap = dueCycleDayCap(unit) || 1;
      const dayInput = $('#rm-cycle-day', root);
      if (dayInput) {
        dayInput.max = String(cap);
        const val = intOrNull(dayInput.value);
        if (val !== null && val > cap) dayInput.value = String(cap);
      }
      const capLabel = $('#rm-cycle-day-cap', root);
      if (capLabel) capLabel.textContent = T(`（1–${cap}）`, `(1–${cap})`);
    }
  }

  function applyRuleMax(root, max) {
    const scope = root || document;
    $$('.rule-days', scope).forEach((inp) => {
      inp.setAttribute('max', max === null || max === undefined ? '3650' : String(max));
    });
  }

  // 长期有效（无到期日）时：提醒规则 / 避让设置 / 预览不生效 → 置灰并提示（周期规则模式不受长期有效影响）
  function syncLongTermUi(dlg) {
    if (!modalState) return;
    const root = dlg || document;
    const isCycle = modalState.type === 'general' && $('#rm-due-mode', root)?.value === 'cycle';
    const on = !!$('#rm-longterm', root)?.checked && !isCycle;
    const hint = $('#rm-longterm-hint', root);
    if (hint) hint.hidden = !on;
    const targets = [
      ...$$('#rm-rules input, #rm-rules select, #rm-rules button', root),
      ...$$('[data-modal-action="add-rule"], [data-modal-action="preview"]', root),
      ...$$('#rm-policy, #rm-weekend-policy, #rm-holiday-policy, #rm-point-policy', root),
    ];
    for (const el of targets) el.disabled = on;
  }

  function syncDueModeUi(dlg) {
    if (!modalState) return;
    const isCycle = $('#rm-due-mode', dlg)?.value === 'cycle';
    const fixedWrap = $('#rm-fixed-wrap', dlg);
    const cycleWrap = $('#rm-cycle-wrap', dlg);
    const limitEl = $('#rm-cycle-limit', dlg);
    if (fixedWrap) fixedWrap.hidden = isCycle;
    if (cycleWrap) cycleWrap.hidden = !isCycle;
    if (limitEl) {
      limitEl.hidden = !isCycle;
      if (!isCycle) limitEl.textContent = '';
    }
    if (!isCycle) {
      modalState.cycleLimit = null;
      applyRuleMax(dlg, 3650);
    }
  }

  let cyclePreviewSeq = 0;
  async function refreshCycleInfo() {
    if (!modalState || modalState.type !== 'general') return;
    const dlg = document.getElementById('reminder-dialog');
    const root = dlg || document;
    const box = $('#rm-cycle-next', root);
    const limitEl = $('#rm-cycle-limit', root);
    const dueCycle = readCycleFromDom();
    const payload = {
      dueMode: 'cycle',
      dueCycle,
      weekendPolicy: $('#rm-weekend-policy', root)?.value || 'inherit',
      holidayPolicy: $('#rm-holiday-policy', root)?.value || 'inherit',
    };
    const seq = ++cyclePreviewSeq;
    if (box) box.textContent = T('计算中…', 'Calculating…');
    try {
      const res = await api('/api/due-preview', { method: 'POST', body: payload });
      if (!modalState || seq !== cyclePreviewSeq) return;
      const adj = res.dueAdjustment;
      let extra = '';
      if (res.adjustedDueDate && res.adjustedDueDate !== res.dueDate) {
        const isAdvance = !!adj && adj.direction === 'advance';
        if (adj && adj.sameWeekday && Number.isInteger(Number(adj.weekday)) && WEEKDAY_NAMES[Number(adj.weekday)]) {
          extra = T(
            `（${isAdvance ? '提前' : '顺延'}到最近的${WEEKDAY_NAMES[Number(adj.weekday)]} ${res.adjustedDueDate}）`,
            ` (moved ${isAdvance ? 'earlier' : 'later'} to the nearest ${WEEKDAY_NAMES_EN[Number(adj.weekday)]} ${res.adjustedDueDate})`,
          );
        } else {
          extra = T(
            `（${isAdvance ? '提前' : '顺延'}后 ${res.adjustedDueDate}）`,
            ` (moved ${isAdvance ? 'earlier' : 'later'} to ${res.adjustedDueDate})`,
          );
        }
      }
      if (box)
        box.textContent = T(
          `下次到期日：${res.dueDate}${extra} · 本周期最多提前 ${res.maxDaysBefore} 天`,
          `Next due date: ${res.dueDate}${extra} · up to ${res.maxDaysBefore} days in advance this cycle`,
        );
      modalState.cycleLimit = res.maxDaysBefore;
      if (limitEl) {
        limitEl.hidden = false;
        limitEl.textContent = T(
          `本周期最多提前 ${res.maxDaysBefore} 天（提醒点不能早于周期首日）。`,
          `Up to ${res.maxDaysBefore} days in advance this cycle (a reminder point cannot be earlier than the first day of the cycle).`,
        );
      }
      applyRuleMax(root, res.maxDaysBefore);
    } catch (err) {
      if (!modalState || seq !== cyclePreviewSeq) return;
      if (box) box.textContent = err.message || T('周期预览失败', 'Cycle preview failed');
      modalState.cycleLimit = null;
      if (limitEl) {
        limitEl.hidden = false;
        limitEl.textContent = '';
      }
    }
  }

  function ruleRowHtml(r) {
    const repeat = r.repeat || 'once';
    const interval = r.intervalDays === null || r.intervalDays === undefined || r.intervalDays === '' ? 3 : r.intervalDays;
    return `<div class="rule-row" data-rule-row>
      <span class="muted small">${T('提前', 'Days before')}</span>
      <input class="input rule-days" type="number" min="0" max="3650" step="1" value="${esc(r.daysBefore)}" aria-label="${T('提前天数', 'Days before')}" />
      <span class="muted small">${T('天 · 时刻', 'days · time')}</span>
      <input class="input rule-time" type="time" value="${esc(r.time || '09:00')}" aria-label="${T('发送时刻', 'Send time')}" />
      <select class="input rule-repeat" aria-label="${T('提醒频率', 'Frequency')}">
        <option value="once"${repeat === 'once' ? ' selected' : ''}>${T('仅一次', 'Once')}</option>
        <option value="daily"${repeat === 'daily' ? ' selected' : ''}>${T('每天一次直到到期', 'Daily until the due date')}</option>
        <option value="interval"${repeat === 'interval' ? ' selected' : ''}>${T('每 N 天一次直到到期', 'Every N days until the due date')}</option>
      </select>
      <span class="rule-interval-wrap" ${repeat === 'interval' ? '' : 'hidden'}>
        <span class="muted small">${T('每', 'Every')}</span><input class="input rule-interval" type="number" min="1" max="365" step="1" value="${esc(interval)}" aria-label="${T('间隔天数', 'Interval days')}" /><span class="muted small">${T('天', 'days')}</span>
      </span>
      <button type="button" class="btn btn-sm btn-ghost" data-modal-action="remove-rule" aria-label="${T('删除这条提醒规则', 'Delete this rule')}">${T('删除', 'Delete')}</button>
    </div>`;
  }

  function renderRuleRows(rulesRaw) {
    const wrap = document.getElementById('rm-rules');
    if (!wrap) return;
    wrap.innerHTML = rulesRaw.map(ruleRowHtml).join('');
    if (modalState && modalState.type === 'general') {
      applyRuleWarnings([]);
      scheduleRuleWarningsRefresh();
    }
  }

  // 记录 #9 / 批次 C20：提醒点晚于避让后到期日的告警 —— 聚合显示在弹窗底部固定告警条（#rm-rules-warning，不随表单滚动），
  // 每条带规则序号（第 N 条提醒规则：…），不再写进规则行内，避免点保存时看不到
  function applyRuleWarnings(warnings) {
    const rows = $$('#rm-rules [data-rule-row]');
    const messages = (Array.isArray(warnings) ? warnings : [])
      .filter((w) => w)
      .map((w) => {
        const idx = Number(w.ruleIndex);
        const text = w.message || T('提醒点晚于避让后的到期日', 'The reminder point falls after the adjusted due date');
        return Number.isInteger(idx) && idx >= 0 && idx < rows.length
          ? T(`第 ${idx + 1} 条提醒规则：${text}`, `Rule ${idx + 1}: ${text}`)
          : text;
      });
    const bar = document.getElementById('rm-rules-warning');
    if (bar) {
      if (messages.length) {
        bar.textContent = messages.map((m) => `⚠️ ${m}`).join('\n');
        bar.hidden = false;
      } else {
        bar.textContent = '';
        bar.hidden = true;
      }
    }
    syncModalAlertBar();
  }

  // 读取弹窗当前填写内容（不必通过完整校验），供服务端实时计算告警
  function collectRuleWarningsPayload() {
    if (!modalState || modalState.type !== 'general') return null;
    const root = document.getElementById('reminder-dialog') || document;
    const dueMode = $('#rm-due-mode', root)?.value === 'cycle' ? 'cycle' : 'fixed';
    const longTerm = dueMode === 'fixed' && !!$('#rm-longterm', root)?.checked;
    const rules = $$('#rm-rules [data-rule-row]', root)
      .map((row) => {
        const daysRaw = String($('.rule-days', row)?.value ?? '').trim();
        const daysBefore = Number(daysRaw);
        if (daysRaw === '' || !Number.isInteger(daysBefore) || daysBefore < 0) return null;
        const time = $('.rule-time', row)?.value || '09:00';
        const repeat = $('.rule-repeat', row)?.value || 'once';
        const ivRaw = String($('.rule-interval', row)?.value ?? '').trim();
        const iv = Number(ivRaw);
        return {
          daysBefore,
          time,
          repeat,
          intervalDays: ivRaw !== '' && Number.isInteger(iv) && iv >= 1 ? iv : null,
          enabled: true,
        };
      })
      .filter(Boolean);
    const payload = {
      dueMode,
      longTerm,
      expiryDate: dueMode === 'cycle' ? '' : ($('#rm-expiry', root)?.value || '').trim(),
      repeatYearly: dueMode === 'fixed' && !longTerm && !!$('#rm-repeat', root)?.checked,
      weekendPolicy: $('#rm-weekend-policy', root)?.value || 'inherit',
      holidayPolicy: $('#rm-holiday-policy', root)?.value || 'inherit',
      pointPolicy: $('#rm-point-policy', root)?.value === 'advance' ? 'advance' : 'none',
      rules,
    };
    if (dueMode === 'cycle') payload.dueCycle = readCycleFromDom();
    if (modalState.reminder && modalState.reminder.id) payload.reminderId = modalState.reminder.id;
    return payload;
  }

  let ruleWarningSeq = 0;
  let ruleWarningTimer = null;
  async function refreshRuleWarnings() {
    if (!modalState || modalState.type !== 'general') return;
    const payload = collectRuleWarningsPayload();
    if (!payload) return;
    if (payload.longTerm || (payload.dueMode !== 'cycle' && !/^\d{4}-\d{2}-\d{2}$/.test(payload.expiryDate || ''))) {
      // 没有有效到期日 → 不会有「晚于到期日」的提醒点
      ruleWarningSeq++;
      applyRuleWarnings([]);
      return;
    }
    const seq = ++ruleWarningSeq;
    try {
      const res = await api('/api/rule-warnings', { method: 'POST', body: payload });
      if (!modalState || seq !== ruleWarningSeq) return;
      applyRuleWarnings(res && Array.isArray(res.warnings) ? res.warnings : []);
    } catch {
      /* 告警预览失败不打断填写 */
    }
  }
  function scheduleRuleWarningsRefresh() {
    if (ruleWarningTimer) clearTimeout(ruleWarningTimer);
    ruleWarningTimer = setTimeout(() => {
      ruleWarningTimer = null;
      refreshRuleWarnings();
    }, 300);
  }

  function readRulesFromDom() {
    return $$('#rm-rules [data-rule-row]').map((row) => ({
      daysBefore: $('.rule-days', row).value,
      time: $('.rule-time', row).value,
      repeat: $('.rule-repeat', row).value,
      intervalDays: $('.rule-interval', row).value,
    }));
  }

  function collectRules(maxDays) {
    const rows = $$('#rm-rules [data-rule-row]');
    if (!rows.length) throw new Error(T('至少需要一条提醒规则', 'At least one reminder rule is required'));
    const out = [];
    rows.forEach((row, i) => {
      const daysRaw = $('.rule-days', row).value.trim();
      const daysBefore = Number(daysRaw);
      if (daysRaw === '' || !Number.isInteger(daysBefore) || daysBefore < 0 || daysBefore > 3650) {
        throw new Error(T(`第 ${i + 1} 条规则：提前天数需为 0–3650 的整数`, `Rule ${i + 1}: days before must be an integer between 0 and 3650`));
      }
      if (maxDays !== null && maxDays !== undefined && daysBefore > maxDays) {
        throw new Error(T(`第 ${i + 1} 条提醒规则：本周期最多提前 ${maxDays} 天`, `Rule ${i + 1}: up to ${maxDays} days in advance this cycle`));
      }
      const time = $('.rule-time', row).value;
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error(T(`第 ${i + 1} 条规则：请填写发送时刻（HH:mm）`, `Rule ${i + 1}: please enter a send time (HH:mm)`));
      const repeat = $('.rule-repeat', row).value;
      let intervalDays = null;
      if (repeat === 'interval') {
        const ivRaw = $('.rule-interval', row).value.trim();
        intervalDays = Number(ivRaw);
        if (ivRaw === '' || !Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 365) {
          throw new Error(T(`第 ${i + 1} 条规则：间隔天数需为 1–365 的整数`, `Rule ${i + 1}: interval days must be an integer between 1 and 365`));
        }
      }
      out.push({ daysBefore, time, repeat, intervalDays, enabled: true });
    });
    return out;
  }

  // ---------- 数据表格（常规提醒） ----------
  function dataFileExt(name) {
    const base = String(name || '').replace(/\\/g, '/').split('/').pop() || '';
    const idx = base.lastIndexOf('.');
    if (idx < 0) return '';
    const ext = base.slice(idx + 1).trim().toLowerCase();
    return DATA_FILE_EXTS.includes(ext) ? ext : '';
  }

  // 把弹窗内提醒对象的 dataFile/dataSource/dataStartRow 同步回 state.data.reminders（不重渲染整页）
  function syncReminderDataFileToState(reminder) {
    if (!reminder || !state.data || !Array.isArray(state.data.reminders)) return;
    const target = state.data.reminders.find((r) => r.id === reminder.id);
    if (!target) return;
    target.dataFile = reminder.dataFile ? { ...reminder.dataFile } : null;
    target.dataSource = reminder.dataSource ? { ...reminder.dataSource } : null;
    target.dataStartRow = reminder.dataStartRow;
    target.dataRowAnchor = reminder.dataRowAnchor || '';
    target.dataStartRowClamped = !!reminder.dataStartRowClamped;
  }

  // 记录 #13：读取弹窗里的实时链接输入（本机路径 / JSON 路径 / 工作表）
  function readDataSourceInputs(root) {
    const r = root || document;
    return {
      path: String($('#rm-ds-path', r)?.value || '').trim(),
      jsonPath: String($('#rm-ds-jsonpath', r)?.value || '').trim(),
      sheet: String($('#rm-ds-sheet', r)?.value || '').trim(),
    };
  }

  function renderDataFileUi(dlg) {
    if (!modalState) return;
    const root = dlg || document;
    const box = $('#rm-datafile-box', root);
    if (!box) return;
    const pending = modalState.pendingDataFile;
    const saved = modalState.reminder && modalState.reminder.dataFile ? modalState.reminder.dataFile : null;
    const meta = pending
      ? {
          name: pending.name,
          ext: pending.ext,
          sheet: pending.sheet,
          sheetNames: pending.sheetNames || [],
          columns: pending.columns || [],
          rowCount: pending.rowCount || 0,
          pending: true,
        }
      : saved
        ? {
            name: saved.name,
            ext: saved.ext,
            sheet: saved.sheet,
            sheetNames: saved.sheetNames || [],
            columns: saved.columns || [],
            rowCount: saved.rowCount || 0,
            pending: false,
          }
        : null;
    const templateHint = T(
      '<p class="hint">列名可忽略空格/换行；算式示例：{向上取整([社保支出合计]/100)*100}。</p>',
      '<p class="hint">Spaces and line breaks in column names are ignored; formula example: {ceil([pension]/100)*100}.</p>',
    );
    const parts = [];
    if (!meta) {
      parts.push(`<div class="inline-actions">
        <button type="button" class="btn btn-sm" data-modal-action="pick-datafile">${T('上传数据表格', 'Upload spreadsheet')}</button>
        <input id="rm-datafile-input" type="file" class="sr-only" accept=".xlsx,.csv,.json" tabindex="-1" aria-hidden="true" />
      </div>
      <p class="hint">${T(
        '可选。上传 xlsx / csv / json 表格后，备注可用 [列名] 取本行值、{算式} 计算；列名以下为第 1 行。',
        'Optional. After uploading an xlsx / csv / json table, notes can use [column] to read the value of the current row and {formula} to calculate; the row below the column names is row 1.',
      )}</p>`);
    } else {
      const rowCount = Number(meta.rowCount) || 0;
      const columns = meta.columns || [];
      const sheetNames = meta.sheetNames || [];
      const cur = modalState.dataStartRowDraft ?? (modalState.reminder ? modalState.reminder.dataStartRow : 1) ?? 1;
      parts.push(`<div class="inline-actions">
        <span class="small">${meta.pending ? T('待保存：', 'Not saved yet: ') : T('已上传：', 'Uploaded: ')}${esc(meta.name)}${T(
          `（${esc(String(rowCount))} 行 × ${esc(String(columns.length))} 列）`,
          ` (${esc(String(rowCount))} rows × ${esc(String(columns.length))} columns)`,
        )}</span>
        <button type="button" class="btn btn-sm" data-modal-action="pick-datafile">${T('更换', 'Replace')}</button>
        <button type="button" class="btn btn-sm btn-danger-text" data-modal-action="remove-datafile">${T('移除', 'Remove')}</button>
        <input id="rm-datafile-input" type="file" class="sr-only" accept=".xlsx,.csv,.json" tabindex="-1" aria-hidden="true" />
      </div>`);
      if (meta.ext === 'xlsx' && sheetNames.length) {
        parts.push(`<div class="field"><label for="rm-datafile-sheet">${T('工作表', 'Sheet')}</label><select id="rm-datafile-sheet" class="input">${sheetNames
          .map((s) => `<option value="${esc(s)}"${s === meta.sheet ? ' selected' : ''}>${esc(s)}</option>`)
          .join('')}</select></div>`);
      }
      if (columns.length) {
        parts.push(`<p class="hint">${T(`可用列名：${esc(columns.join('、'))}`, `Columns: ${esc(columns.join(', '))}`)}</p>`);
      }
      parts.push(`<div class="inline-actions">
        <span class="small">${T('下一次到期日从第', 'Next due date starts at row')}</span>
        <input id="rm-data-start-row" class="input data-start-row" type="number" min="1" max="${esc(String(Math.max(1, rowCount)))}" step="1" value="${esc(String(cur))}" aria-label="${T('起始行', 'Start row')}" />
        <span class="small">${T('行开始（列名以下为第 1 行，之后每个周期自动 +1 行）', 'and moves on by one row each cycle (the row below the column names is row 1)')}</span>
      </div>`);
      if (!meta.pending && modalState.reminder && modalState.reminder.dataStartRowClamped) {
        parts.push(`<p class="hint">${T('表格行数已用尽，部分月份没有数据', 'All rows of the table are used up; some months have no data')}</p>`);
      }
    }
    // 记录 #13：实时链接区块（每次提醒渲染时读取本机文件；不可用时回退上面的快照）
    const savedDs = modalState.reminder && modalState.reminder.dataSource ? modalState.reminder.dataSource : null;
    const pendingDs = modalState.pendingDataSource || null;
    const dsShown = savedDs || pendingDs;
    parts.push('<hr class="ds-sep" />');
    if (savedDs) {
      const dsInfo = [T(`实时链接：${esc(savedDs.path)}`, `Live link: ${esc(savedDs.path)}`)];
      if (savedDs.jsonPath) dsInfo.push(T(`JSON 路径：${esc(savedDs.jsonPath)}`, `JSON path: ${esc(savedDs.jsonPath)}`));
      if (savedDs.sheet) dsInfo.push(T(`工作表：${esc(savedDs.sheet)}`, `Sheet: ${esc(savedDs.sheet)}`));
      parts.push(`<div class="inline-actions">
        <span class="small">${dsInfo.join(' · ')}</span>
        <button type="button" class="btn btn-sm btn-danger-text" data-modal-action="unlink-datasource">${T('解除实时链接', 'Unlink')}</button>
      </div>`);
    } else if (pendingDs) {
      const dsInfo = [T(`待保存的实时链接：${esc(pendingDs.path)}`, `Live link (not saved yet): ${esc(pendingDs.path)}`)];
      if (pendingDs.jsonPath) dsInfo.push(T(`JSON 路径：${esc(pendingDs.jsonPath)}`, `JSON path: ${esc(pendingDs.jsonPath)}`));
      if (pendingDs.sheet) dsInfo.push(T(`工作表：${esc(pendingDs.sheet)}`, `Sheet: ${esc(pendingDs.sheet)}`));
      parts.push(`<div class="inline-actions">
        <span class="small">${dsInfo.join(' · ')}</span>
        <button type="button" class="btn btn-sm btn-danger-text" data-modal-action="unlink-datasource">${T('取消链接', 'Cancel link')}</button>
      </div>`);
    }
    parts.push(`<div class="field"><label for="rm-ds-path">${T('实时链接本机文件（可选）', 'Link a local file (optional)')}</label>
        <input id="rm-ds-path" class="input" type="text" autocomplete="off" spellcheck="false" placeholder="${T('本机文件完整路径，如 C:/资料/年度数据.json', 'Full path of the local file, e.g. C:/data/annual.json')}" value="${esc(dsShown ? dsShown.path || '' : '')}" />
      </div>
      <div class="field"><label for="rm-ds-jsonpath">${T('JSON 路径（可选）', 'JSON path (optional)')}</label>
        <input id="rm-ds-jsonpath" class="input" type="text" autocomplete="off" spellcheck="false" placeholder="${T('如 base.annual；顶层就是数组时留空', 'e.g. base.annual; leave empty when the top level is an array')}" value="${esc(dsShown ? dsShown.jsonPath || '' : '')}" />
      </div>
      <div class="field"><label for="rm-ds-sheet">${T('工作表（可选，仅 xlsx）', 'Sheet (optional, xlsx only)')}</label>
        <input id="rm-ds-sheet" class="input" type="text" autocomplete="off" spellcheck="false" placeholder="${T('留空则用第一个工作表', 'Leave empty to use the first sheet')}" value="${esc(dsShown ? dsShown.sheet || '' : '')}" />
      </div>
      <div class="inline-actions">
        <button type="button" class="btn btn-sm" data-modal-action="link-datasource">${dsShown ? T('更新实时链接', 'Update live link') : T('实时链接本机文件', 'Link a local file')}</button>
      </div>
      <p class="hint">${T(
        '实时链接会在每次提醒渲染时读取本机文件，源文件修改后自动生效；文件不可用时会退回上次导入的快照并提示。',
        'The live link reads the local file every time the reminder is rendered, so changes to the source file take effect automatically; when the file is unavailable it falls back to the last imported snapshot and says so.',
      )}</p>`);
    parts.push(templateHint);
    box.innerHTML = parts.join('');
  }

  async function handleDataFilePick(file) {
    if (!modalState || !file) return;
    const dlg = document.getElementById('reminder-dialog');
    const ext = dataFileExt(file.name);
    if (!ext) {
      showFormError(T('仅支持 xlsx / csv / json 数据文件', 'Only xlsx / csv / json data files are supported'));
      return;
    }
    if (file.size > MAX_DATA_FILE) {
      showFormError(T('数据文件不能超过 5MB', 'A data file cannot be larger than 5MB'));
      return;
    }
    try {
      const dataBase64 = await fileToBase64(file);
      const res = await api('/api/datafile/parse', { method: 'POST', body: { name: file.name, dataBase64 } });
      if (!modalState) return;
      modalState.pendingDataFile = {
        name: file.name,
        dataBase64,
        ext: res.ext,
        sheetNames: res.sheetNames || [],
        sheet: res.sheet || null,
        columns: res.columns || [],
        rowCount: res.rowCount || 0,
      };
      const rowCount = Number(res.rowCount) || 0;
      const draftRaw = modalState.dataStartRowDraft;
      const draftNum = Number(draftRaw);
      if (
        draftRaw === null ||
        draftRaw === undefined ||
        String(draftRaw).trim() === '' ||
        !Number.isInteger(draftNum) ||
        draftNum < 1 ||
        draftNum > rowCount
      ) {
        modalState.dataStartRowDraft = 1;
      }
      hideFormError();
      renderDataFileUi(dlg);
    } catch (err) {
      showFormError(err.message || T('数据文件解析失败', 'Failed to parse the data file'));
    }
  }

  async function handleDataFileSheetChange(sheet) {
    if (!modalState) return;
    const dlg = document.getElementById('reminder-dialog');
    const name = String(sheet || '');
    const pending = modalState.pendingDataFile;
    try {
      if (pending) {
        const res = await api('/api/datafile/parse', {
          method: 'POST',
          body: { name: pending.name, dataBase64: pending.dataBase64, sheet: name },
        });
        if (!modalState || modalState.pendingDataFile !== pending) return;
        pending.sheet = res.sheet || name;
        pending.columns = res.columns || [];
        pending.rowCount = res.rowCount || 0;
        const draftNum = Number(modalState.dataStartRowDraft);
        if (!Number.isInteger(draftNum) || draftNum < 1 || draftNum > pending.rowCount) {
          modalState.dataStartRowDraft = 1;
        }
      } else if (modalState.reminder) {
        const res = await api(`/api/reminders/${modalState.reminder.id}/datafile/sheet`, {
          method: 'PUT',
          body: { sheet: name },
        });
        if (!modalState) return;
        modalState.reminder.dataFile = res.dataFile;
        modalState.reminder.dataStartRow = res.dataStartRow;
        modalState.dataStartRowDraft = res.dataStartRow;
        if (modalState.reminder.dataSource) {
          modalState.reminder.dataSource = {
            ...modalState.reminder.dataSource,
            sheet: res.dataFile ? res.dataFile.sheet : modalState.reminder.dataSource.sheet,
            startRow: res.dataStartRow,
          };
        }
        syncReminderDataFileToState(modalState.reminder);
      }
      hideFormError();
      renderDataFileUi(dlg);
    } catch (err) {
      showFormError(err.message || T('切换工作表失败', 'Failed to switch the sheet'));
      renderDataFileUi(dlg);
    }
  }

  function renderModalPhotos() {
    const wrap = document.getElementById('rm-photos');
    if (!wrap || !modalState) return;
    const parts = [];
    for (const p of modalState.photos) {
      const labelShown = photoLabelText(p.label);
      parts.push(`<div class="photo-item">
        <button type="button" class="thumb-btn thumb-btn-sm" data-modal-action="toggle-photo" data-photo-label="${esc(p.label)}" data-photo-name="${esc(p.name)}" aria-label="${T(`查看${labelShown}照片原图`, `View original photo (${labelShown})`)}" title="${T('点击查看原图', 'Click to view the original')}"><img src="/api/reminders/${esc(modalState.reminder.id)}/photos/${esc(p.id)}" alt="${T(`${labelShown}照片（模糊）`, `${labelShown} photo (blurred)`)}" /></button>
        <div class="grow"><span class="badge">${esc(labelShown)}</span> <span class="muted small">${esc(p.name)} · ${fmtSize(p.size)}</span></div>
        <button type="button" class="btn btn-sm btn-danger-text" data-modal-action="delete-photo" data-id="${esc(p.id)}">${T('移除', 'Remove')}</button>
      </div>`);
    }
    modalState.pendingPhotos.forEach((p, i) => {
      const pendingLabel = p.label || T('待上传', 'Pending upload');
      const pendingShown = p.label ? photoLabelText(p.label) : pendingLabel;
      parts.push(`<div class="photo-item">
        <button type="button" class="thumb-btn thumb-btn-sm" data-modal-action="toggle-photo" data-photo-label="${esc(pendingLabel)}" data-photo-name="${esc(p.file.name)}" aria-label="${T(`查看${pendingShown}照片原图`, `View original photo (${pendingShown})`)}" title="${T('点击查看原图', 'Click to view the original')}"><img src="${esc(p.url)}" alt="${T('待上传照片（模糊）', 'Pending upload photo (blurred)')}" /></button>
        <div class="grow small">${esc(p.file.name)} <span class="muted">· ${fmtSize(p.file.size)}</span></div>
        <select class="input photo-label" data-pending-label="${i}" aria-label="${T('照片标签', 'Photo label')}">${PHOTO_LABELS.map((l) => `<option value="${l}"${p.label === l ? ' selected' : ''}>${photoLabelText(l)}</option>`).join('')}</select>
        <button type="button" class="btn btn-sm btn-danger-text" data-modal-action="remove-pending" data-index="${i}">${T('移除', 'Remove')}</button>
      </div>`);
    });
    wrap.innerHTML = parts.length ? parts.join('') : `<p class="hint">${T('还没有照片。', 'No photos yet.')}</p>`;
  }

  function clampIntInRange(v, min, max, fallback) {
    if (v === null || v === undefined || v === '') return fallback;
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    const t = Math.trunc(n);
    if (t < min) return min;
    if (t > max) return max;
    return t;
  }

  // 类型选择：新增可选（常规 / 证件 / 健康 / 倒计时）；编辑只显示不可改（与 MCP「类型不可更改」一致）
  function modalTypeFieldHtml(type, isEdit) {
    if (isEdit) {
      return `<div class="field"><label>${T('类型', 'Type')}</label><div class="inline-actions"><span class="badge">${esc(typeLabel(type))}</span><span class="muted small">${T('创建后类型不可更改', 'The type cannot be changed after creation')}</span></div></div>`;
    }
    return `<div class="field"><label for="rm-type">${T('类型', 'Type')}</label><select id="rm-type" class="input">${REMINDER_TYPES.map(
      (t) => `<option value="${t}"${t === type ? ' selected' : ''}>${esc(typeLabel(t))}</option>`,
    ).join('')}</select></div>`;
  }

  const HEALTH_WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // 显示顺序 周一..周日；值 0 = 周日

  function healthFieldsHtml(reminder) {
    const cad = (reminder && reminder.cadence) || {};
    const mode = cad.mode === 'weeklyQuota' ? 'weeklyQuota' : 'interval';
    const everyMinutes = clampIntInRange(cad.everyMinutes, 1, 1440, 60);
    const startTime = isValidTimeStr(cad.startTime) ? cad.startTime : '09:00';
    const endTime = isValidTimeStr(cad.endTime) ? cad.endTime : '21:00';
    const time = isValidTimeStr(cad.time) ? cad.time : '09:00';
    const rawWd = Array.isArray(cad.weekDays)
      ? cad.weekDays.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
      : [];
    const wdSet = new Set(rawWd.length ? rawWd : [0, 1, 2, 3, 4, 5, 6]);
    const q = (reminder && reminder.quota) || {};
    const period = q.period === 'week' ? 'week' : 'day';
    const target = clampIntInRange(q.target, 1, 99, 1);
    const requireDistinctDays = q.requireDistinctDays !== false;
    const cp = (reminder && reminder.completion) || {};
    const cMode = cp.mode === 'count' ? 'count' : 'single';
    const cTarget = clampIntInRange(cp.targetCount, 1, 99, 1);
    const weeklyIncluded = !(reminder && reminder.weeklySummary && reminder.weeklySummary.included === false);
    return `<fieldset class="form-section">
      <legend>${T('提醒节奏', 'Reminder cadence')}</legend>
      <div class="field-row">
        <div class="field"><label for="rm-health-cad-mode">${T('提醒方式', 'Reminder mode')}</label><select id="rm-health-cad-mode" class="input">
          <option value="interval"${mode === 'interval' ? ' selected' : ''}>${T('间隔提醒（时段内每隔 N 分钟）', 'Interval (every N minutes within a time range)')}</option>
          <option value="weeklyQuota"${mode === 'weeklyQuota' ? ' selected' : ''}>${T('每周固定几天', 'Fixed weekdays each week')}</option>
        </select></div>
        <div class="field" id="rm-health-every-wrap"${mode === 'interval' ? '' : ' hidden'}><label for="rm-health-every">${T('间隔分钟（1–1440）', 'Interval minutes (1–1440)')}</label><input id="rm-health-every" class="input" type="number" min="1" max="1440" step="1" value="${everyMinutes}" /></div>
      </div>
      <div class="field-row" id="rm-health-range-wrap"${mode === 'interval' ? '' : ' hidden'}>
        <div class="field"><label for="rm-health-start">${T('开始时刻', 'Start time')}</label><input id="rm-health-start" class="input" type="time" value="${esc(startTime)}" /></div>
        <div class="field"><label for="rm-health-end">${T('结束时刻', 'End time')}</label><input id="rm-health-end" class="input" type="time" value="${esc(endTime)}" /></div>
      </div>
      <div class="field" id="rm-health-time-wrap"${mode === 'weeklyQuota' ? '' : ' hidden'}><label for="rm-health-time">${T('提醒时刻', 'Reminder time')}</label><input id="rm-health-time" class="input" type="time" value="${esc(time)}" /></div>
      <div class="field"><label>${T('提醒日（每周哪几天）', 'Reminder days (weekdays)')}</label><div class="weekday-checks">${HEALTH_WEEKDAY_ORDER.map(
        (d) => `<label class="check"><input type="checkbox" class="rm-health-weekday" value="${d}"${wdSet.has(d) ? ' checked' : ''} /> ${weekdayName(d)}</label>`,
      ).join('')}</div></div>
      <p class="hint">${T(
        '间隔提醒：在开始到结束时段内，每隔 N 分钟提醒一次（受提醒日限制）。每周固定几天：在选中的每一天的「提醒时刻」提醒一次，一周共提醒所选天数次。',
        'Interval: reminds every N minutes between the start and end time (limited to the reminder days). Fixed weekdays: reminds once at the reminder time on each selected weekday, so the number of selected days per week.',
      )}</p>
    </fieldset>
    <fieldset class="form-section">
      <legend>${T('目标与完成', 'Goal and completion')}</legend>
      <div class="field-row">
        <div class="field"><label for="rm-health-period">${T('统计周期', 'Counting period')}</label><select id="rm-health-period" class="input">
          <option value="day"${period === 'day' ? ' selected' : ''}>${T('每天', 'Daily')}</option>
          <option value="week"${period === 'week' ? ' selected' : ''}>${T('每周', 'Weekly')}</option>
        </select></div>
        <div class="field"><label for="rm-health-target">${T('目标次数（1–99）', 'Target count (1–99)')}</label><input id="rm-health-target" class="input" type="number" min="1" max="99" step="1" value="${target}" /></div>
      </div>
      <label class="check"><input type="checkbox" id="rm-health-distinct"${requireDistinctDays ? ' checked' : ''} /> ${T('目标次数需落在不同自然日', 'The target count must fall on different calendar days')}</label>
      <label class="check"><input type="checkbox" id="rm-health-weekly-included"${weeklyIncluded ? ' checked' : ''} /> ${T('参与每周汇总', 'Include in the weekly summary')}</label>
      <div class="field-row">
        <div class="field"><label for="rm-health-completion">${T('完成判定', 'Completion rule')}</label><select id="rm-health-completion" class="input">
          <option value="single"${cMode === 'single' ? ' selected' : ''}>${T('打卡一次即完成', 'Complete with one check-in')}</option>
          <option value="count"${cMode === 'count' ? ' selected' : ''}>${T('累计满 N 次', 'Complete after N check-ins')}</option>
        </select></div>
        <div class="field" id="rm-health-ctarget-wrap"${cMode === 'count' ? '' : ' hidden'}><label for="rm-health-ctarget">${T('累计次数（1–99）', 'Total check-ins (1–99)')}</label><input id="rm-health-ctarget" class="input" type="number" min="1" max="99" step="1" value="${cTarget}" /></div>
      </div>
      <p class="hint">${T(
        '统计周期 + 目标次数决定进度与「达标」：每天 / 每周达到目标次数算达标，连续达标天数按连续达标自然日计算。',
        'The counting period and the target count drive progress and "on target": reaching the target for the day / week counts as on target, and the streak of days on target counts consecutive calendar days.',
      )}</p>
    </fieldset>`;
  }

  function countdownFieldsHtml(reminder) {
    const cd = (reminder && reminder.countdown) || {};
    const leadDays = clampIntInRange(cd.leadDays, 0, 3650, 30);
    const freq = cd.freq || {};
    const fMode = ['once', 'daily', 'interval'].includes(freq.mode) ? freq.mode : 'interval';
    const everyDays = clampIntInRange(freq.everyDays, 1, 365, 2);
    const askAtDue = cd.askAtDue !== false;
    const confirmWindowHours = clampIntInRange(cd.confirmWindowHours, 1, 168, 24);
    const tone = typeof cd.tone === 'string' && cd.tone.trim() ? cd.tone.trim().slice(0, 30) : 'auto';
    const expiry = reminder && reminder.expiryDate ? reminder.expiryDate : '';
    return `<fieldset class="form-section">
      <legend>${T('到期日', 'Due date')}</legend>
      <div class="field"><label for="rm-expiry">${T('到期日', 'Due date')} <span class="req">*</span></label><input id="rm-expiry" class="input" type="date" value="${esc(expiry)}" /></div>
    </fieldset>
    <fieldset class="form-section">
      <legend>${T('倒计时提醒', 'Countdown reminder')}</legend>
      <div class="field-row">
        <div class="field"><label for="rm-cd-lead">${T('提前天数（0–3650）', 'Days before (0–3650)')}</label><input id="rm-cd-lead" class="input" type="number" min="0" max="3650" step="1" value="${leadDays}" /><span class="hint">${T('到期日前多少天开始提醒（0 = 仅到期当天）', 'How many days before the due date to start reminding (0 = only on the due date)')}</span></div>
        <div class="field"><label for="rm-cd-confirm">${T('回复有效期（小时，1–168）', 'Reply window (hours, 1–168)')}</label><input id="rm-cd-confirm" class="input" type="number" min="1" max="168" step="1" value="${confirmWindowHours}" /><span class="hint">${T('到期当天询问是否完成，超过这么多小时不再追问', 'Asks on the due date whether it is done; stops asking after this many hours')}</span></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="rm-cd-freq">${T('提醒频率', 'Frequency')}</label><select id="rm-cd-freq" class="input">
          <option value="once"${fMode === 'once' ? ' selected' : ''}>${T('只提醒一次', 'Once only')}</option>
          <option value="daily"${fMode === 'daily' ? ' selected' : ''}>${T('每天', 'Daily')}</option>
          <option value="interval"${fMode === 'interval' ? ' selected' : ''}>${T('每 N 天', 'Every N days')}</option>
        </select></div>
        <div class="field" id="rm-cd-every-wrap"${fMode === 'interval' ? '' : ' hidden'}><label for="rm-cd-every">${T('间隔天数（1–365）', 'Interval days (1–365)')}</label><input id="rm-cd-every" class="input" type="number" min="1" max="365" step="1" value="${everyDays}" /></div>
      </div>
      <label class="check"><input type="checkbox" id="rm-cd-ask"${askAtDue ? ' checked' : ''} /> ${T('到期当天询问是否已完成', 'Ask on the due date whether it is done')}</label>
      <div class="field"><label for="rm-cd-tone">${T('话术风格', 'Tone')}</label><input id="rm-cd-tone" class="input" type="text" maxlength="30" value="${esc(tone)}" placeholder="auto" /><span class="hint">${T('留 auto 使用默认语气', 'Leave as auto to use the default tone')}</span></div>
      <p class="hint">${T('提醒规则由系统按「提前天数 + 频率」自动生成，无需手动填写。', 'Reminder rules are generated automatically from days before + frequency; nothing to fill in here.')}</p>
    </fieldset>`;
  }

  function healthCountdownModalHtml() {
    const { type, reminder } = modalState;
    const isHealth = type === 'health';
    const isEdit = !!reminder;
    const catState = categoryOptionsFor(type, reminder ? reminder.category : '');
    const categorySelectHtml = catState.list
      .map((c) => `<option value="${esc(c)}"${c === catState.selected ? ' selected' : ''}>${esc(categoryDisplay(c))}</option>`)
      .join('');
    const namePlaceholder = isHealth ? T('例如：喝水、站立活动', 'e.g. Drink water, Stand up') : T('例如：考试报名截止', 'e.g. Exam registration deadline');
    const title = T(
      `${isEdit ? '编辑' : '新增'}${TYPE_LABELS[type] || '常规'}`,
      `${isEdit ? 'Edit' : 'Add'} ${TYPE_LABELS_EN[type] || 'General'}`,
    );
    return `<dialog class="modal" id="reminder-dialog" aria-labelledby="reminder-modal-title">
      <form id="reminder-form" class="modal-form" novalidate>
        <div class="modal-head">
          <h2 id="reminder-modal-title">${esc(title)}</h2>
          <button type="button" class="btn btn-ghost btn-sm icon-only" data-modal-action="close" aria-label="${T('关闭', 'Close')}">${ICONS.x}</button>
        </div>
        <div class="modal-body">
          <fieldset class="form-section">
            <legend>${T('基本信息', 'Basic info')}</legend>
            ${modalTypeFieldHtml(type, isEdit)}
            <div class="field-row">
              <div class="field"><label for="rm-name">${T('名称', 'Name')} <span class="req">*</span></label><input id="rm-name" class="input" maxlength="80" value="${esc(reminder ? reminder.name : '')}" placeholder="${esc(namePlaceholder)}" autocomplete="off" /></div>
              <div class="field"><label for="rm-category">${T('分类', 'Category')}</label><select id="rm-category" class="input">${categorySelectHtml}</select><div class="cat-actions"><button type="button" class="btn btn-sm" data-modal-action="cat-add">${T('新增', 'Add')}</button><button type="button" class="btn btn-sm" data-modal-action="cat-edit">${T('编辑', 'Edit')}</button><button type="button" class="btn btn-sm" data-modal-action="cat-delete">${T('删除', 'Delete')}</button></div></div>
            </div>
          </fieldset>
          ${isHealth ? healthFieldsHtml(reminder) : countdownFieldsHtml(reminder)}
          <fieldset class="form-section">
            <legend>${T('备注', 'Note')}</legend>
            <div class="field"><label for="rm-note">${T('备注', 'Note')}</label><textarea id="rm-note" class="input" rows="3" maxlength="1000" placeholder="${T('可选，最多 1000 字', 'Optional, up to 1000 characters')}">${esc(reminder ? reminder.note : '')}</textarea></div>
          </fieldset>
        </div>
        <div class="modal-alert-bar" id="modal-alert-bar" hidden>
          <p class="form-error" id="reminder-error" role="alert" hidden></p>
          <div class="rule-warning" id="rm-health-warning" role="alert" hidden></div>
        </div>
        <div class="modal-foot">
          ${isEdit ? `<button type="button" class="btn btn-danger-text" data-modal-action="delete">${T('删除提醒', 'Delete reminder')}</button><span class="grow"></span>` : ''}
          <button type="button" class="btn" data-modal-action="close">${T('取消', 'Cancel')}</button>
          <button type="submit" class="btn btn-primary" id="rm-save">${T('保存', 'Save')}</button>
        </div>
      </form>
    </dialog>`;
  }

  function syncHealthFields(dlg) {
    const root = dlg || document;
    const modeSel = $('#rm-health-cad-mode', root);
    if (modeSel) {
      const isInterval = modeSel.value !== 'weeklyQuota';
      const everyWrap = $('#rm-health-every-wrap', root);
      const rangeWrap = $('#rm-health-range-wrap', root);
      const timeWrap = $('#rm-health-time-wrap', root);
      if (everyWrap) everyWrap.hidden = !isInterval;
      if (rangeWrap) rangeWrap.hidden = !isInterval;
      if (timeWrap) timeWrap.hidden = isInterval;
    }
    const completionSel = $('#rm-health-completion', root);
    if (completionSel) {
      const cWrap = $('#rm-health-ctarget-wrap', root);
      if (cWrap) cWrap.hidden = completionSel.value !== 'count';
    }
  }

  // 批次 C21：健康提醒「每周固定几天」目标次数超过可用日的实时告警（显示在弹窗底部固定告警条，与保存时的校验同口径）
  function refreshHealthWarnings(dlg) {
    if (!modalState || modalState.type !== 'health') return;
    const root = dlg || document;
    const bar = document.getElementById('rm-health-warning');
    if (!bar) return;
    const mode = $('#rm-health-cad-mode', root)?.value === 'weeklyQuota' ? 'weeklyQuota' : 'interval';
    const days = $$('.rm-health-weekday', root).filter((x) => x.checked).length;
    const targetRaw = String($('#rm-health-target', root)?.value ?? '').trim();
    const target = Number(targetRaw);
    const over = mode === 'weeklyQuota' && targetRaw !== '' && Number.isInteger(target) && target >= 1 && target > days;
    if (over) {
      bar.textContent = T(
        `⚠️ 目标次数 ${target} 超过可用日 ${days}（请增加提醒日或降低目标次数）`,
        `⚠️ Target count ${target} exceeds the available days ${days} (add reminder days or lower the target count)`,
      );
      bar.hidden = false;
    } else {
      bar.textContent = '';
      bar.hidden = true;
    }
    syncModalAlertBar();
  }

  function syncCountdownFields(dlg) {
    const root = dlg || document;
    const freqSel = $('#rm-cd-freq', root);
    if (!freqSel) return;
    const everyWrap = $('#rm-cd-every-wrap', root);
    if (everyWrap) everyWrap.hidden = freqSel.value !== 'interval';
  }

  function reminderModalHtml() {
    const { type } = modalState;
    if (type === 'health' || type === 'countdown') return healthCountdownModalHtml();
    return classicReminderModalHtml();
  }

  function classicReminderModalHtml() {
    const { type, reminder, idNumber } = modalState;
    const isDoc = type === 'document';
    const isEdit = !!reminder;
    const catState = categoryOptionsFor(type, reminder ? reminder.category : '');
    const categorySelectHtml = catState.list
      .map((c) => `<option value="${esc(c)}"${c === catState.selected ? ' selected' : ''}>${esc(categoryDisplay(c))}</option>`)
      .join('');
    const settings = state.data.settings;
    const longTerm = !!(reminder && reminder.longTerm);
    const repeatYearly = !!(reminder && reminder.repeatYearly);
    const dueMode = !isDoc && reminder && reminder.dueMode === 'cycle' ? 'cycle' : 'fixed';
    const cyc = normalizeCycleForUi(reminder);
    const cycDayCap = dueCycleDayCap(cyc.unit) || 1;
    const cycMonthMax = cyc.mode === 'weekday' ? cycleMonthRange(cyc.unit) : 0;
    const showCycleMonth = cyc.mode === 'weekday' && cycMonthMax > 0;
    const showCycleNth = cyc.mode === 'weekday' && cyc.unit !== 'week';
    const showCycleFallback = showCycleNth && cyc.nth === 5;
    const cycUnits = cyc.mode === 'day' ? DUE_CYCLE_DAY_UNITS : DUE_CYCLE_UNITS;
    const globalWeekend = settings.defaultWeekendPolicy || settings.defaultPolicy || 'advance';
    const globalHoliday = settings.defaultHolidayPolicy || settings.defaultPolicy || 'advance';
    const rulesRaw =
      reminder && reminder.rules && reminder.rules.length
        ? reminder.rules.map((r) => ({
            daysBefore: r.daysBefore,
            time: r.time,
            repeat: r.repeat || 'once',
            intervalDays: r.intervalDays === null || r.intervalDays === undefined ? 3 : r.intervalDays,
          }))
        : [
            { daysBefore: 30, time: settings.defaultTime, repeat: 'once', intervalDays: 3 },
            { daysBefore: 7, time: settings.defaultTime, repeat: 'once', intervalDays: 3 },
            { daysBefore: 0, time: settings.defaultTime, repeat: 'once', intervalDays: 3 },
          ];
    const title = T(
      `${isEdit ? '编辑' : '新增'}${isDoc ? '证件' : '提醒'}`,
      `${isEdit ? 'Edit' : 'Add'} ${isDoc ? 'document' : 'reminder'}`,
    );
    return `<dialog class="modal" id="reminder-dialog" aria-labelledby="reminder-modal-title">
      <form id="reminder-form" class="modal-form" novalidate>
        <div class="modal-head">
          <h2 id="reminder-modal-title">${title}</h2>
          <button type="button" class="btn btn-ghost btn-sm icon-only" data-modal-action="close" aria-label="${T('关闭', 'Close')}">${ICONS.x}</button>
        </div>
        <div class="modal-body">
          <fieldset class="form-section">
            <legend>${T('基本信息', 'Basic info')}</legend>
            ${modalTypeFieldHtml(type, isEdit)}
            <div class="field-row">
              <div class="field"><label for="rm-name">${T('名称', 'Name')} <span class="req">*</span></label><input id="rm-name" class="input" maxlength="80" value="${esc(reminder ? reminder.name : '')}" placeholder="${isDoc ? T('例如：本人护照', 'e.g. My passport') : T('例如：车辆年检', 'e.g. Car inspection')}" autocomplete="off" /></div>
              <div class="field"><label for="rm-category">${T('分类', 'Category')}</label><select id="rm-category" class="input">${categorySelectHtml}</select><div class="cat-actions"><button type="button" class="btn btn-sm" data-modal-action="cat-add">${T('新增', 'Add')}</button><button type="button" class="btn btn-sm" data-modal-action="cat-edit">${T('编辑', 'Edit')}</button><button type="button" class="btn btn-sm" data-modal-action="cat-delete">${T('删除', 'Delete')}</button></div></div>
            </div>
            ${
              isDoc
                ? `<div class="field"><label for="rm-idnumber">${T('证件号码（可选，加密保存，不会进入提醒消息）', 'ID number (optional, stored encrypted, never included in reminder messages)')}</label><div class="input-group"><input id="rm-idnumber" class="input masked" type="text" autocomplete="off" spellcheck="false" value="${esc(idNumber || '')}" placeholder="${T('没有可不填', 'Leave empty if none')}" /><button type="button" class="btn" data-modal-action="toggle-idnumber" aria-pressed="false">${T('显示', 'Show')}</button></div></div>`
                : ''
            }
          </fieldset>
          <fieldset class="form-section">
            <legend>${T('有效期', 'Validity')}</legend>
            ${
              isDoc
                ? `<div class="field-row">
              <div class="field"><label for="rm-expiry">${T('到期日', 'Due date')} <span class="req"${longTerm ? ' hidden' : ''} id="rm-expiry-req">*</span></label><input id="rm-expiry" class="input" type="date" value="${esc(reminder ? reminder.expiryDate : '')}" ${longTerm ? 'disabled' : ''} /></div>
              <div class="field">
                <label>${T('选项', 'Options')}</label>
                <label class="check"><input type="checkbox" id="rm-longterm" ${longTerm ? 'checked' : ''} /> ${T('长期有效（无到期日）', 'No expiry (no due date)')}</label>
                <label class="check"><input type="checkbox" id="rm-repeat" ${repeatYearly ? 'checked' : ''} ${longTerm ? 'disabled' : ''} /> ${T('每年重复（到期后自动顺延到下一年）', 'Repeat yearly (moves to the next year after the due date)')}</label>
              </div>
            </div>
            <p class="hint" id="rm-longterm-hint" hidden>${T('长期有效：无到期日，提醒规则与避让设置不生效。', 'No expiry: there is no due date, so reminder rules and adjustment settings do not apply.')}</p>`
                : `<div class="field"><label for="rm-due-mode">${T('到期日类型', 'Due date type')}</label><select id="rm-due-mode" class="input">
                <option value="fixed"${dueMode === 'fixed' ? ' selected' : ''}>${T('固定日期', 'Fixed date')}</option>
                <option value="cycle"${dueMode === 'cycle' ? ' selected' : ''}>${T('周期规则（如每月第 2 个周二）', 'Cycle rule (e.g. the 2nd Tuesday of every month)')}</option>
              </select></div>
              <div id="rm-fixed-wrap"${dueMode === 'cycle' ? ' hidden' : ''}>
                <div class="field-row">
                  <div class="field"><label for="rm-expiry">${T('到期日', 'Due date')} <span class="req"${longTerm ? ' hidden' : ''} id="rm-expiry-req">*</span></label><input id="rm-expiry" class="input" type="date" value="${esc(reminder && reminder.expiryDate ? reminder.expiryDate : '')}" ${longTerm ? 'disabled' : ''} /></div>
                  <div class="field">
                    <label>${T('选项', 'Options')}</label>
                    <label class="check"><input type="checkbox" id="rm-longterm" ${longTerm ? 'checked' : ''} /> ${T('长期有效（无到期日）', 'No expiry (no due date)')}</label>
                    <label class="check"><input type="checkbox" id="rm-repeat" ${repeatYearly ? 'checked' : ''} ${longTerm ? 'disabled' : ''} /> ${T('每年重复（到期后自动顺延到下一年）', 'Repeat yearly (moves to the next year after the due date)')}</label>
                  </div>
                </div>
                <p class="hint" id="rm-longterm-hint" hidden>${T('长期有效：无到期日，提醒规则与避让设置不生效。', 'No expiry: there is no due date, so reminder rules and adjustment settings do not apply.')}</p>
              </div>
              <div id="rm-cycle-wrap"${dueMode === 'cycle' ? '' : ' hidden'}>
                <div class="field" id="rm-cycle-mode-wrap">
                  <label for="rm-cycle-mode">${T('到期规则', 'Due rule')}</label>
                  <select id="rm-cycle-mode" class="input">
                    <option value="weekday"${cyc.mode === 'weekday' ? ' selected' : ''}>${T('第 N 个星期#（如每月第 2 个周二）', 'Nth weekday of the period (e.g. the 2nd Tuesday of every month)')}</option>
                    <option value="day"${cyc.mode === 'day' ? ' selected' : ''}>${T('周期第 # 天（如每月第 15 天）', 'Day # of the period (e.g. day 15 of every month)')}</option>
                  </select>
                </div>
                <div class="field-row">
                  <div class="field"><label for="rm-cycle-unit">${T('重复周期', 'Repeat cycle')}</label><select id="rm-cycle-unit" class="input">
                    ${cycUnits.map((u) => `<option value="${u}"${cyc.unit === u ? ' selected' : ''}>${T(CYCLE_UNIT_LABELS[u] || u, CYCLE_UNIT_LABELS_EN[u] || u)}</option>`).join('')}
                  </select></div>
                  <div class="field" id="rm-cycle-month-wrap"${showCycleMonth ? '' : ' hidden'}>
                    <label for="rm-cycle-month">${T('第', 'Month')}</label>
                    <select id="rm-cycle-month" class="input" aria-label="${T('周期内第几个月', 'Which month within the period')}">${Array.from({ length: cycMonthMax }, (_, i) => i + 1)
                      .map((n) => `<option value="${n}"${(cyc.monthInPeriod || 1) === n ? ' selected' : ''}>${n}</option>`)
                      .join('')}</select>
                    <span class="muted small">${T('个月', 'of the period')}</span>
                  </div>
                  <div class="field" id="rm-cycle-nth-wrap"${showCycleNth ? '' : ' hidden'}>
                    <label for="rm-cycle-nth">${T('第', 'Nth')}</label>
                    <select id="rm-cycle-nth" class="input" aria-label="${T('周期内第几个星期', 'Which occurrence within the period')}">${[1, 2, 3, 4, 5]
                      .map((n) => `<option value="${n}"${(cyc.nth || 1) === n ? ' selected' : ''}>${n}</option>`)
                      .join('')}</select>
                    <span class="muted small">${T('个', 'of the period')}</span>
                  </div>
                  <div class="field" id="rm-cycle-weekday-wrap"${cyc.mode === 'weekday' ? '' : ' hidden'}><label for="rm-cycle-weekday">${T('星期', 'Weekday')}</label><select id="rm-cycle-weekday" class="input">${WEEKDAY_NAMES.map(
                    (w, i) => `<option value="${i}"${cyc.weekday === i ? ' selected' : ''}>${weekdayName(i)}</option>`,
                  ).join('')}</select></div>
                  <div class="field" id="rm-cycle-day-wrap"${cyc.mode === 'day' ? '' : ' hidden'}>
                    <label for="rm-cycle-day">${T('第', 'Day')}</label>
                    <input id="rm-cycle-day" class="input" type="number" min="1" max="${cycDayCap}" step="1" value="${cyc.day || 1}" />
                    <span class="muted small">${T('天', 'of the period')}</span>
                    <span class="muted small" id="rm-cycle-day-cap">${T(`（1–${cycDayCap}）`, `(1–${cycDayCap})`)}</span>
                  </div>
                </div>
                <div class="field" id="rm-cycle-fallback-wrap"${showCycleFallback ? '' : ' hidden'}>
                  <label for="rm-cycle-fallback">${T(`该月没有第 ${cyc.nth || 1} 个时`, `If the month has no ${cyc.nth || 1}th occurrence`)}</label>
                  <select id="rm-cycle-fallback" class="input">
                    <option value="prev"${cyc.fallback === 'prev' ? ' selected' : ''}>${T('提前到本周期第 N−1 个', 'Move earlier to the previous occurrence in this period')}</option>
                    <option value="nextFirst"${cyc.fallback === 'nextFirst' ? ' selected' : ''}>${T('顺延到下一周期第 1 个', 'Move later to the first occurrence of the next period')}</option>
                  </select>
                </div>
                <p class="hint" id="rm-cycle-next" role="status"></p>
              </div>`
            }
            <div class="field"><label for="rm-note">${T('备注', 'Note')}</label><textarea id="rm-note" class="input" rows="2" maxlength="1000" placeholder="${T('可选，最多 1000 字', 'Optional, up to 1000 characters')}">${esc(reminder ? reminder.note : '')}</textarea></div>
            ${isDoc ? '' : `${noteSyntaxHint()}<div class="inline-actions"><button type="button" class="btn btn-sm" data-modal-action="insert-note-expr">${T('插入算式片段', 'Insert formula snippet')}</button></div>`}
            ${isDoc ? '' : '<div id="rm-datafile-box" class="datafile-box"></div>'}
            <div class="inline-actions"><button type="button" class="btn btn-sm" data-modal-action="preview-note">${T('预览备注', 'Preview note')}</button></div>
            <div id="rm-note-preview" class="preview-box" role="status"></div>
          </fieldset>
          <fieldset class="form-section">
            <legend>${T('照片（可选，加密存储）', 'Photos (optional, stored encrypted)')}</legend>
            <div id="rm-photos"></div>
            <p class="form-error" id="rm-photo-error" role="alert" hidden></p>
            <div class="inline-actions">
              <button type="button" class="btn btn-sm" data-modal-action="pick-photo">${T('添加照片', 'Add photos')}</button>
              <input id="rm-photo-input" type="file" class="sr-only" accept="image/jpeg,image/png,image/webp,image/gif,image/bmp" multiple tabindex="-1" aria-hidden="true" />
              <span class="hint">${T('支持 JPG / PNG / WebP / GIF / BMP，单张 ≤ 8 MB，最多 12 张', 'JPG / PNG / WebP / GIF / BMP, up to 8 MB each, 12 photos max')}</span>
            </div>
            <p class="hint">${T(
              `缩略图默认模糊，点击缩略图才清晰显示；${isEdit ? '新增或移除照片会立即保存。' : '保存提醒时一并上传。'}`,
              `Thumbnails are blurred by default — click one to see it clearly; ${isEdit ? 'adding or removing photos is saved immediately.' : 'photos are uploaded when you save the reminder.'}`,
            )}</p>
          </fieldset>
          <fieldset class="form-section">
            <legend>${T('提醒规则', 'Reminder rules')}</legend>
            <p class="hint">${T(
              '每个提醒点 = 到期日（或周期型下次到期日）前 N 天（0 为到期日当天）+ 发送时刻 + 频率。「每天 / 每 N 天」表示从该提醒点起持续提醒到到期日；同一天多条规则命中会合并成一条消息。',
              'Each reminder point = N days before the due date (or the next due date of a cycle rule), 0 being the due date itself, + send time + frequency. "Daily / Every N days" keeps reminding from that point until the due date; several rules hitting the same day are merged into one message.',
            )}</p>
            ${!isDoc ? `<p class="hint" id="rm-cycle-limit"${dueMode === 'cycle' ? '' : ' hidden'}></p>` : ''}
            <div id="rm-rules"></div>
            <div><button type="button" class="btn btn-sm" data-modal-action="add-rule">${ICONS.plus}<span>${T('添加提醒点', 'Add reminder point')}</span></button></div>
          </fieldset>
          <fieldset class="form-section">
            <legend>${isDoc ? T('节假日避让', 'Holiday adjustment') : T('避让设置', 'Adjustment settings')}</legend>
            ${
              isDoc
                ? `<div class="field"><label for="rm-policy">${T('提醒日期遇周末或法定节假日时', 'When the reminder date falls on a weekend or public holiday')}</label><select id="rm-policy" class="input">${policySelectOptions(settings, (reminder && reminder.holidayPolicy) || 'inherit')}</select></div>
            <p class="hint">${T(
              '提前 = 挪到节前最近工作日；顺延 = 挪到节后最近工作日（若顺延会超过到期日则改为提前）。未录入节假日表的年份不调整，并在提醒里注明。',
              'Advance = move to the nearest workday before the holiday; Delay = move to the nearest workday after it (if delaying would pass the due date, it advances instead). Years without a holiday table are not adjusted, and the reminder says so.',
            )}</p>`
                : `<div class="field"><label for="rm-weekend-policy">${T('到期日遇周末', 'Due date on a weekend')}</label><select id="rm-weekend-policy" class="input">${singlePolicySelectOptions(globalWeekend, (reminder && reminder.weekendPolicy) || 'inherit', 'weekend')}</select></div>
            <div class="field"><label for="rm-holiday-policy">${T('到期日遇法定节假日', 'Due date on a public holiday')}</label><select id="rm-holiday-policy" class="input">${singlePolicySelectOptions(globalHoliday, (reminder && reminder.holidayPolicy) || 'inherit', 'holiday')}</select></div>
            <div class="field"><label for="rm-point-policy">${T('提醒点遇周末或法定节假日', 'Reminder point on a weekend or public holiday')}</label><select id="rm-point-policy" class="input">
              <option value="none"${(reminder && reminder.pointPolicy) === 'advance' ? '' : ' selected'}>${T('不避让', 'Do not adjust')}</option>
              <option value="advance"${(reminder && reminder.pointPolicy) === 'advance' ? ' selected' : ''}>${T('提前到前一个工作日', 'Move earlier to the previous workday')}</option>
            </select></div>
            <p class="hint">${T(
              '到期日遇周末 / 法定节假日时：提前或顺延到最近工作日；调休上班日算工作日；顺延不设上限。法定节假日还可选「提前 / 顺延到最近星期的同天」：保持到期日的星期不变，按 7 天往前 / 往后找第一个不落在法定节假日的日期（普通周末或调休上班日均可）。提醒点选「提前」时，落在非工作日的提醒点会挪到该日之前最近的工作日。未录入节假日表的年份不调整，并在提醒里注明。',
              'When the due date falls on a weekend / public holiday: advance or delay it to the nearest workday; make-up workdays count as workdays; delaying has no cap. For public holidays you can also choose "move earlier / later to the same weekday": keep the weekday of the due date and look 7 days back / forward for the first date that is not a public holiday (an ordinary weekend or a make-up workday both qualify). When a reminder point uses "advance", a reminder point falling on a non-workday moves to the nearest workday before it. Years without a holiday table are not adjusted, and the reminder says so.',
            )}</p>`
            }
            <div class="inline-actions"><button type="button" class="btn btn-sm" data-modal-action="preview">${T('预览接下来的发送时间', 'Preview upcoming send times')}</button></div>
            <div id="rm-preview" class="preview-box" role="status"></div>
          </fieldset>
        </div>
        <div class="modal-alert-bar" id="modal-alert-bar" hidden>
          <p class="form-error" id="reminder-error" role="alert" hidden></p>
          ${isDoc ? '' : '<div class="rule-warning" id="rm-rules-warning" role="alert" hidden></div>'}
        </div>
        <div class="modal-foot">
          ${isEdit ? `<button type="button" class="btn btn-danger-text" data-modal-action="delete">${T('删除提醒', 'Delete reminder')}</button><span class="grow"></span>` : ''}
          <button type="button" class="btn" data-modal-action="close">${T('取消', 'Cancel')}</button>
          <button type="submit" class="btn btn-primary" id="rm-save">${T('保存', 'Save')}</button>
        </div>
      </form>
    </dialog>`;
  }

  // 弹窗渲染后的初始化（openReminderModal 与切换类型时共用）
  function initReminderModalBody(dlg) {
    const reminder = modalState && modalState.reminder;
    renderRuleRows(
      reminder && reminder.rules && reminder.rules.length
        ? reminder.rules.map((r) => ({
            daysBefore: r.daysBefore,
            time: r.time,
            repeat: r.repeat || 'once',
            intervalDays: r.intervalDays === null || r.intervalDays === undefined ? 3 : r.intervalDays,
          }))
        : [
            { daysBefore: 30, time: state.data.settings.defaultTime, repeat: 'once', intervalDays: 3 },
            { daysBefore: 7, time: state.data.settings.defaultTime, repeat: 'once', intervalDays: 3 },
            { daysBefore: 0, time: state.data.settings.defaultTime, repeat: 'once', intervalDays: 3 },
          ],
    );
    renderModalPhotos();
    renderDataFileUi(dlg);
    syncCategoryButtons(dlg);
    syncLongTermUi(dlg);
    syncHealthFields(dlg);
    syncCountdownFields(dlg);
    // 记录 #9：先用已保存的告警渲染一次，再按当前表单内容实时刷新
    if (modalState && modalState.type === 'general') {
      applyRuleWarnings(reminder && Array.isArray(reminder.warnings) ? reminder.warnings : []);
      refreshRuleWarnings();
    }
    // 批次 C21：健康提醒初次渲染就按当前表单内容算一次「目标次数超过可用日」告警
    if (modalState && modalState.type === 'health') refreshHealthWarnings(dlg);
  }

  // 新增时在弹窗顶部切换类型：保留已填的名称 / 分类 / 备注，按新类型重建表单
  function switchReminderModalType(dlg, nextType) {
    if (!modalState || modalState.reminder) return;
    const type = REMINDER_TYPES.includes(nextType) ? nextType : 'general';
    if (type === modalState.type) return;
    const draft = {
      name: $('#rm-name', dlg)?.value ?? '',
      category: $('#rm-category', dlg)?.value ?? '',
      note: $('#rm-note', dlg)?.value ?? '',
    };
    modalState.type = type;
    const holder = document.createElement('div');
    holder.innerHTML = reminderModalHtml();
    const fresh = holder.firstElementChild;
    if (!fresh) return;
    dlg.innerHTML = fresh.innerHTML;
    const nameEl = $('#rm-name', dlg);
    if (nameEl) nameEl.value = draft.name;
    const noteEl = $('#rm-note', dlg);
    if (noteEl) noteEl.value = draft.note;
    const catSel = $('#rm-category', dlg);
    if (catSel && draft.category && Array.from(catSel.options).some((o) => o.value === draft.category)) catSel.value = draft.category;
    initReminderModalBody(dlg);
    try {
      if (nameEl) nameEl.focus();
    } catch {
      /* ignore */
    }
  }

  async function openReminderModal({ type, reminder = null }) {
    if (document.getElementById('reminder-dialog')) return;
    let idNumber = '';
    if (reminder && reminder.hasIdNumber) {
      try {
        idNumber = (await api(`/api/reminders/${reminder.id}/idnumber`)).idNumber || '';
      } catch {
        idNumber = '';
      }
    }
    const initialType = reminder ? reminder.type : REMINDER_TYPES.includes(type) ? type : 'general';
    modalState = {
      type: initialType,
      reminder,
      idNumber,
      photos: reminder ? (reminder.photos || []).map((p) => ({ ...p })) : [],
      pendingPhotos: [],
      pendingDataFile: null,
      pendingDataSource: null,
      dataStartRowDraft: reminder ? (reminder.dataStartRow ?? 1) : 1,
      saving: false,
      cycleLimit: null,
    };
    const root = document.getElementById('modal-root');
    const holder = document.createElement('div');
    holder.innerHTML = reminderModalHtml();
    const dlg = holder.firstElementChild;
    root.appendChild(dlg);
    initReminderModalBody(dlg);

    dlg.addEventListener('close', () => {
      if (modalState) {
        for (const p of modalState.pendingPhotos) {
          try {
            URL.revokeObjectURL(p.url);
          } catch {
            /* ignore */
          }
        }
      }
      modalState = null;
      dlg.remove();
    });
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      dlg.close();
    });
    dlg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-modal-action]');
      if (!b) return;
      handleModalAction(b.dataset.modalAction, b, dlg);
    });
    dlg.addEventListener('change', (e) => {
      const t = e.target;
      if (t.id === 'rm-type') {
        if (modalState && !modalState.reminder) switchReminderModalType(dlg, t.value);
      } else if (t.id === 'rm-health-cad-mode' || t.id === 'rm-health-completion') {
        syncHealthFields(dlg);
        refreshHealthWarnings(dlg);
      } else if (t.classList && t.classList.contains('rm-health-weekday')) {
        // 批次 C21：勾选 / 取消提醒日会改变可用日数量 → 刷新健康提醒的实时告警
        refreshHealthWarnings(dlg);
      } else if (t.id === 'rm-health-period' || t.id === 'rm-health-target') {
        refreshHealthWarnings(dlg);
      } else if (t.id === 'rm-cd-freq') {
        syncCountdownFields(dlg);
      } else if (t.id === 'rm-due-mode') {
        syncDueModeUi(dlg);
        syncLongTermUi(dlg);
        if (t.value === 'cycle') refreshCycleInfo();
      } else if (
        t.id === 'rm-cycle-mode' ||
        t.id === 'rm-cycle-day' ||
        t.id === 'rm-cycle-unit' ||
        t.id === 'rm-cycle-month' ||
        t.id === 'rm-cycle-nth' ||
        t.id === 'rm-cycle-weekday' ||
        t.id === 'rm-cycle-fallback'
      ) {
        syncCycleFields(dlg);
        refreshCycleInfo();
      } else if (t.id === 'rm-weekend-policy' || t.id === 'rm-holiday-policy') {
        if ($('#rm-due-mode', dlg)?.value === 'cycle') refreshCycleInfo();
      } else if (t.id === 'rm-category') {
        syncCategoryButtons(dlg);
      } else if (t.id === 'rm-longterm') {
        const expiry = $('#rm-expiry', dlg);
        const repeat = $('#rm-repeat', dlg);
        const req = $('#rm-expiry-req', dlg);
        expiry.disabled = t.checked;
        if (req) req.hidden = t.checked;
        if (t.checked) {
          repeat.checked = false;
          repeat.disabled = true;
        } else {
          repeat.disabled = false;
        }
        syncLongTermUi(dlg);
      } else if (t.classList && t.classList.contains('rule-repeat')) {
        const wrap = t.closest('.rule-row')?.querySelector('.rule-interval-wrap');
        if (wrap) wrap.hidden = t.value !== 'interval';
      } else if (t.id === 'rm-datafile-input') {
        handleDataFilePick(t.files && t.files[0]).finally(() => {
          t.value = '';
        });
      } else if (t.id === 'rm-datafile-sheet') {
        handleDataFileSheetChange(t.value);
      } else if (t.id === 'rm-data-start-row') {
        if (modalState) modalState.dataStartRowDraft = t.value;
      } else if (t.id === 'rm-photo-input') {
        handleFileSelection(t.files).finally(() => {
          t.value = '';
        });
      } else if (t.dataset && t.dataset.pendingLabel !== undefined && modalState) {
        const idx = Number(t.dataset.pendingLabel);
        if (modalState.pendingPhotos[idx]) modalState.pendingPhotos[idx].label = t.value;
      }
    });
    // 记录 #9：规则 / 到期日 / 避让设置变化时刷新「提醒点晚于到期日」告警（仅常规提醒）
    dlg.addEventListener('input', (e) => {
      if (!modalState) return;
      const t = e.target;
      if (modalState.type === 'general') {
        if (t && t.closest && t.closest('#rm-rules')) scheduleRuleWarningsRefresh();
      } else if (modalState.type === 'health') {
        // 批次 C21：改「目标次数 / 统计周期 / 提醒方式 / 提醒日」时实时刷新健康提醒告警
        if (
          t &&
          (t.id === 'rm-health-target' ||
            t.id === 'rm-health-period' ||
            t.id === 'rm-health-cad-mode' ||
            (t.classList && t.classList.contains('rm-health-weekday')))
        ) {
          refreshHealthWarnings(dlg);
        }
      }
    });
    dlg.addEventListener('change', (e) => {
      if (!modalState || modalState.type !== 'general') return;
      const t = e.target;
      const id = t && t.id ? t.id : '';
      if (
        id === 'rm-expiry' ||
        id === 'rm-longterm' ||
        id === 'rm-repeat' ||
        id === 'rm-point-policy' ||
        id === 'rm-weekend-policy' ||
        id === 'rm-holiday-policy' ||
        id === 'rm-due-mode' ||
        id.startsWith('rm-cycle-') ||
        (t && t.closest && t.closest('#rm-rules'))
      ) {
        scheduleRuleWarningsRefresh();
      }
    });
    dlg.addEventListener('submit', (e) => {
      e.preventDefault();
      saveReminder();
    });
    const nameInput = $('#rm-name', dlg);
    setTimeout(() => {
      try {
        nameInput.focus();
      } catch {
        /* ignore */
      }
    }, 30);
    dlg.showModal();
    if (modalState && modalState.type === 'general' && $('#rm-due-mode', dlg)?.value === 'cycle') {
      refreshCycleInfo();
    }
  }

  function closeReminderModal() {
    const dlg = document.getElementById('reminder-dialog');
    if (dlg) dlg.close();
  }

  async function handleModalAction(action, btn, dlg) {
    if (!modalState) return;
    if (action === 'close') {
      closeReminderModal();
      return;
    }
    if (action === 'cat-add') {
      const type = modalState.type;
      const list = categoryList(type);
      const name = await promptDialog({
        title: T('新增分类', 'Add category'),
        label:
          type === 'document'
            ? T('证件分类名称', 'Document category name')
            : type === 'health'
              ? T('健康分类名称', 'Health category name')
              : T('常规提醒分类名称', 'General reminder category name'),
        value: '',
        placeholder: T('1–30 个字', '1–30 characters'),
        maxLength: 30,
        confirmText: T('新增', 'Add'),
      });
      if (name === null) return;
      if (name === '未分类' || name === 'Uncategorized') {
        showFormError(T('「未分类」为内置分类，请换一个名称', '"Uncategorized" is a built-in category, please choose another name'));
        return;
      }
      if (list.includes(name)) {
        showFormError(T(`分类「${categoryDisplay(name)}」已存在`, `The category "${categoryDisplay(name)}" already exists`));
        return;
      }
      if (list.length >= 50) {
        showFormError(T('分类最多 50 个', 'You can have at most 50 categories'));
        return;
      }
      hideFormError();
      try {
        await api('/api/settings', { method: 'PUT', body: { [categoryKey(type)]: [...list, name] } });
        showToast(T(`已新增分类「${categoryDisplay(name)}」`, `Category "${categoryDisplay(name)}" added`));
        await load();
        rebuildCategorySelect(document.getElementById('reminder-dialog'), type, name);
      } catch (err) {
        showFormError(err.message || T('新增分类失败', 'Failed to add the category'));
      }
      return;
    }
    if (action === 'cat-edit') {
      const type = modalState.type;
      const root = dlg || document.getElementById('reminder-dialog');
      const sel = root ? $('#rm-category', root) : null;
      const from = sel ? sel.value : '';
      if (!from || from === '未分类') {
        showFormError(T('「未分类」不可重命名', '"Uncategorized" cannot be renamed'));
        return;
      }
      const to = await promptDialog({
        title: T('编辑分类', 'Edit category'),
        label: T('新的分类名称', 'New category name'),
        value: categoryDisplay(from),
        placeholder: T('1–30 个字', '1–30 characters'),
        maxLength: 30,
        confirmText: T('保存', 'Save'),
      });
      if (to === null) return;
      if (to === '未分类' || to === 'Uncategorized') {
        showFormError(T('「未分类」为内置分类，请换一个名称', '"Uncategorized" is a built-in category, please choose another name'));
        return;
      }
      if (to === from || to === categoryDisplay(from)) {
        showFormError(T('新分类名与原分类相同', 'The new category name is the same as the old one'));
        return;
      }
      hideFormError();
      try {
        const apiType = categoryApiType(type);
        const res = await api('/api/categories/rename', { method: 'POST', body: { type: apiType, from, to } });
        if (modalState.reminder && modalState.reminder.category === from) modalState.reminder.category = to;
        showToast(
          res && res.updated
            ? T(`已重命名为「${categoryDisplay(to)}」，同步更新 ${res.updated} 条提醒`, `Renamed to "${categoryDisplay(to)}", ${res.updated} reminders updated`)
            : T(`已重命名为「${categoryDisplay(to)}」`, `Renamed to "${categoryDisplay(to)}"`),
        );
        await load();
        rebuildCategorySelect(document.getElementById('reminder-dialog'), type, to);
      } catch (err) {
        showFormError(err.message || T('重命名分类失败', 'Failed to rename the category'));
      }
      return;
    }
    if (action === 'cat-delete') {
      const type = modalState.type;
      const root = dlg || document.getElementById('reminder-dialog');
      const sel = root ? $('#rm-category', root) : null;
      const name = sel ? sel.value : '';
      if (!name || name === '未分类') {
        showFormError(T('「未分类」不可删除', '"Uncategorized" cannot be deleted'));
        return;
      }
      const list = categoryList(type);
      if (!list.includes(name)) {
        showFormError(T('该分类不在可选列表中，无需删除', 'This category is not in the selectable list, nothing to delete'));
        return;
      }
      const apiType = categoryApiType(type);
      const used = (state.data.reminders || []).filter((r) => categoryApiType(r.type) === apiType && r.category === name).length;
      const shownName = categoryDisplay(name);
      const message = used
        ? T(
            `确定删除分类「${shownName}」吗？当前有 ${used} 条提醒使用该分类，删除后这些提醒将改为「未分类」。`,
            `Delete the category "${shownName}"? ${used} reminders currently use it; they will be changed to "Uncategorized".`,
          )
        : T(`确定从下拉列表删除分类「${shownName}」吗？`, `Remove the category "${shownName}" from the dropdown list?`);
      const ok = await confirmDialog({ title: T('删除分类', 'Delete category'), message, confirmText: T('删除', 'Delete'), danger: true });
      if (!ok) return;
      hideFormError();
      try {
        const res = await api('/api/categories/delete', { method: 'POST', body: { type: apiType, name } });
        if (modalState.reminder && modalState.reminder.category === name) modalState.reminder.category = '未分类';
        showToast(
          res && res.updated
            ? T(`已删除分类「${shownName}」，${res.updated} 条提醒已改为「未分类」`, `Category "${shownName}" deleted, ${res.updated} reminders changed to "Uncategorized"`)
            : T(`已删除分类「${shownName}」`, `Category "${shownName}" deleted`),
        );
        await load();
        rebuildCategorySelect(document.getElementById('reminder-dialog'), type, '未分类');
      } catch (err) {
        showFormError(err.message || T('删除分类失败', 'Failed to delete the category'));
      }
      return;
    }
    if (action === 'toggle-idnumber') {
      const input = $('#rm-idnumber', dlg);
      if (!input) return;
      const maskedNow = input.classList.toggle('masked');
      btn.textContent = maskedNow ? T('显示', 'Show') : T('隐藏', 'Hide');
      btn.setAttribute('aria-pressed', maskedNow ? 'false' : 'true');
      return;
    }
    if (action === 'pick-photo') {
      const input = $('#rm-photo-input', dlg);
      if (input) input.click();
      return;
    }
    if (action === 'pick-datafile') {
      const input = $('#rm-datafile-input', dlg || document);
      if (input) input.click();
      return;
    }
    if (action === 'remove-datafile') {
      if (modalState.pendingDataFile) {
        modalState.pendingDataFile = null;
        if (modalState.reminder && modalState.reminder.dataFile) {
          modalState.dataStartRowDraft = modalState.reminder.dataStartRow ?? 1;
        }
        hideFormError();
        renderDataFileUi(dlg || document);
        return;
      }
      if (modalState.reminder && modalState.reminder.dataFile) {
        try {
          await api(`/api/reminders/${modalState.reminder.id}/datafile`, { method: 'DELETE' });
          if (!modalState) return;
          modalState.reminder.dataFile = null;
          modalState.reminder.dataSource = null;
          modalState.pendingDataSource = null;
          modalState.reminder.dataStartRow = 1;
          modalState.reminder.dataRowAnchor = '';
          modalState.dataStartRowDraft = 1;
          syncReminderDataFileToState(modalState.reminder);
          hideFormError();
          renderDataFileUi(dlg || document);
        } catch (err) {
          showFormError(err.message || T('移除数据文件失败', 'Failed to remove the data file'));
        }
      }
      return;
    }
    // 记录 #13：实时链接本机文件（已保存提醒立即 POST；新建提醒先记在弹窗里，保存时提交）
    if (action === 'link-datasource') {
      const root = dlg || document;
      const inputs = readDataSourceInputs(root);
      if (!inputs.path) {
        showFormError(T('请填写本机数据文件路径', 'Please enter the path of the local data file'));
        return;
      }
      if (!dataFileExt(inputs.path)) {
        showFormError(T('仅支持 xlsx / csv / json 数据文件', 'Only xlsx / csv / json data files are supported'));
        return;
      }
      const startEl = $('#rm-data-start-row', root);
      const startRaw =
        startEl && startEl.value !== undefined && String(startEl.value).trim() !== '' ? startEl.value : modalState.dataStartRowDraft;
      let startRow = Number(startRaw);
      if (!Number.isInteger(startRow) || startRow < 1) startRow = 1;
      const dsBody = { path: inputs.path, sheet: inputs.sheet || null, jsonPath: inputs.jsonPath || null, startRow };
      if (modalState.reminder && modalState.reminder.id) {
        try {
          const res = await api(`/api/reminders/${modalState.reminder.id}/datasource`, { method: 'POST', body: dsBody });
          if (!modalState) return;
          modalState.reminder.dataSource = res.dataSource || null;
          modalState.reminder.dataFile = res.dataFile || modalState.reminder.dataFile || null;
          modalState.reminder.dataStartRow = res.dataStartRow;
          modalState.reminder.dataRowAnchor = res.dataRowAnchor || '';
          modalState.reminder.dataStartRowClamped = !!res.dataStartRowClamped;
          modalState.dataStartRowDraft = res.dataStartRow;
          modalState.pendingDataFile = null;
          modalState.pendingDataSource = null;
          syncReminderDataFileToState(modalState.reminder);
          hideFormError();
          renderDataFileUi(root);
        } catch (err) {
          showFormError(err.message || T('实时链接失败', 'Failed to link the local file'));
        }
        return;
      }
      modalState.pendingDataSource = { type: 'file', ...dsBody };
      hideFormError();
      renderDataFileUi(root);
      showToast(T('已记录实时链接，保存提醒后生效', 'Live link recorded; it takes effect after you save the reminder'));
      return;
    }
    // 记录 #13：解除实时链接（保留已导入的快照）
    if (action === 'unlink-datasource') {
      const root = dlg || document;
      if (modalState.pendingDataSource && !(modalState.reminder && modalState.reminder.dataSource)) {
        modalState.pendingDataSource = null;
        hideFormError();
        renderDataFileUi(root);
        return;
      }
      if (modalState.reminder && modalState.reminder.id && modalState.reminder.dataSource) {
        try {
          await api(`/api/reminders/${modalState.reminder.id}/datasource`, { method: 'DELETE' });
          if (!modalState) return;
          modalState.reminder.dataSource = null;
          syncReminderDataFileToState(modalState.reminder);
          hideFormError();
          renderDataFileUi(root);
        } catch (err) {
          showFormError(err.message || T('解除实时链接失败', 'Failed to unlink the local file'));
        }
        return;
      }
      if (modalState.reminder) {
        modalState.reminder.dataSource = null;
        syncReminderDataFileToState(modalState.reminder);
        hideFormError();
        renderDataFileUi(root);
      }
      return;
    }
    if (action === 'toggle-photo') {
      const img = $('img', btn);
      const src = img ? img.getAttribute('src') : '';
      if (!src) return;
      openPhotoViewer(src, { label: btn.dataset.photoLabel || '', name: btn.dataset.photoName || '' });
      return;
    }
    if (action === 'add-rule') {
      hideFormError();
      const raw = readRulesFromDom();
      raw.push({ daysBefore: 7, time: state.data.settings.defaultTime, repeat: 'once', intervalDays: 3 });
      renderRuleRows(raw);
      if (modalState.cycleLimit !== null && modalState.cycleLimit !== undefined) applyRuleMax(dlg || document, modalState.cycleLimit);
      syncLongTermUi(dlg);
      return;
    }
    if (action === 'remove-rule') {
      hideFormError();
      const raw = readRulesFromDom();
      if (raw.length <= 1) {
        showFormError(T('至少保留一条提醒规则', 'At least one reminder rule must remain'));
        return;
      }
      const row = btn.closest('[data-rule-row]');
      const idx = $$('#rm-rules [data-rule-row]', dlg).indexOf(row);
      if (idx >= 0) raw.splice(idx, 1);
      renderRuleRows(raw);
      if (modalState.cycleLimit !== null && modalState.cycleLimit !== undefined) applyRuleMax(dlg || document, modalState.cycleLimit);
      syncLongTermUi(dlg);
      return;
    }
    if (action === 'remove-pending') {
      const idx = Number(btn.dataset.index);
      const p = modalState.pendingPhotos[idx];
      if (p) {
        try {
          URL.revokeObjectURL(p.url);
        } catch {
          /* ignore */
        }
        modalState.pendingPhotos.splice(idx, 1);
      }
      renderModalPhotos();
      return;
    }
    if (action === 'delete-photo') {
      deleteExistingPhoto(btn.dataset.id);
      return;
    }
    if (action === 'preview') {
      previewReminder();
      return;
    }
    if (action === 'insert-note-expr') {
      const ta = $('#rm-note', dlg || document);
      if (!ta) return;
      const snippet = '{[]}';
      const start = typeof ta.selectionStart === 'number' ? ta.selectionStart : ta.value.length;
      const end = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : ta.value.length;
      ta.value = ta.value.slice(0, start) + snippet + ta.value.slice(end);
      const caret = start + 2; // 光标放进 [ ] 中间
      ta.focus();
      try {
        ta.setSelectionRange(caret, caret);
      } catch {
        /* 某些浏览器不支持时忽略 */
      }
      return;
    }
    if (action === 'preview-note') {
      previewNote(dlg);
      return;
    }
    if (action === 'delete') {
      deleteCurrentReminder();
    }
  }

  async function handleFileSelection(fileList) {
    if (!modalState) return;
    const files = Array.from(fileList || []);
    if (!files.length) return;
    hidePhotoError();
    for (const file of files) {
      const total = modalState.photos.length + modalState.pendingPhotos.length;
      if (total >= 12) {
        showPhotoError(T('每条提醒最多保存 12 张照片', 'Each reminder can keep at most 12 photos'));
        break;
      }
      if (!PHOTO_MIME.includes(file.type)) {
        showPhotoError(T(`「${file.name}」格式不支持（仅 JPG / PNG / WebP / GIF / BMP）`, `"${file.name}" is not a supported format (JPG / PNG / WebP / GIF / BMP only)`));
        continue;
      }
      if (file.size > MAX_PHOTO) {
        showPhotoError(T(`「${file.name}」超过 8 MB`, `"${file.name}" is larger than 8 MB`));
        continue;
      }
      const label = total === 0 ? '正面' : total === 1 ? '背面' : '其他';
      if (!modalState.reminder) {
        modalState.pendingPhotos.push({ file, label, url: URL.createObjectURL(file) });
        renderModalPhotos();
      } else {
        const input = document.getElementById('rm-photo-input');
        try {
          if (input) input.disabled = true;
          const dataBase64 = await fileToBase64(file);
          const res = await uploadPhoto(modalState.reminder.id, { dataBase64, mime: file.type, name: file.name, label });
          modalState.photos.push(res.photo);
          renderModalPhotos();
        } catch (err) {
          showPhotoError(err.message || T('照片上传失败', 'Photo upload failed'));
        } finally {
          if (input) input.disabled = false;
        }
      }
    }
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result || '');
        const comma = text.indexOf(',');
        resolve(comma >= 0 ? text.slice(comma + 1) : text);
      };
      reader.onerror = () => reject(new Error(T('读取图片失败', 'Failed to read the image')));
      reader.readAsDataURL(file);
    });
  }

  function uploadPhoto(reminderId, { dataBase64, mime, name, label }) {
    return api(`/api/reminders/${reminderId}/photos`, { method: 'POST', body: { dataBase64, mime, name, label } });
  }

  async function deleteExistingPhoto(photoId) {
    if (!modalState || !modalState.reminder) return;
    try {
      await api(`/api/reminders/${modalState.reminder.id}/photos/${photoId}`, { method: 'DELETE' });
      modalState.photos = modalState.photos.filter((p) => p.id !== photoId);
      renderModalPhotos();
      showToast(T('照片已移除', 'Photo removed'));
    } catch (err) {
      showPhotoError(err.message || T('移除失败', 'Remove failed'));
    }
  }

  function collectReminderForm() {
    const type = modalState.type;
    const name = ($('#rm-name')?.value || '').trim();
    if (!name) throw new Error(T('请填写名称', 'Please enter a name'));
    const category = ($('#rm-category')?.value || '').trim() || '未分类';
    const note = ($('#rm-note')?.value || '').trim();
    if (type === 'document') {
      const longTerm = !!$('#rm-longterm')?.checked;
      const expiryDate = ($('#rm-expiry')?.value || '').trim();
      if (!longTerm && !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) throw new Error(T('请选择到期日（或勾选长期有效）', 'Please choose a due date (or tick No expiry)'));
      const repeatYearly = !longTerm && !!$('#rm-repeat')?.checked;
      const holidayPolicy = $('#rm-policy')?.value || 'inherit';
      const rules = collectRules();
      return {
        type,
        name,
        category,
        note,
        expiryDate: longTerm ? '' : expiryDate,
        longTerm,
        repeatYearly,
        holidayPolicy,
        rules,
        idNumber: ($('#rm-idnumber')?.value || '').trim(),
      };
    }
    if (type === 'health') {
      const mode = $('#rm-health-cad-mode')?.value === 'weeklyQuota' ? 'weeklyQuota' : 'interval';
      const everyRaw = String($('#rm-health-every')?.value ?? '').trim();
      let everyMinutes = 60;
      if (mode === 'interval') {
        const n = Number(everyRaw);
        if (everyRaw === '' || !Number.isInteger(n) || n < 1 || n > 1440) throw new Error(T('间隔分钟需为 1–1440 的整数', 'Interval minutes must be an integer between 1 and 1440'));
        everyMinutes = n;
      } else {
        const n = Number(everyRaw);
        everyMinutes = everyRaw !== '' && Number.isInteger(n) && n >= 1 && n <= 1440 ? n : 60;
      }
      const startTime = ($('#rm-health-start')?.value || '').trim() || '09:00';
      const endTime = ($('#rm-health-end')?.value || '').trim() || '21:00';
      if (mode === 'interval') {
        if (!isValidTimeStr(startTime) || !isValidTimeStr(endTime)) throw new Error(T('请填写开始与结束时刻（HH:mm）', 'Please enter the start and end times (HH:mm)'));
        if (startTime >= endTime) throw new Error(T('结束时刻需晚于开始时刻', 'The end time must be later than the start time'));
      }
      const time = ($('#rm-health-time')?.value || '').trim() || '09:00';
      if (mode === 'weeklyQuota' && !isValidTimeStr(time)) throw new Error(T('请填写提醒时刻（HH:mm）', 'Please enter a reminder time (HH:mm)'));
      const weekDays = $$('.rm-health-weekday')
        .filter((x) => x.checked)
        .map((x) => Number(x.value))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
      if (!weekDays.length) throw new Error(T('请至少选择一个提醒日', 'Please select at least one reminder day'));
      const period = $('#rm-health-period')?.value === 'week' ? 'week' : 'day';
      const targetRaw = String($('#rm-health-target')?.value ?? '').trim();
      const target = Number(targetRaw);
      if (targetRaw === '' || !Number.isInteger(target) || target < 1 || target > 99) throw new Error(T('目标次数需为 1–99 的整数', 'Target count must be an integer between 1 and 99'));
      if (mode === 'weeklyQuota' && target > weekDays.length) {
        throw new Error(
          T(
            `目标次数 ${target} 超过可用日 ${weekDays.length}（请增加提醒日或降低目标次数）`,
            `Target count ${target} exceeds the available days ${weekDays.length} (add reminder days or lower the target count)`,
          ),
        );
      }
      const requireDistinctDays = !!$('#rm-health-distinct')?.checked;
      const cMode = $('#rm-health-completion')?.value === 'count' ? 'count' : 'single';
      const ctRaw = String($('#rm-health-ctarget')?.value ?? '').trim();
      let targetCount = 1;
      if (cMode === 'count') {
        const n = Number(ctRaw);
        if (ctRaw === '' || !Number.isInteger(n) || n < 1 || n > 99) throw new Error(T('累计次数需为 1–99 的整数', 'Total check-ins must be an integer between 1 and 99'));
        targetCount = n;
      } else {
        const n = Number(ctRaw);
        targetCount = ctRaw !== '' && Number.isInteger(n) && n >= 1 && n <= 99 ? n : 1;
      }
      return {
        type: 'health',
        name,
        category,
        note,
        cadence: { mode, everyMinutes, startTime, endTime, time, weekDays },
        quota: { period, target, requireDistinctDays },
        completion: { mode: cMode, targetCount },
        weeklySummary: { included: $('#rm-health-weekly-included')?.checked !== false },
      };
    }
    if (type === 'countdown') {
      const expiryDate = ($('#rm-expiry')?.value || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) throw new Error(T('请选择到期日', 'Please choose a due date'));
      const leadRaw = String($('#rm-cd-lead')?.value ?? '').trim();
      const leadDays = Number(leadRaw);
      if (leadRaw === '' || !Number.isInteger(leadDays) || leadDays < 0 || leadDays > 3650) throw new Error(T('提前天数需为 0–3650 的整数', 'Days before must be an integer between 0 and 3650'));
      const fVal = $('#rm-cd-freq')?.value;
      const fMode = ['once', 'daily', 'interval'].includes(fVal) ? fVal : 'interval';
      const evRaw = String($('#rm-cd-every')?.value ?? '').trim();
      let everyDays = 2;
      if (fMode === 'interval') {
        const n = Number(evRaw);
        if (evRaw === '' || !Number.isInteger(n) || n < 1 || n > 365) throw new Error(T('间隔天数需为 1–365 的整数', 'Interval days must be an integer between 1 and 365'));
        everyDays = n;
      } else {
        const n = Number(evRaw);
        everyDays = evRaw !== '' && Number.isInteger(n) && n >= 1 && n <= 365 ? n : 2;
      }
      const winRaw = String($('#rm-cd-confirm')?.value ?? '').trim();
      const confirmWindowHours = Number(winRaw);
      if (winRaw === '' || !Number.isInteger(confirmWindowHours) || confirmWindowHours < 1 || confirmWindowHours > 168) {
        throw new Error(T('回复有效期需为 1–168 的整数小时', 'Reply window must be an integer number of hours between 1 and 168'));
      }
      const askAtDue = !!$('#rm-cd-ask')?.checked;
      const toneRaw = ($('#rm-cd-tone')?.value || '').trim();
      const tone = (toneRaw || 'auto').slice(0, 30);
      return {
        type: 'countdown',
        name,
        category,
        note,
        expiryDate,
        longTerm: false,
        repeatYearly: false,
        countdown: { leadDays, freq: { mode: fMode, everyDays }, askAtDue, confirmWindowHours, tone },
      };
    }
    const dueMode = $('#rm-due-mode')?.value === 'cycle' ? 'cycle' : 'fixed';
    const weekendPolicy = $('#rm-weekend-policy')?.value || 'inherit';
    const holidayPolicy = $('#rm-holiday-policy')?.value || 'inherit';
    const pointPolicy = $('#rm-point-policy')?.value === 'advance' ? 'advance' : 'none';
    const pendingDf = modalState.pendingDataFile;
    const savedDf = modalState.reminder && modalState.reminder.dataFile;
    const hasData = !!(pendingDf || savedDf);
    const dfRowCount = Number(pendingDf ? pendingDf.rowCount : savedDf ? savedDf.rowCount : 0) || 0;
    let dataStartRow = 1;
    if (hasData) {
      const startEl = $('#rm-data-start-row');
      const rawVal =
        startEl && startEl.value !== undefined && String(startEl.value).trim() !== ''
          ? startEl.value
          : modalState.dataStartRowDraft;
      const n = Number(rawVal);
      if (
        rawVal === null ||
        rawVal === undefined ||
        String(rawVal).trim() === '' ||
        !Number.isInteger(n) ||
        n < 1 ||
        n > dfRowCount
      ) {
        throw new Error(T(`起始行需为 1–${dfRowCount} 的整数`, `Start row must be an integer between 1 and ${dfRowCount}`));
      }
      dataStartRow = n;
    }
    // 记录 #13：实时链接——本次没有待上传快照时附带 dataSource（路径为空则不带，避免误清空已有链接）
    const dsInputs = readDataSourceInputs(document);
    const savedDs = modalState.reminder && modalState.reminder.dataSource ? modalState.reminder.dataSource : null;
    const pendingDs = modalState.pendingDataSource || null;
    let dataSource = null;
    if (dsInputs.path) {
      const fallbackStart =
        savedDs && savedDs.startRow ? savedDs.startRow : pendingDs && pendingDs.startRow ? pendingDs.startRow : 1;
      dataSource = {
        type: 'file',
        path: dsInputs.path,
        sheet: dsInputs.sheet || null,
        jsonPath: dsInputs.jsonPath || null,
        startRow: hasData ? dataStartRow : fallbackStart,
      };
    } else if (pendingDs && pendingDs.path) {
      dataSource = { ...pendingDs, startRow: hasData ? dataStartRow : pendingDs.startRow || 1 };
    }
    const dsPayload = dataSource && !pendingDf ? { dataSource } : {};
    if (dueMode === 'cycle') {
      const dueCycle = readCycleFromDom();
      if (dueCycle.mode === 'day') {
        if (!DUE_CYCLE_DAY_UNITS.includes(dueCycle.unit)) throw new Error(T('请选择周期规则（每周不支持「周期第 # 天」）', 'Please choose a cycle rule (weekly does not support "day # of the period")'));
        const cap = dueCycleDayCap(dueCycle.unit) || 1;
        const day = dueCycle.day;
        if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > cap) {
          throw new Error(T(`第 # 天需为 1–${cap} 的整数`, `Day # must be an integer between 1 and ${cap}`));
        }
      } else if (!DUE_CYCLE_UNITS.includes(dueCycle.unit)) {
        throw new Error(T('请选择周期规则', 'Please choose a cycle rule'));
      }
      const rules = collectRules(modalState.cycleLimit);
      return {
        type,
        name,
        category,
        note,
        expiryDate: '',
        longTerm: false,
        repeatYearly: false,
        dueMode,
        dueCycle,
        weekendPolicy,
        holidayPolicy,
        pointPolicy,
        rules,
        dataStartRow,
        ...dsPayload,
      };
    }
    const longTerm = !!$('#rm-longterm')?.checked;
    const expiryDate = ($('#rm-expiry')?.value || '').trim();
    if (!longTerm && !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) throw new Error(T('请选择到期日（或勾选长期有效）', 'Please choose a due date (or tick No expiry)'));
    const repeatYearly = !longTerm && !!$('#rm-repeat')?.checked;
    const rules = collectRules();
    return {
      type,
      name,
      category,
      note,
      expiryDate: longTerm ? '' : expiryDate,
      longTerm,
      repeatYearly,
      dueMode: 'fixed',
      dueCycle: null,
      weekendPolicy,
      holidayPolicy,
      pointPolicy,
      rules,
      dataStartRow,
      ...dsPayload,
    };
  }

  async function previewNote(dlg) {
    const box = $('#rm-note-preview', dlg || document);
    if (!box || !modalState) return;
    const note = $('#rm-note', dlg || document)?.value || '';
    if (modalState.type === 'document') {
      box.innerHTML = note.trim() ? `<div class="preview-note">${esc(note)}</div>` : `<p class="hint">${T('备注为空。', 'The note is empty.')}</p>`;
      return;
    }
    const pending = modalState.pendingDataFile;
    const saved = modalState.reminder && modalState.reminder.dataFile;
    const hasData = !!(pending || saved);
    const rowCount = Number(pending ? pending.rowCount : saved ? saved.rowCount : 0) || 0;
    let dataStartRow = 1;
    if (hasData) {
      const startEl = $('#rm-data-start-row', dlg || document);
      const rawVal =
        startEl && startEl.value !== undefined && String(startEl.value).trim() !== ''
          ? startEl.value
          : modalState.dataStartRowDraft;
      const n = Number(rawVal);
      if (
        rawVal === null ||
        rawVal === undefined ||
        String(rawVal).trim() === '' ||
        !Number.isInteger(n) ||
        n < 1 ||
        n > rowCount
      ) {
        box.innerHTML = `<p class="form-error">${T(`起始行需为 1–${esc(String(rowCount))} 的整数`, `Start row must be an integer between 1 and ${esc(String(rowCount))}`)}</p>`;
        return;
      }
      dataStartRow = n;
    }
    const dueMode = $('#rm-due-mode', dlg || document)?.value === 'cycle' ? 'cycle' : 'fixed';
    const p = { note, dataStartRow, dueMode, reminderId: modalState.reminder ? modalState.reminder.id : null };
    if (dueMode === 'cycle') {
      p.dueCycle = readCycleFromDom();
    } else {
      p.expiryDate = ($('#rm-expiry', dlg || document)?.value || '').trim();
      p.longTerm = !!$('#rm-longterm', dlg || document)?.checked;
      p.repeatYearly = !p.longTerm && !!$('#rm-repeat', dlg || document)?.checked;
    }
    if (pending) p.pendingDataFile = { name: pending.name, dataBase64: pending.dataBase64, sheet: pending.sheet };
    else if (!saved) p.dataFileRemoved = true;
    // 记录 #13：实时链接（已保存或刚填的路径）参与备注预览；不可用时后端回退快照并给提示
    if (!pending) {
      const dsInputs = readDataSourceInputs(dlg || document);
      const pendingDs = modalState.pendingDataSource;
      if (dsInputs.path) {
        p.dataSource = {
          type: 'file',
          path: dsInputs.path,
          sheet: dsInputs.sheet || null,
          jsonPath: dsInputs.jsonPath || null,
          startRow: dataStartRow,
        };
      } else if (pendingDs && pendingDs.path) {
        p.dataSource = pendingDs;
      }
    }
    box.innerHTML = `<p class="hint">${T('计算中…', 'Calculating…')}</p>`;
    try {
      const res = await api('/api/note-preview', { method: 'POST', body: p });
      const header = res.dueDate
        ? `<p class="hint">${T(
            `第一次提醒：${esc(res.dueDate)}${res.row ? ` · 第 ${esc(String(res.row))} 行${res.total ? ` / 共 ${esc(String(res.total))} 行` : ''}` : ''}`,
            `First reminder: ${esc(res.dueDate)}${res.row ? ` · row ${esc(String(res.row))}${res.total ? ` / ${esc(String(res.total))} rows in total` : ''}` : ''}`,
          )}</p>`
        : `<p class="hint">${T('当前没有到期日，提醒不会发送；下面是备注原样内容：', 'There is no due date right now, so no reminder will be sent; below is the note as it is:')}</p>`;
      const body =
        res.noteText && String(res.noteText).trim()
          ? `<div class="preview-note">${esc(res.noteText)}</div>`
          : `<p class="hint">${T('备注为空。', 'The note is empty.')}</p>`;
      box.innerHTML = header + body + noteSyntaxHint();
    } catch (err) {
      box.innerHTML = `<p class="form-error">${esc(err.message || T('预览失败', 'Preview failed'))}</p>`;
    }
  }

  async function previewReminder() {
    const box = $('#rm-preview');
    if (!box || !modalState) return;
    let payload;
    try {
      payload = collectReminderForm();
    } catch (err) {
      box.innerHTML = `<p class="form-error">${esc(err.message)}</p>`;
      return;
    }
    if (modalState.type === 'general') {
      payload.reminderId = modalState.reminder ? modalState.reminder.id : null;
      if (modalState.pendingDataFile) {
        const p = modalState.pendingDataFile;
        payload.pendingDataFile = { name: p.name, dataBase64: p.dataBase64, sheet: p.sheet };
      } else if (!(modalState.reminder && modalState.reminder.dataFile)) {
        payload.dataFileRemoved = true;
      }
    }
    box.innerHTML = `<p class="hint">${T('计算中…', 'Calculating…')}</p>`;
    try {
      const res = await api('/api/preview', { method: 'POST', body: payload });
      if (!res.instances || !res.instances.length) {
        box.innerHTML = `<p class="hint">${T('接下来没有需要发送的提醒（可能长期有效、已过期，或提醒规则未启用）。', 'There are no reminders to send next (it may have no expiry, already be expired, or have no enabled rules).')}</p>`;
        return;
      }
      const truncated = Number(res.total) > res.instances.length;
      box.innerHTML =
        res.instances
          .map(
            (inst) =>
              `<div class="preview-item"><span class="mono">${esc(inst.finalDate)} ${esc(inst.time)}</span><span>${esc(inst.summary)}</span>${
                inst.noteText ? `<div class="preview-note">${esc(inst.noteText)}</div>` : ''
              }</div>`,
          )
          .join('') +
        (truncated
          ? `<p class="hint">${T(
              `共 ${esc(String(res.total))} 条，仅显示最早的 ${esc(String(res.instances.length))} 条（按发送时间从早到晚）。`,
              `${esc(String(res.total))} in total, showing only the earliest ${esc(String(res.instances.length))} (sorted by send time, earliest first).`,
            )}</p>`
          : '');
    } catch (err) {
      box.innerHTML = `<p class="form-error">${esc(err.message || T('预览失败', 'Preview failed'))}</p>`;
    }
  }

  async function saveReminder() {
    if (!modalState || modalState.saving) return;
    hideFormError();
    let payload;
    try {
      payload = collectReminderForm();
    } catch (err) {
      showFormError(err.message);
      return;
    }
    const btn = $('#rm-save');
    modalState.saving = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = T('保存中…', 'Saving…');
    }
    const pendingData = modalState.type === 'general' && modalState.pendingDataFile ? modalState.pendingDataFile : null;
    try {
      let id;
      let failedData = false;
      // 记录 #9：保存响应里的告警（提醒点晚于避让后到期日）→ 保存后用 toast 提示，不阻止保存
      let saveWarnings = [];
      const isEdit = !!modalState.reminder;
      if (isEdit) {
        id = modalState.reminder.id;
        // 编辑已有提醒时若换了新的数据表：先上传新表（服务端按新表重建 rowCount），再 PUT 提醒，
        // 否则旧 rowCount 校验会先于新表生效而拒绝较大的起始行。
        if (pendingData) {
          try {
            await api(`/api/reminders/${id}/datafile`, {
              method: 'POST',
              body: { name: pendingData.name, dataBase64: pendingData.dataBase64, sheet: pendingData.sheet },
            });
          } catch {
            failedData = true;
          }
        }
        const putRes = await api(`/api/reminders/${id}`, { method: 'PUT', body: payload });
        saveWarnings = putRes && Array.isArray(putRes.warnings) ? putRes.warnings : [];
      } else {
        const res = await api('/api/reminders', { method: 'POST', body: payload });
        id = res.id;
        saveWarnings = res && Array.isArray(res.warnings) ? res.warnings : [];
      }
      let failed = 0;
      if (!isEdit && modalState.pendingPhotos.length) {
        for (const p of modalState.pendingPhotos) {
          try {
            const dataBase64 = await fileToBase64(p.file);
            await uploadPhoto(id, { dataBase64, mime: p.file.type, name: p.file.name, label: p.label });
          } catch {
            failed++;
          }
        }
      }
      if (!isEdit && pendingData) {
        try {
          await api(`/api/reminders/${id}/datafile`, {
            method: 'POST',
            body: { name: pendingData.name, dataBase64: pendingData.dataBase64, sheet: pendingData.sheet },
          });
        } catch {
          failedData = true;
        }
      }
      closeReminderModal();
      const failParts = [];
      if (failed) failParts.push(T(`有 ${failed} 张照片上传失败`, `${failed} photo(s) failed to upload`));
      if (failedData) failParts.push(T('数据表格上传失败，请检查文件后重试', 'the data table failed to upload, please check the file and try again'));
      if (failParts.length) showToast(T(`提醒已保存，但${failParts.join('，')}`, `Reminder saved, but ${failParts.join('; ')}`), 'error');
      else if (saveWarnings.length) showToast(T('已保存，注意：有提醒点晚于避让后的到期日，这条提醒会在到期之后才提醒你，请检查提醒规则', 'Saved. Note: a reminder point falls after the adjusted due date, so this reminder will reach you after the due date — please check the reminder rules'), 'error');
      else showToast(T('已保存', 'Saved'), 'ok');
      await load();
    } catch (err) {
      modalState.saving = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = T('保存', 'Save');
      }
      showFormError(err.message || T('保存失败', 'Save failed'));
    }
  }

  async function deleteCurrentReminder() {
    if (!modalState || !modalState.reminder) return;
    const reminder = modalState.reminder;
    const ok = await confirmDialog({
      title: T('删除提醒', 'Delete reminder'),
      message: T(
        `确定删除「${reminder.name}」吗？它的照片与提醒记录会一并删除，不可恢复。`,
        `Delete "${reminder.name}"? Its photos and reminder records will be deleted too. This cannot be undone.`,
      ),
      confirmText: T('删除', 'Delete'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/reminders/${reminder.id}`, { method: 'DELETE' });
      closeReminderModal();
      showToast(T('已删除', 'Deleted'));
      await load();
    } catch (err) {
      showFormError(err.message || T('删除失败', 'Delete failed'));
    }
  }

  // ---------- 健康打卡（记录 #2：手动打卡一次 count=1） ----------
  const checkingIds = new Set();

  function applyCheckinProgress(progress) {
    if (!progress || !progress.healthId) return;
    if (!state.healthProgress) state.healthProgress = { day: {}, week: {}, loaded: true };
    const id = progress.healthId;
    state.healthProgress.day[id] = { ...progress };
    // 周周期视图与日周期共用 today/week/streak 字段，直接合并，保持列表即时更新
    state.healthProgress.week[id] = { ...(state.healthProgress.week[id] || {}), ...progress, period: 'week' };
  }

  async function checkinHealth(id) {
    if (!id || checkingIds.has(id)) return;
    checkingIds.add(id);
    const findBtn = () => document.querySelector(`[data-action="checkin-health"][data-id="${id}"]`);
    const btn = findBtn();
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/checkins', { method: 'POST', body: { healthId: id, count: 1 } });
      const prog = res && res.progress ? res.progress : null;
      applyCheckinProgress(prog);
      const r = state.data ? state.data.reminders.find((x) => x.id === id) : null;
      const isWeek = !!(r && r.quota && r.quota.period === 'week');
      let msg = T('已打卡', 'Checked in');
      if (prog) {
        const cur = isWeek ? prog.week : prog.today;
        if (cur) msg = T(`已打卡：${isWeek ? '本周' : '今日'} ${cur.done}/${cur.target}`, `Checked in: ${isWeek ? 'this week' : 'today'} ${cur.done}/${cur.target}`);
      }
      showToast(msg);
      renderApp();
      await load();
    } catch (err) {
      showToast(err.message || T('打卡失败', 'Check-in failed'), 'error');
    } finally {
      checkingIds.delete(id);
      const still = findBtn();
      if (still) still.disabled = false;
    }
  }

  // C12 撤销打卡：撤销该健康提醒最近一条打卡记录
  async function undoCheckin(id) {
    if (!id || checkingIds.has(id)) return;
    checkingIds.add(id);
    const findBtn = () => document.querySelector(`[data-action="undo-checkin"][data-id="${id}"]`);
    const btn = findBtn();
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/checkins/undo', { method: 'POST', body: { healthId: id } });
      const prog = res && res.progress ? res.progress : null;
      applyCheckinProgress(prog);
      const r = state.data ? state.data.reminders.find((x) => x.id === id) : null;
      const isWeek = !!(r && r.quota && r.quota.period === 'week');
      let msg = T('已撤销一次打卡', 'Last check-in undone');
      if (prog) {
        const cur = isWeek ? prog.week : prog.today;
        if (cur) msg = T(`已撤销：${isWeek ? '本周' : '今日'} ${cur.done}/${cur.target}`, `Undone: ${isWeek ? 'this week' : 'today'} ${cur.done}/${cur.target}`);
      }
      showToast(msg);
      renderApp();
      await load();
    } catch (err) {
      showToast(err.message || T('撤销失败', 'Undo failed'), 'error');
    } finally {
      checkingIds.delete(id);
      const still = findBtn();
      if (still) still.disabled = false;
    }
  }

  // ---------- 通用动作 ----------
  function setTab(tab) {
    if (!TABS.includes(tab) || state.tab === tab) return;
    captureHolidayDraft();
    state.tab = tab;
    persistView();
    renderApp();
    window.scrollTo(0, 0);
  }

  async function toggleArchive(id, archived) {
    try {
      await api(`/api/reminders/${id}/archive`, { method: 'POST', body: { archived: !archived } });
      showToast(archived ? T('已恢复', 'Restored') : T('已归档', 'Archived'));
      await load();
    } catch (err) {
      showToast(err.message || T('操作失败', 'Action failed'), 'error');
    }
  }

  async function handleAction(action, el) {
    // 批次 C26：界面语言切换（中文 / EN）
    if (action === 'set-ui-lang') {
      setUiLang(el.dataset.lang);
      return;
    }
    if (action === 'reload') {
      state.error = null;
      state.loading = true;
      renderApp();
      load();
      return;
    }
    if (action === 'go-settings') {
      setTab('settings');
      return;
    }
    // 批次 C14：总览页「数据默认保存在……」提示条的「去设置」「不再提示」
    if (action === 'go-settings-tab') {
      setTab('settings');
      return;
    }
    if (action === 'dismiss-datadir-hint') {
      state.datadirHintDismissed = true;
      try {
        localStorage.setItem(DATADIR_HINT_KEY, '1');
      } catch {
        /* ignore */
      }
      renderApp();
      return;
    }
    if (action === 'go-holidays') {
      captureHolidayDraft();
      const y = Number(el.dataset.year);
      if (Number.isInteger(y)) state.holidayYear = y;
      if (state.tab === 'holidays') {
        renderApp();
      } else {
        state.tab = 'holidays';
        persistView();
        renderApp();
      }
      return;
    }
    if (action === 'new-reminder') {
      const t = REMINDER_TYPES.includes(el.dataset.type) ? el.dataset.type : 'general';
      openReminderModal({ type: t });
      return;
    }
    if (action === 'checkin-health') {
      checkinHealth(el.dataset.id);
      return;
    }
    if (action === 'undo-checkin') {
      undoCheckin(el.dataset.id);
      return;
    }
    if (action === 'open-reminder') {
      const r = state.data.reminders.find((x) => x.id === el.dataset.id);
      if (r) openReminderModal({ type: r.type, reminder: r });
      return;
    }
    if (action === 'toggle-thumb') {
      const img = $('img', el);
      const src = img ? img.getAttribute('src') : '';
      if (!src) return;
      openPhotoViewer(src, { label: el.dataset.photoLabel || '', name: el.dataset.photoName || '' });
      return;
    }
    if (action === 'toggle-archive') {
      toggleArchive(el.dataset.id, el.dataset.archived === '1');
      return;
    }
    // ----- 节假日 -----
    if (action === 'toggle-holiday-history') {
      captureHolidayDraft();
      const hd = state.data.meta.holidays;
      const hg = holidayYearGroups(state.data.holidays.years || {}, hd.currentYear, hd.nextYear, state.holidayYear, state.holidayHistoryOpen);
      // 以「实际展开态」取反：选中历史年份强制展开时，点击也能真正收起
      state.holidayHistoryOpen = !hg.open;
      if (!state.holidayHistoryOpen && hg.yearInHistory) {
        // 收起时若选中历史年份，切回下一年，避免强制展开导致收起无效
        state.holidayYear = hd.nextYear;
      }
      persistView();
      renderApp();
      return;
    }
    if (action === 'set-holiday-year') {
      captureHolidayDraft();
      state.holidayYear = Number(el.dataset.year);
      persistView();
      renderApp();
      return;
    }
    if (action === 'add-range') {
      captureHolidayDraft();
      const year = state.holidayYear;
      const draft = ensureHolidayDraft(year);
      const entry = draft.entries[Number(el.dataset.entry)];
      if (!entry) return;
      if (!Array.isArray(entry.ranges)) entry.ranges = [{ start: '', end: '' }];
      entry.ranges.push({ start: '', end: '' });
      renderApp();
      return;
    }
    if (action === 'remove-range') {
      captureHolidayDraft();
      const year = state.holidayYear;
      const draft = ensureHolidayDraft(year);
      const entry = draft.entries[Number(el.dataset.entry)];
      const idx = Number(el.dataset.range);
      if (entry && Array.isArray(entry.ranges) && entry.ranges.length > 1) {
        entry.ranges.splice(idx, 1);
        renderApp();
      }
      return;
    }
    // 批次 C25：节假日条目可增删（名称用户自定义）
    if (action === 'add-holiday') {
      captureHolidayDraft();
      const year = state.holidayYear;
      const draft = ensureHolidayDraft(year);
      draft.entries.push({ name: '', ranges: [{ start: '', end: '' }] });
      renderApp();
      return;
    }
    if (action === 'remove-holiday') {
      captureHolidayDraft();
      const year = state.holidayYear;
      const draft = ensureHolidayDraft(year);
      draft.entries.splice(Number(el.dataset.entry), 1);
      // 至少保留一条空行，避免表单空成一片（再点「+ 添加节假日」即可）
      if (!draft.entries.length) draft.entries.push({ name: '', ranges: [{ start: '', end: '' }] });
      renderApp();
      return;
    }
    // 批次 C25：从内置配置库套用某国家/地区的该年安排（只覆盖表单草稿，不自动保存）
    if (action === 'apply-holiday-preset') {
      const sel = document.getElementById('holiday-preset-select');
      const pid = sel ? sel.value : '';
      if (!pid) {
        showHolidayError(T('请先选择国家/地区', 'Please choose a Country/Region first'));
        return;
      }
      const presets = (state.holidayPresets && Array.isArray(state.holidayPresets.presets) ? state.holidayPresets.presets : []).filter(Boolean);
      const preset = presets.find((p) => p.id === pid);
      if (!preset) {
        showHolidayError(T('配置库中找不到该国家/地区', 'That Country/Region is not in the preset library'));
        return;
      }
      const year = state.holidayYear;
      const saved = state.data && state.data.holidays && state.data.holidays.years ? state.data.holidays.years[String(year)] : null;
      const plan = buildHolidayPresetDraft(preset, year, saved);
      const label = holidayPresetCountry(preset);
      if (plan.mode === 'preserved') {
        hideHolidayError();
        showToast(
          T(
            `配置库中「${label}」暂无 ${year} 年节假日安排；该年已有数据，保留不覆盖`,
            `The preset library has no ${year} holiday schedule for "${label}"; this year already has data, left unchanged`,
          ),
        );
        return;
      }
      if (plan.mode === 'empty') {
        showHolidayError(
          T(
            `配置库中「${label}」暂无 ${year} 年节假日安排，也没有可用的节假日名称模板`,
            `The preset library has no ${year} holiday schedule for "${label}" and no holiday names are available`,
          ),
        );
        return;
      }
      hideHolidayError();
      // 不先 captureHolidayDraft()：直接覆盖草稿，避免把旧表单内容读回来
      state.holidayDrafts[year] = plan.draft;
      renderApp();
      if (plan.mode === 'names') {
        showToast(
          T(
            `已套用「${label}」：配置库暂无 ${year} 年日期安排，已填入 ${plan.count} 个节假日名称，请填写日期后保存`,
            `Applied "${label}": the preset library has no ${year} dates yet, so ${plan.count} holiday names were filled in with dates left blank — please fill in the dates and save`,
          ),
        );
      } else {
        showToast(
          T(
            `已套用「${label}」${year} 年预设，请核对后保存`,
            `Applied the "${label}" ${year} preset — please check it and then save`,
          ),
        );
      }
      return;
    }
    if (action === 'add-workday') {
      const input = document.getElementById('workday-date-input');
      const val = (input && input.value ? input.value : '').trim();
      if (!val) {
        showHolidayError(T('请先选择要添加的调休上班日日期', 'Please choose the date of the make-up workday to add'));
        return;
      }
      hideHolidayError();
      captureHolidayDraft();
      const year = state.holidayYear;
      const draft = ensureHolidayDraft(year);
      if (!draft.workdays.includes(val)) draft.workdays.push(val);
      draft.workdays.sort();
      renderApp();
      return;
    }
    if (action === 'remove-workday') {
      hideHolidayError();
      captureHolidayDraft();
      const year = state.holidayYear;
      const draft = ensureHolidayDraft(year);
      draft.workdays = draft.workdays.filter((w) => w !== el.dataset.date);
      renderApp();
      return;
    }
    if (action === 'save-holiday') {
      saveHoliday(el.dataset.confirm === '1');
      return;
    }
    if (action === 'clear-holiday') {
      const year = state.holidayYear;
      const ok = await confirmDialog({
        title: T(`清空 ${year} 年节假日`, `Clear ${year} holidays`),
        message: T(
          `将清空 ${year} 年的全部节假日与调休上班日，并标记为未录入。确定清空吗？`,
          `This clears all holidays and make-up workdays of ${year} and marks the year as not entered. Clear it?`,
        ),
        confirmText: T('清空', 'Clear'),
        danger: true,
      });
      if (!ok) return;
      try {
        await api(`/api/holidays/${year}`, { method: 'PUT', body: { holidays: [], workdays: [], confirmed: false } });
        skipHolidayCapture = true;
        delete state.holidayDrafts[year];
        showToast(T(`${year} 年节假日已清空`, `${year} holidays cleared`));
        await load();
        skipHolidayCapture = false;
      } catch (err) {
        skipHolidayCapture = false;
        showHolidayError(err.message || T('清空失败', 'Clear failed'));
      }
      return;
    }
    // ----- 设置 -----
    if (action === 'save-settings') {
      saveSettings();
      return;
    }
    if (action === 'save-remote') {
      saveRemote(el);
      return;
    }
    if (action === 'change-datadir') {
      changeDatadir(el);
      return;
    }
    if (action === 'reset-datadir') {
      resetDatadir(el);
      return;
    }
    if (action === 'install-scheduler') {
      installScheduler();
      return;
    }
    if (action === 'uninstall-scheduler') {
      uninstallScheduler();
      return;
    }
    if (action === 'run-notifier') {
      runNotifierNow();
      return;
    }
    if (action === 'backup-now') {
      backupNow();
      return;
    }
    if (action === 'export-key') {
      exportKey();
      return;
    }
    if (action === 'copy-key') {
      copyKey();
      return;
    }
    if (action === 'retry-delivery') {
      retryDelivery(el.dataset.key);
    }
  }

  // ---------- 事件委托 ----------
  document.addEventListener('click', (e) => {
    const nav = e.target.closest('[data-nav]');
    if (nav) {
      setTab(nav.dataset.nav);
      return;
    }
    const el = e.target.closest('[data-action]');
    if (!el) return;
    handleAction(el.dataset.action, el);
  });

  function updateFilterFromElement(t) {
    if (!t || !t.dataset || !t.dataset.filter) return false;
    const f = state.filters;
    switch (t.dataset.filter) {
      case 'doc-query':
        f.docQuery = t.value;
        refreshListOnly('document');
        return true;
      case 'gen-query':
        f.genQuery = t.value;
        refreshListOnly('general');
        return true;
      case 'doc-category':
        f.docCategory = t.value;
        refreshListOnly('document');
        return true;
      case 'gen-category':
        f.genCategory = t.value;
        refreshListOnly('general');
        return true;
      case 'doc-archived':
        f.docShowArchived = t.checked;
        refreshListOnly('document');
        return true;
      case 'gen-archived':
        f.genShowArchived = t.checked;
        refreshListOnly('general');
        return true;
      case 'health-query':
        f.healthQuery = t.value;
        refreshListOnly('health');
        return true;
      case 'health-category':
        f.healthCategory = t.value;
        refreshListOnly('health');
        return true;
      case 'health-archived':
        f.healthShowArchived = t.checked;
        refreshListOnly('health');
        return true;
      case 'cd-query':
        f.cdQuery = t.value;
        refreshListOnly('countdown');
        return true;
      case 'cd-category':
        f.cdCategory = t.value;
        refreshListOnly('countdown');
        return true;
      case 'cd-archived':
        f.cdShowArchived = t.checked;
        refreshListOnly('countdown');
        return true;
      default:
        return false;
    }
  }
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (
      t &&
      t.dataset &&
      (t.dataset.filter === 'doc-query' || t.dataset.filter === 'gen-query' || t.dataset.filter === 'health-query' || t.dataset.filter === 'cd-query')
    )
      updateFilterFromElement(t);
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t && t.dataset && t.dataset.filter && t.dataset.filter.includes('category')) updateFilterFromElement(t);
    if (t && t.dataset && t.dataset.filter && t.dataset.filter.includes('archived')) updateFilterFromElement(t);
  });

  // 节假日编辑表单内回车不触发页面提交/刷新
  document.addEventListener('submit', (e) => {
    if (e.target && e.target.id === 'holiday-form') e.preventDefault();
  });

  // Enter 在节假日调休日期输入框内 = 添加
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target && e.target.id === 'workday-date-input') {
      e.preventDefault();
      handleAction('add-workday', e.target);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      captureHolidayDraft();
      persistView();
    } else if (state.data) {
      load();
    }
  });

  // ---------- SSE 实时刷新 ----------
  let sseStarted = false;
  function startSSE() {
    if (sseStarted || typeof EventSource === 'undefined') return;
    sseStarted = true;
    try {
      const es = new EventSource('/api/events');
      let timer = null;
      es.addEventListener('change', () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (state.data) load();
        }, 250);
      });
      // 连接被重置后由 EventSource 自动重连
      es.addEventListener('error', () => {});
    } catch {
      /* 忽略：退化为手动刷新 */
    }
  }

  // ---------- 启动 ----------
  load().then(() => {
    startSSE();
  });
})();

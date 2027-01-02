// error-en.mjs — 批次 C35：MCP 层报错中文 → 英文（词典从 client/app.js 的 C27 词典原样搬来）
// 仅 server.mjs 的 MCP 路径使用；REST 路径的报错文案保持中文不动（Web UI 的 C27 翻译逻辑仍在 app.js）。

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
  // 批次 C35：MCP 层新增（未知工具 / 未知方法）
  [/^未知工具：(.+)$/, (m) => `Unknown tool: ${m[1]}`],
  [/^未知方法：(.+)$/, (m) => `Unknown method: ${m[1]}`],
];

export { SERVER_ERROR_EN, SERVER_ERROR_LABELS, SERVER_ERROR_PATTERNS };

// 批次 C35：MCP 路径专用翻译（不依赖 UI_LANG，未命中则原样返回）
export function translateServerErrorToEn(msg) {
  const s = String(msg == null ? '' : msg);
  if (!s) return s;
  if (Object.prototype.hasOwnProperty.call(SERVER_ERROR_EN, s)) return SERVER_ERROR_EN[s];
  for (const [re, rep] of SERVER_ERROR_PATTERNS) {
    if (re.test(s)) return typeof rep === 'function' ? s.replace(re, (...a) => rep(a)) : s.replace(re, rep);
  }
  return s;
}

// @ts-check

/**
 * 小球的权限模式：跟随全局 / 主动询问 / 智能授权 / 始终授权。
 *
 * ⭐ **四档替代了原来那个布尔开关**（「协作」开/关）。
 *   原来那一层的语义是「关掉＝投递被 409 拦下 + 后台停」，
 *   现在并进这四档：
 *     - 跟着全局 / 始终授权 → 直接投（不打断）；
 *     - 主动询问 / 智能授权  → 投递前先问一句（这就是原来那层「拦下来」的落点）。
 *   面板里不再保留第二个含义重叠的开关。
 *
 * 这一层是**纯函数**：判定规则不碰 IO，好测、也好在自检里逐档验。
 *
 * @module miniapp/node/permissions
 */

/** 四档权限模式（顺序＝面板里的显示顺序）。 */
export const PERMISSION_MODES = ['follow', 'ask', 'auto', 'always'];

/** 四档的中文名（与宿主 composer 的权限模式选择器同名）。 */
export const PERMISSION_MODE_LABELS = {
  follow: '跟随全局',
  ask: '主动询问',
  auto: '智能授权',
  always: '始终授权',
};

/** 四档在设置面板里的说明。 */
export const PERMISSION_MODE_DESCS = {
  follow: '沿用宿主当前的全局权限模式，宿主怎么设，小球就怎么来，不额外拦你。',
  ask: '每次往目标会话投递之前都先问你一句，你点头才发。',
  auto: '按内容自己判断：普通内容直接投，敏感或越界的内容先问你。',
  always: '不打断，直接投递。',
};

/**
 * 智能授权的敏感内容规则。
 *
 * ⚠️ 这是**内容层面的粗筛**，不是安全边界：宁可多问一句，也不要悄悄把密钥发出去。
 */
export const SENSITIVE_RULES = [
  { id: 'credential', label: '像是在发凭据', re: /(密码|口令|密钥|私钥|证书|api[\s_-]?key|apikey|access[\s_-]?key|token|secret|password|passwd|credential)/i },
  { id: 'identity', label: '像是在发身份信息', re: /(身份证|银行卡|信用卡|社保号|护照号)/i },
  { id: 'session', label: '像是在发会话凭据', re: /(cookie|session[\s_-]?id|authorization:\s*bearer)/i },
];

/**
 * 智能授权的越界内容规则（要动系统、往外发、绕开目标会话）。
 */
export const OUT_OF_SCOPE_RULES = [
  { id: 'destructive', label: '像是要删东西', re: /(rm\s+-rf|rmdir\s+\/s|remove-item[\s\S]{0,40}-recurse|删除全部|清空目录|格式化|format\s+c:|(整个|所有|全部)[^。\n]{0,10}(目录|文件夹|数据|会话|文件)[^。\n]{0,6}(删|清))/i },
  { id: 'exec', label: '像是要执行命令或改库', re: /(drop\s+table|truncate\s+table|exec\s*\(|eval\s*\(|powershell\s+-command|cmd\s+\/c)/i },
  { id: 'exfil', label: '像是要往外发数据', re: /(curl\s+https?:\/\/|wget\s+https?:\/\/|nc\s+-l|base64\s+-w0\s*\|)/i },
  { id: 'privilege', label: '像是要改权限或卸东西', re: /(sudo\s+|chmod\s+777|reg\s+add\s+HKLM|uninstall\s)/i },
  { id: 'other-target', label: '像是要投给别的会话', re: /(转发|抄送|同步给|发给)[^。\n]{0,8}(会话|群|同事|别人)/ },
];

/**
 * 整理权限模式（认这四种，其它一律回默认值）。
 * @param {unknown} value
 * @returns {'follow'|'ask'|'auto'|'always'}
 */
export function normalizePermissionMode(value) {
  const mode = String(value ?? '').trim();
  return PERMISSION_MODES.includes(mode) ? mode : 'follow';
}

/**
 * 把宿主的全局权限模式翻译成「要不要先问」。
 *
 * 宿主的 permissionMode 取值（实测这台机器上是 bypassPermissions）：
 *   bypassPermissions → 宿主自己就放行 ⇒ 小球也别拦
 *   default / acceptEdits / plan → 宿主自己会问 ⇒ 小球跟着问
 *
 * @param {string} globalPermissionMode
 * @returns {{effective: 'always'|'ask', known: boolean}}
 */
export function resolveGlobalMode(globalPermissionMode) {
  const mode = String(globalPermissionMode || '').trim();
  if (!mode) return { effective: 'always', known: false };
  if (mode === 'bypassPermissions') return { effective: 'always', known: true };
  if (mode === 'default' || mode === 'acceptEdits' || mode === 'plan') {
    return { effective: 'ask', known: true };
  }
  return { effective: 'always', known: false };
}

/**
 * 内容粗筛：这条消息要不要先问一句。
 * @param {string} text
 * @returns {{decision: 'allow'|'ask', rule: string, reason: string, hits: Array<{id: string, label: string}>}}
 */
export function classifyContent(text) {
  const src = String(text || '');
  if (!src.trim()) {
    return { decision: 'allow', rule: 'empty', reason: '空内容', hits: [] };
  }
  for (const rule of SENSITIVE_RULES) {
    if (rule.re.test(src)) {
      return {
        decision: 'ask',
        rule: 'sensitive:' + rule.id,
        reason: '命中敏感内容规则（' + rule.label + '）',
        hits: [{ id: rule.id, label: rule.label }],
      };
    }
  }
  for (const rule of OUT_OF_SCOPE_RULES) {
    if (rule.re.test(src)) {
      return {
        decision: 'ask',
        rule: 'out-of-scope:' + rule.id,
        reason: '命中越界内容规则（' + rule.label + '）',
        hits: [{ id: rule.id, label: rule.label }],
      };
    }
  }
  return { decision: 'allow', rule: 'harmless', reason: '没有命中敏感或越界规则', hits: [] };
}

/**
 * 核心判定：这一档模式下，这条投递要不要先问用户。
 *
 * @param {{mode: string, globalPermissionMode?: string, text?: string}} params
 * @returns {{decision: 'allow'|'ask', mode: string, effective: string, rule: string,
 *            reason: string, hits: Array<{id: string, label: string}>}}
 */
export function decideDelivery({ mode, globalPermissionMode, text } = {}) {
  const m = normalizePermissionMode(mode);
  const text0 = String(text || '');
  if (m === 'always') {
    return {
      decision: 'allow',
      mode: m,
      effective: 'always',
      rule: 'always',
      reason: '始终授权：不打断，直接投递',
      hits: [],
    };
  }
  if (m === 'ask') {
    return {
      decision: 'ask',
      mode: m,
      effective: 'ask',
      rule: 'ask-always',
      reason: '主动询问：每次投递前先问你一句',
      hits: [],
    };
  }
  if (m === 'auto') {
    const verdict = classifyContent(text0);
    return {
      decision: verdict.decision,
      mode: m,
      effective: verdict.decision,
      rule: verdict.rule,
      reason: verdict.decision === 'ask'
        ? ('智能授权：' + verdict.reason + '，先问你')
        : ('智能授权：' + verdict.reason + '，直接投递'),
      hits: verdict.hits,
    };
  }
  // follow：真去读宿主当前是什么模式，不是一句「不干预」
  const global = resolveGlobalMode(globalPermissionMode);
  if (!global.known) {
    return {
      decision: 'allow',
      mode: m,
      effective: 'always',
      rule: 'follow-unknown',
      reason: globalPermissionMode
        ? ('跟随全局：宿主全局模式是 ' + globalPermissionMode + '，无法判定，小球不额外拦')
        : '跟随全局：宿主没给全局权限模式，小球不额外拦',
      hits: [],
    };
  }
  if (global.effective === 'ask') {
    return {
      decision: 'ask',
      mode: m,
      effective: 'ask',
      rule: 'follow-global-ask',
      reason: '跟随全局：宿主当前是「主动询问」，所以先问你一句',
      hits: [],
    };
  }
  return {
    decision: 'allow',
    mode: m,
    effective: 'always',
    rule: 'follow-global-always',
    reason: '跟随全局：宿主当前是「始终授权」，直接投递',
    hits: [],
  };
}

/**
 * 面板上显示的一行说明（跟着模式 + 宿主全局状态走）。
 * @param {{mode: string, globalPermissionMode?: string}} params
 * @returns {string}
 */
export function describePermissionMode({ mode, globalPermissionMode } = {}) {
  const m = normalizePermissionMode(mode);
  const base = PERMISSION_MODE_DESCS[m] || '';
  if (m !== 'follow') return base;
  const global = resolveGlobalMode(globalPermissionMode);
  if (!global.known) {
    return base + '（宿主全局：' + (globalPermissionMode || '未读到') + '）';
  }
  return base + '（宿主全局：' + (globalPermissionMode || '未读到') + ' ⇒ 小球按「'
    + PERMISSION_MODE_LABELS[global.effective === 'ask' ? 'ask' : 'always'] + '」行事）';
}

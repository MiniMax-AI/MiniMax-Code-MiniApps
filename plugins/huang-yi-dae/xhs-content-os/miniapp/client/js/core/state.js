export const $ = (id) => document.getElementById(id);
export const stageOrder = ['research', 'outline', 'draft', 'review', 'scheduled', 'published'];
export const stageLabels = { research: '调研', outline: '提纲', draft: '文案', review: '审核', scheduled: '待发布', published: '已发布待复盘' };
export const statusLabels = { inbox: '灵感库', active: '正在进行', done: '已完成', archived: '已归档', someday: '以后再做', dropped: '已放弃' };
export const kindLabels = { idea: '选题', reference: '参考', case: '案例', material: '素材' };
export const materialTypeLabels = { article: '文章', video: '视频', pdf: 'PDF', image: '图片', audio: '音频', text: '文本', link: '链接', other: '其他' };
export const materialBodyLabels = { pending: '正文待处理', link_only: '仅有链接', local: '正文可读', failed: '正文获取失败' };
export const sidebarViews = {
  inspiration: { title: '灵感流', navId: 'nav-inspiration', countId: 'nav-inspiration-count' },
  materials: { title: '素材库', navId: 'nav-materials', countId: 'nav-materials-count' },
  active: { title: '正在做', navId: 'nav-active', countId: 'nav-active-count' },
  featured: { title: '收藏', navId: 'nav-featured', countId: 'nav-featured-count' },
  done: { title: '已完成', navId: 'nav-done', countId: 'nav-done-count' },
  archived: { title: '已归档', navId: 'nav-archived', countId: 'nav-archived-count' }
};
export const workspaceOrder = ['research.md', 'draft.md', 'publish.md'];
export const workspaceLabels = { 'research.md': '调研素材', 'draft.md': '文案成果', 'publish.md': '发布复盘' };

export const state = {
  materialListScrollTop: 0,
  // 按素材 ID 暂存未提交的表单，仅在当前页面会话内有效。
  ideaPointDrafts: new Map(),
  items: [], materials: [], materialQuery: '', materialTab: 'all', materialSource: '', materialType: '', materialPending: new Set(), ideaTab: 'personal', composition: { ideaIds: [], intent: '', format: 'article', revision: 0 }, currentCase: null, caseInterview: null, interviewTurnSink: null, interviewPendingAction: null, interviewUiRefresh: null, caseCreating: false, cases: [], caseDraft: '', caseBlocks: [], caseLeadingNewlines: '', caseTrailingNewlines: '', caseEditingIndex: -1, caseSaving: false, caseDirty: false, caseReferences: [], caseReviews: [], caseCards: null, caseCardsLayout: null, caseCardsExporting: false, casePreviewRendering: false, casePreviewCleanup: null, casePreviewToken: 0, casePreviewMessage: '', caseVideo: null, caseVideoDirty: false, caseVideoSaving: false, materialSelection: null, selectionExcerpt: null, pendingExcerptHighlight: null, query: '', kind: 'all', searchStatus: 'idle', searchResults: [], searchCount: 0, searchError: '', searchIndex: null, sidebarView: 'inspiration', activating: false, featuredSaving: false, dragItemId: '', currentItem: null, currentMaterial: null, focusItemId: '',
  workspace: null, dirtyFiles: new Set(), savingFiles: new Map(), view: 'dashboard',
  detailEditing: false, detailDraft: '', detailBlocks: [], activeBlockIndex: 0, detailLeadingNewlines: '', detailTrailingNewlines: '', detailSaving: false, detailSavingToken: null, materialSaving: false,
  video: null, videoStep: 'points', videoPane: 1, videoSaving: false, videoOpening: false, videoOpenToken: 0, videoRendering: false, videoRenderUrl: '', videoCodeDirty: false, videoDirty: false, videoEditVersion: 0, videoPointsDirty: false, videoSceneRenderToken: 0, materialAiOpen: false,
  dragNode: null, externalDropSaving: false, routeToken: 0, videoGenerationToken: 0, videoRenderCleanup: null
};

const agentHolder = { api: window.miniapp?.agent };
export const agentApi = agentHolder.api;
export const agentAvailable = Boolean(agentApi && ['run','answer','reply','cancel'].every((name) => typeof agentApi[name] === 'function'));
export function setAgentApiForTest(nextApi) {
  agentHolder.api = nextApi;
  return nextApi;
}
export function isAgentAvailableNow() {
  const api = agentHolder.api;
  return Boolean(api && ['run','answer','reply','cancel'].every((name) => typeof api[name] === 'function'));
}
export function currentAgentApi() { return agentHolder.api; }

export const copilot = {
  ready: false, loaded: false, itemId: '', contextToken: 0, callToken: 0, pendingItemId: null, rootSessionId: null, messages: [], mode: 'chat', unsettled: false, active: false, stopping: false,
  activeRequestId: null, streamMessageId: null, streamNode: null, streamClosed: true,
  skillId: '', localOnly: false, preparing: false, preparingToken: 0, renderFrame: 0, lastRenderAt: 0,
  metrics: { deltaCount: 0, maxDeltaGapMs: 0, lastDeltaAt: 0, lastEventAt: 0, startedAt: 0, finishedAt: 0 }, watchdogTimer: null,
  permissions: new Map(), pendingQuestion: null, eventStatus: null, outcomeUnknown: false, saveTimer: null, saveChain: Promise.resolve()
};

export function createEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

export function icon(name, small = false) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', small ? 'icon sm' : 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
}


export const errorMessages = {
  internal_error: '本地服务暂时无法完成操作，请稍后重试。',
  item_not_found: '没有找到这个条目，它可能已被移动或重命名。',
  material_not_found: '没有找到这个素材，请返回素材库重试。',
  workspace_items_missing: '这个目录里没有 10_Items 文件夹，请选择包含灵感库的工作区。',
  invalid_workspace_root: '工作区目录无效，请检查路径后重试。',
  invalid_video_plan: '视频脚本的时间轴或参数不完整，请检查分镜后再保存。',
  invalid_video_code: '渲染代码不能为空，且不能超过 500,000 字符。',
  invalid_content_format: '内容类型无效，请刷新后重试。',
  body_too_large: '内容过大，请拆分成较小文件后再试。',
  invalid_json: '提交内容格式有误，请刷新后重试。',
  invalid_transition: '当前状态不能执行这个操作。',
  skill_not_found: '没有找到这个技能，可能已被移除。',
  video_artifact_not_found: '这个案例还没有生成视频，请先完成代码生成。',
  invalid_material: '素材内容为空或格式不正确，请检查后再保存。',
  invalid_material_flags: '收藏或归档状态无效，请刷新后重试。',
  invalid_material_meta: '来源或类型无效，请检查后重试。',
  invalid_url: '链接格式不正确，请输入完整的 http(s) 地址。',
  invalid_inspiration: '灵感内容为空或格式不正确，请检查后再保存。',
  invalid_workspace_file: '这个工作区文件不存在或类型不支持。',
  invalid_status: '条目状态无效，请刷新后重试。',
  invalid_featured: '收藏状态无效，请刷新后重试。',
  invalid_title: '标题不能为空，且不能超过 200 个字符。',
  invalid_description: '说明不能为空，且不能超过 20,000 个字符。',
  invalid_excerpt: '原文摘录不能超过 20,000 个字符。',
  invalid_request_id: '提交标识无效，请刷新后重试。',
  invalid_body: '正文为空或格式不支持，请粘贴 Markdown 正文后再保存。',
  body_already_local: '这条素材已有正文。确认覆盖后才能替换。',
  material_asset_not_found: '附件不存在或已被移动。',
  invalid_material_asset: '附件地址无效，请刷新后重试。',
  invalid_media_target: '这条素材没有可下载的媒体附件。',
  media_already_local: '媒体已在本地。',
  clip_fetch_failed: '链接剪藏失败，请检查网络后在阅读页重试。',
  clip_login_required: '这个页面需要登录，未保存登录页内容。可以导入已剪藏的正文。',
  clip_body_too_short: '页面没有足够的正文，可能是登录提示或空页面。',
  clip_already_local: '已有正文，未重新剪藏。',
  invalid_clip_target: '只有链接素材可以剪藏正文。',
  invalid_item_id: '条目编号无效，请刷新后重试。',
  invalid_content: '内容为空或超过允许长度。',
  invalid_skill_id: '技能标识无效，请刷新后重试。',
  invalid_copilot_state: '对话状态格式不正确，请刷新后重试。',
  invalid_material_id: '素材编号无效，请返回素材库重试。',
  invalid_source_type: '素材来源类型不支持。',
  invalid_stage: '创作阶段无效，请刷新后重试。',
  invalid_video_artifact: '视频文件为空或格式不正确。',
  invalid_copilot_item: '对话绑定的条目无效。',
  AGENT_RESULT_INVALID: 'AI 返回的结果格式不对，已记录日志；可以重试，反复出现请查看诊断日志。',
  AGENT_EVENT_INVALID: 'AI 返回的中间事件格式不对，已跳过这一段并记录日志。',
  API_RESPONSE_INVALID: '本地服务返回的内容不是有效 JSON，已记录日志；请稍后重试。',
  API_RESPONSE_EMPTY: '本地服务没有返回内容，已记录日志；请稍后重试。',
  NETWORK_TIMEOUT: '这次等待超时了，可能是模型或检索较慢；当前内容已保留，请稍后重试。',
  NETWORK_ERROR: '连接本地服务失败，可能服务已停止或断开；内容已尽量保存，重试即可。',
  search_unavailable: '还没有接入可用的检索服务（需要宿主授权搜索插件），可以先手动添加素材。',
  search_failed: '检索没有完成，可能是搜索插件或网络较慢；已记录日志，可稍后重试。',
  search_result_invalid: '检索结果格式不完整，异常条目已跳过并记录日志。',
  no_results: '这次没有找到可用的近期案例，可以换个主题或时间范围。',
  generation_unavailable: '自动提炼能力还没接入，已有列表保持不变。',
  invalid_diagnostic: '诊断日志格式不正确或条目过多。',
  case_not_found: '没有找到这个案例，可能已被删除或移动。',
  material_ambiguous: '找到了多个同名素材，请检查素材文件。',
  id_sequence_exhausted: '今日编号已用尽，请明天再试。',
  item_ambiguous: '找到了多个同编号条目，请检查条目文件。',
  invalid_case_cards: '卡片配置或分页数据格式不正确，请刷新后重试。',
  invalid_case_card_image: '导出的卡片图片无效或超出体积上限（10 MB）。',
  case_card_image_not_found: '没有找到这张已导出的卡片图片。',
  draft_conflict: '文件已在外部被修改，请选择保留本地、采用外部或另存为。',
  invalid_base_hash: '保存基线缺失或已失效，请刷新后重试。',
  search_index_unavailable: '本地搜索索引暂时不可用，请重试。',
  invalid_search_query: '搜索条件不正确，请重新输入。',
};


export function errorText(error) {
  const raw = error && typeof error === 'object' && 'code' in error ? error.code : error instanceof Error ? error.message : '';
  return errorMessages[raw] || raw || '未知错误，请稍后重试。';
}

export function draftKey(kind, itemId, file = '') {
  return `xhs-draft:${kind}:${itemId}${file ? `:${file}` : ''}`;
}

export const DRAFT_DEBOUNCE_MS = 250;
// 每个草稿 key 最多保留一份最新待写值与一个进行中的网络任务：
// 连续打字时只做防抖合并，避免每次按键都触发一次 HTTP PUT + 服务端 fsync。
const draftPending = new Map();
const draftInFlight = new Map();

function draftQuery(key) {
  const [prefix, kind, itemId, file = ''] = String(key).split(':');
  if (prefix !== 'xhs-draft' || !kind || !itemId) throw new Error('invalid_draft_key');
  const params = new URLSearchParams({ kind, item_id: itemId });
  if (file) params.set('file', file);
  return params;
}

async function requestDraft(key, options = {}) {
  const response = await window.fetch('/api/drafts?' + draftQuery(key).toString(), { cache: 'no-store', ...options });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
  return payload;
}

export async function readDraft(key) {
  // 若本页仍有尚未落盘的最新暂存值，优先直接返回，避免防抖窗口内回读到旧草稿。
  if (draftPending.has(key)) {
    const pendingValue = draftPending.get(key).value;
    return typeof pendingValue === 'string' ? pendingValue : null;
  }
  const inFlight = draftInFlight.get(key);
  if (inFlight) {
    await inFlight.catch(() => {});
    if (draftPending.has(key)) {
      const pendingValue = draftPending.get(key).value;
      return typeof pendingValue === 'string' ? pendingValue : null;
    }
  }
  try {
    const payload = await requestDraft(key);
    return typeof payload.value === 'string' ? payload.value : null;
  } catch (error) {
    console.warn('草稿读取失败', error);
    return null;
  }
}

async function persistDraft(key, value) {
  if (value === null) {
    await requestDraft(key, { method: 'DELETE' });
    return;
  }
  await requestDraft(key, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ value }),
  });
}

function settleWaiters(waiters, error) {
  for (const waiter of waiters) {
    if (error) waiter.reject(error);
    else waiter.resolve();
  }
}

function pumpDraft(key) {
  if (draftInFlight.has(key)) return draftInFlight.get(key);
  const run = (async () => {
    let lastError = null;
    while (draftPending.has(key) && draftPending.get(key).timer === null) {
      const entry = draftPending.get(key);
      draftPending.delete(key);
      try {
        await persistDraft(key, entry.value);
        settleWaiters(entry.waiters, null);
      } catch (error) {
        lastError = error;
        console.warn('草稿保存失败', error);
        settleWaiters(entry.waiters, error);
      }
    }
    if (lastError) throw lastError;
  })();
  draftInFlight.set(key, run);
  run.finally(() => {
    if (draftInFlight.get(key) === run) draftInFlight.delete(key);
    // 若在收尾瞬间又有新的立即可写条目，继续冲刷。
    const next = draftPending.get(key);
    if (next && next.timer === null) {
      pumpDraft(key).catch(() => {});
    }
  }).catch(() => {});
  return run;
}

export function writeDraft(key, value, options = {}) {
  const immediate = value === null || options.immediate === true;
  let entry = draftPending.get(key);
  if (!entry) {
    entry = { value, timer: null, waiters: [] };
    draftPending.set(key, entry);
  } else {
    entry.value = value;
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }
  const waiterPromise = new Promise((resolve, reject) => {
    entry.waiters.push({ resolve, reject });
  });
  // 防止未显式 await 的调用方在网络异常时触发 unhandledrejection。
  waiterPromise.catch(() => {});
  if (immediate) {
    pumpDraft(key).catch(() => {});
  } else {
    entry.timer = setTimeout(() => {
      const current = draftPending.get(key);
      if (current) current.timer = null;
      pumpDraft(key).catch(() => {});
    }, DRAFT_DEBOUNCE_MS);
  }
  return waiterPromise;
}

export async function readDraftRecord(key) {
  const raw = await readDraft(key);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && typeof parsed.content === 'string') {
      return {
        content: parsed.content,
        baseHash: typeof parsed.baseHash === 'string' || parsed.baseHash === null ? parsed.baseHash : null,
        baseContent: typeof parsed.baseContent === 'string' ? parsed.baseContent : '',
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
        legacy: false,
      };
    }
  } catch { /* 旧版裸字符串草稿 */ }
  return { content: raw, baseHash: null, baseContent: '', updatedAt: '', legacy: true };
}

export function writeDraftRecord(key, content, baseHash, baseContent = '') {
  return writeDraft(key, JSON.stringify({ content, baseHash, baseContent, updatedAt: new Date().toISOString() }));
}

export async function flushDrafts() {
  let flushed = 0;
  let failed = 0;
  while (draftPending.size > 0 || draftInFlight.size > 0) {
    const keys = [...draftPending.keys()];
    for (const key of keys) {
      const entry = draftPending.get(key);
      if (entry && entry.timer !== null) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      pumpDraft(key).catch(() => {});
    }
    const tasks = [...draftInFlight.values()];
    if (tasks.length === 0) break;
    const results = await Promise.allSettled(tasks);
    flushed += tasks.length;
    failed += results.filter((result) => result.status === 'rejected').length;
  }
  return { flushed, failed };
}

export function makeButton(label, className, attributes, handler) {
  const button = createEl('button', className, label);
  button.type = 'button';
  Object.entries(attributes || {}).forEach(([key, value]) => { button.dataset[key] = value; });
  if (handler) button.addEventListener('click', handler);
  return button;
}

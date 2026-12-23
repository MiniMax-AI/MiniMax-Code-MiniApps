// 发布前本地质量检查：正文字数、AI 腔与禁用词、图注事实核对、原素材核心章节对账、站外导流风险提示。
// 纯确定性本地规则，不调用外部服务，也不把启发式规则包装成平台审核结论。

export const XHS_BODY_TEXT_LIMIT = 1000;
export const CAPTION_MAX_CHARS = 40;
export const CORE_UNIT_MIN_CHARS = 150;

export const AI_CLICHE_WORDS = [
  '赋能', '抓手', '闭环', '底层逻辑', '势能', '组合拳',
  '干货满满', '史上最全', '震惊', '彻底搞懂', '保姆级',
  '极致', '完美', '革命性', '颠覆',
  '笔者', '小伙伴们',
];

// 反过度敏感原则（参考 xhs-check）：仅在「明确动作 + 站外导流去向」同时出现时提醒；
// 正常讨论 Claude/GPT/DeepSeek/GitHub/localhost 等技术名词不触发。
const OFFPLATFORM_RULES = [
  {
    id: 'wechat_funnel',
    pattern: /(?:加|添加|私信|联系|找我|扫码|搜|关注)[^\n。！？；，]{0,8}(?:微信|vx|v信|加v|微信号|公众号|企微|企业微信)/gi,
    reason: '疑似引导加微信或公众号',
  },
  {
    id: 'group_or_pay_funnel',
    pattern: /(?:扫码|点击链接|去主页|私信)[^\n。！？；，]{0,8}(?:付款|下单|进群|领取|领资料|下载资料|订阅)/gi,
    reason: '疑似引导站外交易或私信领资料',
  },
  {
    id: 'invite_code_push',
    pattern: /(?:赶紧|快去|马上)[^\n。！？；，]{0,8}(?:注册|填邀请码|用我的邀请码)/gi,
    reason: '疑似强引导站外拉新注册',
  },
];

// 按与 client/js/markdown/blocks.js、node/domain/reviews.mjs 一致的方式切块，保留 block-N 编号。
export function splitMarkdownBlocksForCheck(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let current = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    const openMatch = !inFence && line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (openMatch) {
      inFence = true;
      fenceChar = openMatch[1][0];
      fenceLen = openMatch[1].length;
      current.push(line);
      continue;
    }
    if (inFence) {
      current.push(line);
      if (new RegExp('^ {0,3}' + fenceChar + '{' + fenceLen + ',}\\s*$').test(line)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    if (!line.trim()) {
      if (current.length) {
        blocks.push(current.join('\n'));
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length) blocks.push(current.join('\n'));
  return blocks.map((raw, index) => ({
    blockId: 'block-' + index,
    blockIndex: index,
    raw,
    isCode: /^ {0,3}(`{3,}|~{3,})/.test(raw),
  }));
}

function squashText(value) {
  return String(value || '').toLowerCase().replace(/\s+/g, '');
}

// 1. 小红书正文字数检查（单篇正文上限 1000 字）
export function checkBodyLength(body) {
  const text = String(body || '').trim();
  const count = text.length;
  if (!count) {
    return {
      id: 'body_length',
      label: '正文字数',
      status: 'passed',
      detail: '正文尚未填写，字数未超限',
      meta: { count: 0, limit: XHS_BODY_TEXT_LIMIT },
    };
  }
  if (count <= XHS_BODY_TEXT_LIMIT) {
    return {
      id: 'body_length',
      label: '正文字数',
      status: 'passed',
      detail: `当前 ${count} / ${XHS_BODY_TEXT_LIMIT} 字，符合单篇图文正文上限`,
      meta: { count, limit: XHS_BODY_TEXT_LIMIT },
    };
  }
  const over = count - XHS_BODY_TEXT_LIMIT;
  return {
    id: 'body_length',
    label: '正文字数',
    status: 'failed',
    detail: `当前 ${count} 字，超出 1000 字上限 ${over} 字；建议精简正文或用 3:4 图文卡片承载长文`,
    meta: { count, limit: XHS_BODY_TEXT_LIMIT, over },
  };
}

// 2. AI 腔与表达检查（逐块定位，跳过代码块）
export function checkCopyStyle(articleMarkdown, bodyText) {
  const source = String(articleMarkdown || '').trim() ? articleMarkdown : String(bodyText || '');
  const blocks = splitMarkdownBlocksForCheck(source);
  const bannedRe = new RegExp(AI_CLICHE_WORDS.join('|'), 'g');
  const issues = [];

  for (const block of blocks) {
    if (block.isCode) continue;
    // 去掉行内代码与链接地址，避免误伤代码标识符和 URL
    const prose = block.raw
      .replace(/`[^`\n]+`/g, ' ')
      .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1');

    const matches = new Set();
    const reasons = [];

    const bannedHits = [...new Set([...prose.matchAll(bannedRe)].map((m) => m[0]))];
    if (bannedHits.length) {
      bannedHits.forEach((word) => matches.add(word));
      reasons.push(`含 AI 腔/套话词：${bannedHits.join('、')}`);
    }

    if (/——/.test(prose)) {
      matches.add('——');
      reasons.push('含破折号“——”，建议改为逗号或短句');
    }

    const yuMatches = prose.match(/(?<!参)与/g) || [];
    if (yuMatches.length >= 2) {
      matches.add('与');
      reasons.push(`出现 ${yuMatches.length} 处书面“与”，可酌情改为口语“和”`);
    }

    if (reasons.length) {
      issues.push({
        blockId: block.blockId,
        blockIndex: block.blockIndex,
        matches: [...matches],
        reason: reasons.join('；'),
      });
    }
  }

  if (!issues.length) {
    return {
      id: 'copy_style',
      label: 'AI 腔与表达',
      status: 'passed',
      detail: '未检测到常见 AI 套话或破折号滥用',
      issues: [],
    };
  }
  const preview = issues
    .slice(0, 3)
    .map((item) => `第 ${item.blockIndex + 1} 块（${item.matches.join('、')}）`)
    .join('；');
  return {
    id: 'copy_style',
    label: 'AI 腔与表达',
    status: 'failed',
    detail: `发现 ${issues.length} 处疑似 AI 腔：${preview}${issues.length > 3 ? ' 等' : ''}`,
    issues,
  };
}

// 3. 图注事实核对：检查图片 alt 图注是否过长，或出现原素材/正文上下文里没有的英文专名、数字、引号原话
export function checkCaptionFacts(articleMarkdown, sourceTexts = []) {
  const blocks = splitMarkdownBlocksForCheck(articleMarkdown || '');
  const validSources = sourceTexts.filter((text) => typeof text === 'string' && text.trim());
  const issues = [];
  let captionCount = 0;

  // 对比底库：原素材正文 + 除去图片图注本身后的文章正文，保证引用自己正文的术语不会误报
  const nonCaptionArticle = String(articleMarkdown || '').replace(/!\[[^\]]*\]\([^)]+\)/g, ' ');
  const haystack = squashText([nonCaptionArticle, ...validSources].join('\n'));

  for (const block of blocks) {
    if (block.isCode) continue;
    for (const match of block.raw.matchAll(/!\[([^\]\n]*)\]\(([^)\s]+)\)/g)) {
      const caption = String(match[1] || '').trim();
      if (!caption) continue;
      captionCount += 1;
      const problems = [];

      if (caption.replace(/\*/g, '').length > CAPTION_MAX_CHARS) {
        problems.push(`图注 ${caption.length} 字，超过 ${CAPTION_MAX_CHARS} 字上限（疑似编造画面细节）`);
      }

      if (validSources.length > 0) {
        const quoted = [...caption.matchAll(/[「“"'‘『]([^」”"'’』]{2,})[」”"'’』]/g)].map((m) => m[1]);
        const words = (caption.match(/[A-Za-z][\w-]*(?:\.[\w-]+)*/g) || []).filter((w) => w.length >= 3);
        const numbers = caption.match(/\d+(?:\.\d+)?/g) || [];
        const missing = [...new Set([...quoted, ...words, ...numbers])].filter((claim) => !haystack.includes(squashText(claim)));
        if (missing.length) {
          problems.push(`图注中的“${missing.slice(0, 4).join('、')}”在原素材与上下文中未找到依据`);
        }
      }

      if (problems.length) {
        issues.push({
          blockId: block.blockId,
          blockIndex: block.blockIndex,
          caption,
          reason: problems.join('；'),
        });
      }
    }
  }

  if (!captionCount) {
    return {
      id: 'caption_facts',
      label: '图注事实核对',
      status: 'passed',
      detail: '稿件中无带文字图注的图片',
      issues: [],
    };
  }
  if (!issues.length) {
    return {
      id: 'caption_facts',
      label: '图注事实核对',
      status: 'passed',
      detail: `已核对 ${captionCount} 处图片图注，未发现无依据数字或名称`,
      issues: [],
    };
  }
  const preview = issues.slice(0, 2).map((item) => `第 ${item.blockIndex + 1} 块：${item.reason}`).join('；');
  return {
    id: 'caption_facts',
    label: '图注事实核对',
    status: 'failed',
    detail: `${issues.length} 处图注需核对：${preview}`,
    issues,
  };
}

// 原素材章节提取（按 h2 / h3 切分，>= 150 字为核心节）
export function extractSourceUnits(markdown, materialTitle = '') {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const units = [];
  let chapter = '';
  let current = null;
  let inFence = false;

  const open = (title) => {
    current = { title: title.trim(), chars: 0, materialTitle };
    units.push(current);
  };

  for (const line of lines) {
    if (/^ {0,3}(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h2 = line.match(/^ {0,3}##\s+(.+?)\s*#*\s*$/);
    if (h2) {
      chapter = h2[1].trim();
      open(chapter);
      continue;
    }
    const h3 = line.match(/^ {0,3}###\s+(.+?)\s*#*\s*$/);
    if (h3) {
      open(chapter ? `${chapter} / ${h3[1].trim()}` : h3[1].trim());
      continue;
    }
    if (!current) continue;
    const plain = line.replace(/!\[[^\]]*\]\([^)]+\)/g, '').replace(/[#>*`[\]()_-]/g, '').trim();
    current.chars += plain.length;
  }

  return units
    .filter((unit) => unit.title && unit.chars >= CORE_UNIT_MIN_CHARS)
    .map((unit, index) => ({ ...unit, id: 's' + index }));
}

function titleTokens(title) {
  const clean = String(title || '')
    .replace(/^[一二三四五六七八九十\d]+[、.．:：\s]+/, '')
    .replace(/[（()）【】[\]《》「」“”"':：/\\|·\-—]/g, ' ')
    .trim();
  const parts = clean.split(/\s+/).filter((token) => token.length >= 2);
  if (parts.length) return parts;
  return clean.length >= 2 ? [clean] : [];
}

// 4. 原素材核心章节对账（检查关联本地素材中的 >=150 字核心章节是否在稿件中被覆盖）
export function checkSourceCoverage(articleMarkdown, materials = []) {
  const coreUnits = [];
  for (const material of materials) {
    if (!material || typeof material.content !== 'string' || !material.content.trim()) continue;
    const units = extractSourceUnits(material.content, material.title || material.item_id || '');
    for (const unit of units) coreUnits.push(unit);
  }

  if (!coreUnits.length) {
    return {
      id: 'source_coverage',
      label: '原素材章节对账',
      status: 'passed',
      detail: '未关联含长章节的本地素材，无需对账',
      missingUnits: [],
    };
  }

  const normalizedDraft = squashText(articleMarkdown);
  const missingUnits = [];

  for (const unit of coreUnits) {
    const leafTitle = unit.title.includes(' / ') ? unit.title.split(' / ').pop() : unit.title;
    const tokens = titleTokens(leafTitle);
    // 只按完整标题词匹配：中文长标题不再截取公共前缀，避免「核心章节甲」误判为已覆盖「核心章节乙」。
    const covered = tokens.length > 0 && tokens.some((token) => normalizedDraft.includes(squashText(token)));
    if (!covered) missingUnits.push(unit);
  }

  if (!missingUnits.length) {
    return {
      id: 'source_coverage',
      label: '原素材章节对账',
      status: 'passed',
      detail: `关联素材的 ${coreUnits.length} 个核心章节均已覆盖`,
      missingUnits: [],
    };
  }

  const names = missingUnits.slice(0, 3).map((u) => `「${u.title}」`).join('、');
  return {
    id: 'source_coverage',
    label: '原素材章节对账',
    status: 'failed',
    detail: `有 ${missingUnits.length}/${coreUnits.length} 个原素材核心章节未见覆盖：${names}${missingUnits.length > 3 ? ' 等' : ''}`,
    missingUnits: missingUnits.map((u) => ({ id: u.id, title: u.title, chars: u.chars, materialTitle: u.materialTitle })),
  };
}

// 5. 站外导流风险检查（反过度敏感：仅匹配明确动作+站外去向，常规技术名词默认放行）
export function checkOffplatformRisk(title, body, articleMarkdown) {
  const issues = [];
  const titleText = String(title || '');
  for (const rule of OFFPLATFORM_RULES) {
    const hit = titleText.match(rule.pattern);
    if (hit) {
      issues.push({ blockId: 'title', blockIndex: -1, matches: [...new Set(hit)], reason: `标题${rule.reason}` });
    }
  }

  const textToScan = String(articleMarkdown || '').trim() ? articleMarkdown : String(body || '');
  const blocks = splitMarkdownBlocksForCheck(textToScan);
  for (const block of blocks) {
    if (block.isCode) continue;
    const prose = block.raw.replace(/`[^`\n]+`/g, ' ');
    for (const rule of OFFPLATFORM_RULES) {
      const hit = prose.match(rule.pattern);
      if (hit) {
        issues.push({
          blockId: block.blockId,
          blockIndex: block.blockIndex,
          matches: [...new Set(hit)],
          reason: rule.reason,
        });
      }
    }
  }

  if (!issues.length) {
    return {
      id: 'offplatform_risk',
      label: '站外导流风险',
      status: 'passed',
      detail: '未发现明显站外导流话术（本地规则提示，不代表平台审核结论）',
      issues: [],
    };
  }
  const preview = issues
    .slice(0, 2)
    .map((item) => (item.blockIndex >= 0 ? `第 ${item.blockIndex + 1} 块` : '标题') + `（${item.matches[0]}：${item.reason}）`)
    .join('；');
  return {
    id: 'offplatform_risk',
    label: '站外导流风险',
    status: 'failed',
    detail: `发现 ${issues.length} 处高风险导流表达：${preview}`,
    issues,
  };
}

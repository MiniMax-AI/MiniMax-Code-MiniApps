// Deterministic cross-checks over extracted resume / notes text.
// Every finding is evidence-backed and graded on the same four levels used in reports.

export const LEVELS = {
  pass: '通过',
  note: '注意',
  unknown: '无法核对',
  fail: '不通过',
};

const SECTION_RULES = [
  { kind: 'work', patterns: [/工作经历/, /工作经验/, /职业经历/, /任职经历/, /工作履历/, /实习经历/, /实践经历/] },
  { kind: 'education', patterns: [/教育背景/, /教育经历/, /学习经历/, /学历/] },
  { kind: 'project', patterns: [/项目经历/, /项目经验/, /主要项目/, /项目实践/, /项目描述/] },
  { kind: 'certificate', patterns: [/证书/, /资格证书/, /职业资格/, /荣誉/] },
];

const SELF_BUILT = /(自建|自行(编写|开发|维护)?|自主(开发|编写)|自己(编写|开发|写)|自研)/;
const NOT_NEEDED = /(无需|不需要|不需(要)?|无须|平台自带|自带监控|无需自建|不用自建)/;

const TECH_TERMS = [
  'Zabbix', 'Prometheus', 'Grafana', 'ELK', 'Elasticsearch', 'Kubernetes', 'K8s', 'Docker', '容器化',
  'VMware', 'ESXi', 'vSphere', 'KVM', 'OpenStack', '深信服', '超融合', '阿里云专有云', 'Apsara', '信创',
  'Ansible', 'Puppet', 'Jenkins', 'CI/CD', 'Terraform', 'Nginx', 'LVS', 'Keepalived', 'VRRP', 'SNMP',
  'Cacti', 'Shell', 'Python', 'PowerShell', 'MySQL', 'Rsync', 'Linux', 'Windows Server', 'SUSE', 'Redhat',
  '护网', '等保', '堡垒机', '防火墙', 'VPN', 'AD域', 'OA', 'ERP', 'CMDB', '工单', 'SLA', 'MTTR',
  '热迁移', '冷迁移', '容灾', '备份', '巡检', '工单', '灰度', '回滚',
];

const ABSOLUTE_PHRASES = /(确保|全面(监控|覆盖|提升)?|显著(提升|改善)?|极大(提升|改善)?|高度认可|完全(避免|杜绝)|零风险|100%覆盖)/g;

function nowParts() {
  const now = new Date();
  return { y: now.getFullYear(), m: now.getMonth() + 1 };
}

function toMonths(year, month) {
  return year * 12 + (month - 1);
}

function fromMonths(months) {
  return { y: Math.floor(months / 12), m: (months % 12) + 1 };
}

function detectSection(lines) {
  let section = 'other';
  const result = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      result.push({ line, section });
      continue;
    }
    if (trimmed.length <= 12) {
      for (const rule of SECTION_RULES) {
        if (rule.patterns.some((pattern) => pattern.test(trimmed))) {
          section = rule.kind;
          break;
        }
      }
    }
    result.push({ line, section });
  }
  return result;
}

const RANGE_PATTERN =
  /(\d{4})\s*[.\-\/年]\s*(\d{1,2})\s*月?\s*[-–—~～至到]\s*(至今|现在|今|present|now|(\d{4})\s*[.\-\/年]\s*(\d{1,2})\s*月?)/gi;

function extractEntries(text) {
  const lines = text.split(/\r?\n/);
  const tagged = detectSection(lines);
  const entries = [];
  tagged.forEach(({ line, section }, index) => {
    RANGE_PATTERN.lastIndex = 0;
    let match;
    while ((match = RANGE_PATTERN.exec(line)) !== null) {
      const startY = Number(match[1]);
      const startM = Number(match[2]);
      const isPresent = /至今|现在|present|now|今/i.test(match[3]);
      const endY = isPresent ? null : Number(match[4]);
      const endM = isPresent ? null : Number(match[5]);
      const label = line
        .slice(match.index + match[0].length)
        .replace(/^[，,、;；:：\-—–\s|]+/, '')
        .replace(/\s{2,}/g, ' ')
        .trim()
        .slice(0, 60);
      const head = line.slice(0, match.index).replace(/[，,、;；:：\-—–\s|]+$/, '').trim();
      entries.push({
        raw: match[0].trim(),
        head,
        label,
        section,
        line: index + 1,
        start: { y: startY, m: startM },
        end: endY === null ? null : { y: endY, m: endM },
        present: isPresent,
        startMonths: toMonths(startY, startM),
        endMonths: endY === null ? null : toMonths(endY, endM),
      });
    }
  });
  return entries;
}

function overlaps(a, b) {
  const aEnd = a.endMonths ?? toMonths(nowParts().y, nowParts().m);
  const bEnd = b.endMonths ?? toMonths(nowParts().y, nowParts().m);
  return a.startMonths < bEnd && b.startMonths < aEnd;
}

function monthsBetween(a, b) {
  return b - a;
}

function checkTimeline(entries, text) {
  const issues = [];
  const work = entries.filter((entry) => entry.section === 'work' || (entry.section === 'other' && entry.label));
  const education = entries.filter((entry) => entry.section === 'education');
  const projects = entries.filter((entry) => entry.section === 'project');

  for (let i = 0; i < work.length; i += 1) {
    for (let j = i + 1; j < work.length; j += 1) {
      const a = work[i];
      const b = work[j];
      if (overlaps(a, b)) {
        const months = Math.min(
          a.endMonths ?? toMonths(nowParts().y, nowParts().m),
          b.endMonths ?? toMonths(nowParts().y, nowParts().m),
        ) - Math.max(a.startMonths, b.startMonths);
        issues.push({
          category: '时间线',
          level: 'fail',
          title: '两段经历时间重叠',
          detail: `「${a.label || a.head || a.raw}」与「${b.label || b.head || b.raw}」存在约 ${months} 个月的重叠期`,
          evidence: [`${a.raw} ${a.label || a.head}`, `${b.raw} ${b.label || b.head}`],
        });
      }
    }
  }

  for (const edu of education) {
    for (const job of work) {
      if (!overlaps(edu, job)) continue;
      const months = Math.min(
        edu.endMonths ?? toMonths(nowParts().y, nowParts().m),
        job.endMonths ?? toMonths(nowParts().y, nowParts().m),
      ) - Math.max(edu.startMonths, job.startMonths);
      if (months <= 0) continue;
      const near = text.slice(Math.max(0, edu.line * 40 - 400), edu.line * 40 + 400);
      const explained = /(非全日制|网络教育|函授|自考|夜大|在职|兼读|期间取得|全日制在校)/.test(near);
      issues.push({
        category: '时间线',
        level: explained ? 'note' : 'fail',
        title: explained ? '教育与工作时间重叠（材料中已自证）' : '教育与工作时间重叠且无解释',
        detail: explained
          ? `「${edu.label || edu.head}」与「${job.label || job.head}」重叠约 ${months} 个月，材料已标注非全日制/在职取得，面试需能一句话说清`
          : `「${edu.label || edu.head}」与「${job.label || job.head}」重叠约 ${months} 个月，材料中未说明性质`,
        evidence: [`${edu.raw} ${edu.label || edu.head}`, `${job.raw} ${job.label || job.head}`],
      });
    }
  }

  const sorted = [...work].sort((a, b) => b.startMonths - a.startMonths);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i - 1].startMonths < sorted[i].startMonths) {
      issues.push({
        category: '时间线',
        level: 'fail',
        title: '经历顺序与时间倒流',
        detail: `「${sorted[i - 1].label || sorted[i - 1].head}」的起始时间晚于「${sorted[i].label || sorted[i].head}」，按文档顺序读下来时间在倒流`,
        evidence: [`${sorted[i - 1].raw} ${sorted[i - 1].label || sorted[i - 1].head}`, `${sorted[i].raw} ${sorted[i].label || sorted[i].head}`],
      });
      break;
    }
  }

  const chronological = [...work].sort((a, b) => a.startMonths - b.startMonths);
  for (let i = 1; i < chronological.length; i += 1) {
    const prev = chronological[i - 1];
    const current = chronological[i];
    const prevEnd = prev.endMonths ?? toMonths(nowParts().y, nowParts().m);
    const gap = current.startMonths - prevEnd;
    if (gap > 6) {
      issues.push({
        category: '时间线',
        level: 'note',
        title: '存在较长职业空档',
        detail: `「${prev.label || prev.head}」与「${current.label || current.head}」之间约有 ${gap} 个月空档`,
        evidence: [`${prev.raw} ${prev.label || prev.head}`, `${current.raw} ${current.label || current.head}`],
      });
    }
  }

  for (const project of projects) {
    const projectEnd = project.endMonths ?? toMonths(nowParts().y, nowParts().m);
    const inside = work.some((job) => {
      const jobEnd = job.endMonths ?? toMonths(nowParts().y, nowParts().m);
      return project.startMonths >= job.startMonths && projectEnd <= jobEnd;
    });
    if (!inside && work.length) {
      issues.push({
        category: '时间线',
        level: 'note',
        title: '项目时间落在任职区间之外',
        detail: `项目「${project.label || project.head || project.raw}」的时间不在任何一段任职区间内`,
        evidence: [`${project.raw} ${project.label || project.head}`],
      });
    }
  }

  const current = nowParts();
  for (const entry of entries) {
    if (entry.end && (entry.end.y > current.y || (entry.end.y === current.y && entry.end.m > current.m))) {
      issues.push({
        category: '时间线',
        level: 'fail',
        title: '存在未来时间',
        detail: `「${entry.label || entry.head || entry.raw}」的结束时间在当前日期之后`,
        evidence: [entry.raw],
      });
    }
  }

  const declaredYears = [];
  const yearPattern = /(\d+(?:\.\d+)?)\s*年(?:以上)?\s*(?:运维|工作|从业|研发|IT|技术)?\s*(?:经验|经历)/g;
  let yearMatch;
  while ((yearMatch = yearPattern.exec(text)) !== null) {
    declaredYears.push({ value: Number.parseFloat(yearMatch[1]), raw: yearMatch[0].trim() });
  }
  if (declaredYears.length && work.length) {
    const earliest = Math.min(...work.map((entry) => entry.startMonths));
    const actual = (toMonths(current.y, current.m) - earliest) / 12;
    for (const declared of declaredYears) {
      if (Math.abs(declared.value - actual) >= 1) {
        issues.push({
          category: '时间线',
          level: declared.value > actual ? 'fail' : 'note',
          title: '声明年限与时间线对不上',
          detail: `简历写「${declared.raw}」，按最早一段经历起算实际约 ${actual.toFixed(1)} 年`,
          evidence: [declared.raw, `最早经历起始：${fromMonths(earliest).y}.${fromMonths(earliest).m}`],
        });
      }
    }
  }

  const presentJobs = work.filter((entry) => entry.present);
  const currentJob = presentJobs[0];
  if (currentJob && projects.length) {
    const latestProject = Math.max(...projects.map((project) => project.endMonths ?? toMonths(current.y, current.m)));
    const stale = monthsBetween(latestProject, toMonths(current.y, current.m));
    if (latestProject < currentJob.startMonths) {
      issues.push({
        category: '时间线',
        level: 'unknown',
        title: '当前任职期间没有项目记录',
        detail: `最近一条项目记录停在 ${fromMonths(latestProject).y}.${fromMonths(latestProject).m}，早于当前任职起点，简历未说明当前岗位在做什么项目`,
        evidence: [`当前任职起始：${fromMonths(currentJob.startMonths).y}.${fromMonths(currentJob.startMonths).m}`],
      });
    } else if (stale > 12) {
      issues.push({
        category: '时间线',
        level: 'note',
        title: '在职期间项目长期停更',
        detail: `当前仍在职，但最近一条项目记录停在 ${fromMonths(latestProject).y}.${fromMonths(latestProject).m}，距今约 ${Math.round(stale / 12)} 年`,
        evidence: [`项目最新时间：${fromMonths(latestProject).y}.${fromMonths(latestProject).m}`],
      });
    }
  }

  return { work, education, projects, issues };
}

const METRIC_PATTERNS = [
  { type: 'percent', unit: '%', pattern: /(\d+(?:\.\d+)?)\s*%/g },
  { type: 'duration', unit: '时间', pattern: /(\d+(?:\.\d+)?)\s*(分钟|小时|秒|天|个工作日)(?!钟内)/g },
  { type: 'count', unit: '计数', pattern: /(\d+(?:\.\d+)?)\s*(台|个|起|次|项|人|套|块|份|条|家|年)/g },
];

function metricLabel(line, index) {
  const before = line.slice(Math.max(0, index - 16), index);
  return before
    .replace(/[，,。.、;；:：()（）\[\]【】]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .pop() ?? '';
}

function normalizeLabel(label) {
  return label
    .replace(/[的了共约平均中位数最慢最快峰值次余多至少近超过达到保持维持]/g, '')
    .replace(/[（(].*?[)）]/g, '')
    .trim();
}

function checkMetrics(text) {
  const issues = [];
  const items = [];
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    for (const spec of METRIC_PATTERNS) {
      spec.pattern.lastIndex = 0;
      let match;
      while ((match = spec.pattern.exec(line)) !== null) {
        const value = Number.parseFloat(match[1]);
        const unit = match[2] ?? spec.unit;
        if (unit === '年' && value >= 1900 && value <= 2100) continue;
        const label = metricLabel(line, match.index);
        items.push({ type: spec.type, value, unit, label, raw: match[0].trim(), line: line.trim().slice(0, 120) });
      }
    }
  }

  const groups = new Map();
  for (const item of items) {
    const key = `${item.type}:${normalizeLabel(item.label)}:${item.unit}`;
    if (!item.label) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const [key, group] of groups) {
    const values = [...new Set(group.map((item) => item.value))];
    if (values.length > 1) {
      issues.push({
        category: '指标口径',
        level: 'fail',
        title: '同一指标出现不同数值',
        detail: `「${group[0].label}」在材料中出现了 ${values.join(' / ')} ${group[0].unit} 三个不同数值`,
        evidence: group.map((item) => item.line).slice(0, 4),
      });
    }
  }

  const meanMatch = /平均\s*(\d+(?:\.\d+)?)\s*(分钟|小时)/.exec(text);
  const medianMatch = /中位数\s*(\d+(?:\.\d+)?)\s*(分钟|小时)/.exec(text);
  if (meanMatch && medianMatch && meanMatch[2] === medianMatch[2]) {
    const mean = Number.parseFloat(meanMatch[1]);
    const median = Number.parseFloat(medianMatch[1]);
    if (median > mean) {
      issues.push({
        category: '指标口径',
        level: 'fail',
        title: '中位数大于平均值',
        detail: `平均 ${mean} ${meanMatch[2]}、中位数 ${median} ${medianMatch[2]}；响应时长这类右偏数据中位数通常不会高于平均值`,
        evidence: [meanMatch[0], medianMatch[0]],
      });
    }
  }

  for (const item of items) {
    if (item.type === 'percent' && item.value > 100) {
      issues.push({
        category: '指标口径',
        level: 'fail',
        title: '百分比超出取值范围',
        detail: `「${item.raw}」大于 100%`,
        evidence: [item.line],
      });
    }
  }

  const responseLine = lines.find((line) => /响应|恢复时间|到场/.test(line) && /\d+\s*(分钟|小时|秒|天)/.test(line));
  if (responseLine) {
    const hasStatistic = /(平均|中位数|P95|P50|最快|最慢|峰值|标准差)/.test(responseLine);
    if (!hasStatistic) {
      issues.push({
        category: '指标口径',
        level: 'note',
        title: '时效类指标未说明统计口径',
        detail: '响应/恢复类时长没有写明是平均值、中位数还是峰值口径，面试追问时容易被质疑',
        evidence: [responseLine.trim().slice(0, 120)],
      });
    }
  }

  const availabilityValues = new Set();
  const availabilityPattern = /(可用性|可用度|availability)[^0-9%]{0,6}(\d+(?:\.\d+)?)\s*%/gi;
  let availabilityMatch;
  while ((availabilityMatch = availabilityPattern.exec(text)) !== null) {
    availabilityValues.add(Number.parseFloat(availabilityMatch[2]));
  }
  if (availabilityValues.size > 1) {
    issues.push({
      category: '指标口径',
      level: 'fail',
      title: '可用性指标出现多个版本',
      detail: `材料中出现了 ${[...availabilityValues].join(' / ')}% 多个可用性数值`,
      evidence: [...text.matchAll(/(可用性|可用度)[^0-9%]{0,6}\d+(?:\.\d+)?\s*%/g)].map((m) => m[0]),
    });
  }

  return { items, issues };
}

function splitSentences(text) {
  return text
    .split(/[\n。；;!！?？]/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 1);
}

function checkConsistency(resumeText, notesText) {
  const issues = [];
  const termMatrix = [];
  const resumeSentences = splitSentences(resumeText);
  const notesSentences = splitSentences(notesText);

  if (!notesText.trim()) {
    issues.push({
      category: '前后表述',
      level: 'unknown',
      title: '未提供面试备忘，前后表述无法交叉核对',
      detail: '只上传了简历时，无法验证简历中的技术做法在面试口径里是否自洽',
      evidence: [],
    });
  }

  const onlyResume = [];
  const onlyNotes = [];
  for (const term of TECH_TERMS) {
    const inResume = resumeText.includes(term);
    const inNotes = notesText.includes(term);
    if (!inResume && !inNotes) continue;
    termMatrix.push({ term, inResume, inNotes });
    if (!notesText.trim()) continue;
    if (inResume && !inNotes) onlyResume.push(term);
    if (inNotes && !inResume) onlyNotes.push(term);
  }

  if (onlyResume.length) {
    issues.push({
      category: '前后表述',
      level: 'note',
      title: '简历中的技术表述未在面试备忘里得到印证',
      detail: `以下 ${onlyResume.length} 项只出现在简历中：${onlyResume.join('、')}。可能是备忘没有覆盖，也可能口径不一致，建议逐项确认`,
      evidence: resumeSentences.filter((sentence) => onlyResume.some((term) => sentence.includes(term))).slice(0, 3).map((s) => s.slice(0, 120)),
    });
  }
  if (onlyNotes.length) {
    issues.push({
      category: '前后表述',
      level: 'note',
      title: '面试备忘中的技术表述未在简历正文体现',
      detail: `以下 ${onlyNotes.length} 项只出现在面试备忘中：${onlyNotes.join('、')}`,
      evidence: notesSentences.filter((sentence) => onlyNotes.some((term) => sentence.includes(term))).slice(0, 3).map((s) => s.slice(0, 120)),
    });
  }

  for (const { term, inResume, inNotes } of termMatrix) {
    if (!inResume || !inNotes) continue;
    const resumeHits = resumeSentences.filter((sentence) => sentence.includes(term));
    const notesHits = notesSentences.filter((sentence) => sentence.includes(term));
    const resumeSelf = resumeHits.find((sentence) => SELF_BUILT.test(sentence));
    const notesNot = notesHits.find((sentence) => NOT_NEEDED.test(sentence));
    const notesSelf = notesHits.find((sentence) => SELF_BUILT.test(sentence));
    const resumeNot = resumeHits.find((sentence) => NOT_NEEDED.test(sentence));
    if (resumeSelf && notesNot) {
      issues.push({
        category: '前后表述',
        level: 'unknown',
        title: '两份材料对同一做法表述相反',
        detail: `「${term}」在简历中写的是自行实现，在面试备忘中写的是平台自带，需要确认到底哪一条是真实口径`,
        evidence: [resumeSelf.slice(0, 140), notesNot.slice(0, 140)],
      });
    } else if (notesSelf && resumeNot) {
      issues.push({
        category: '前后表述',
        level: 'unknown',
        title: '两份材料对同一做法表述相反',
        detail: `「${term}」在面试备忘中写的是自行实现，在简历中写的是无需自建，需要确认到底哪一条是真实口径`,
        evidence: [notesSelf.slice(0, 140), resumeNot.slice(0, 140)],
      });
    }
  }

  const absolutes = [...resumeText.matchAll(ABSOLUTE_PHRASES)];
  if (absolutes.length >= 3) {
    issues.push({
      category: '前后表述',
      level: 'note',
      title: '存在较多不可证伪的绝对化表述',
      detail: `简历中出现 ${absolutes.length} 处「确保/全面/显著/高度认可」类表述，技术面会被判定为套话`,
      evidence: [...new Set(absolutes.map((match) => match[0]))].slice(0, 6),
    });
  }

  return { termMatrix, issues };
}

function checkFiles(documents) {
  const issues = [];
  for (const document of documents) {
    if (document.role === 'style') continue;
    if (document.status === 'parsed') continue;
    if (document.status === 'no_text_layer') {
      issues.push({
        category: '文件',
        level: 'unknown',
        title: '文件无法读取正文',
        detail: `「${document.name}」没有文本层（可能是扫描件或加密 PDF），其中的时间线与指标无法核对`,
        evidence: document.warnings ?? [],
      });
    } else if (document.status === 'failed' || document.status === 'unsupported') {
      issues.push({
        category: '文件',
        level: 'fail',
        title: '文件不可访问',
        detail: `「${document.name}」无法读取（${document.status === 'unsupported' ? '格式不支持' : '解析失败'}），请改用 PDF / DOCX / TXT`,
        evidence: document.warnings ?? [],
      });
    }
  }
  return issues;
}

/**
 * @param {{documents: Array, resumeText: string, notesText: string}} input
 */
export function runChecks({ documents = [], resumeText = '', notesText = '' }) {
  const entries = extractEntries(resumeText);
  const timeline = checkTimeline(entries, resumeText);
  const metrics = checkMetrics(resumeText);
  const consistency = checkConsistency(resumeText, notesText);
  const fileIssues = checkFiles(documents);

  const issues = [...fileIssues, ...timeline.issues, ...metrics.issues, ...consistency.issues];
  const summary = { pass: 0, note: 0, unknown: 0, fail: 0 };
  for (const issue of issues) summary[issue.level] += 1;

  return {
    summary,
    issues,
    timeline: {
      entries: entries.map((entry) => ({
        raw: entry.raw,
        label: entry.label || entry.head,
        section: entry.section,
        line: entry.line,
        start: entry.start,
        end: entry.end,
        present: entry.present,
      })),
    },
    metrics: { items: metrics.items.slice(0, 120) },
    consistency: { termMatrix: consistency.termMatrix },
  };
}

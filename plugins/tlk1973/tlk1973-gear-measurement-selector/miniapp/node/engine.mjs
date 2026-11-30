'use strict';

import { DEVICES, REFRESH_SOURCES } from './devices.mjs';

/**
 * Selection engine.
 *
 * Design rules (first principles, stated so the reasoning is auditable):
 *  - Hard constraints (coverage / space / environment / budget / measurement-principle
 *    compatibility) are gates, not weights. A device failing a gate is not "less good",
 *    it is unfit for that requirement.
 *  - Two decision modes weight the soft criteria differently:
 *      accuracy-first  -> accuracy 0.50, stability 0.25, fit 0.15, cost 0.10
 *      stability-first -> accuracy 0.30, stability 0.40, fit 0.20, cost 0.10
 *  - Every score carries its own evidence grade and a "待核实" flag when the source
 *    value is not first-party verified.
 *  - A device whose metrology class cannot legally satisfy the required judgement
 *    (ISO 1328-1 final acceptance vs process screening) is flagged as a principle
 *    mismatch rather than silently down-ranked.
 */

export const MODES = {
  accuracy: { key: 'accuracy', label: '精度优先', weights: { accuracy: 0.50, stability: 0.25, fit: 0.15, cost: 0.10 } },
  stability: { key: 'stability', label: '综合稳定性优先', weights: { accuracy: 0.30, stability: 0.40, fit: 0.20, cost: 0.10 } },
};

export const JUDGEMENT_TYPES = {
  'iso1328-final': {
    key: 'iso1328-final',
    label: 'ISO 1328-1 / AGMA 最终合格判定',
    requiresMetrology: true,
    note: '航空件按 ISO 1328-1 / AGMA 2001 验收；按 ISO 14253-1 需不确定度 ≤ 允差的 10%。',
  },
  'process-screening': {
    key: 'process-screening',
    label: '产线过程筛查 / 100% 全检',
    requiresMetrology: false,
    note: '面向节拍与覆盖率，用于过程反馈与工艺闭环，不承担最终放行。',
  },
  'waviness-nvh': {
    key: 'waviness-nvh',
    label: '全齿面波纹度 / NVH 关联分析',
    requiresMetrology: false,
    note: '光学全场方案的主战场；接触式无法替代。',
  },
  'internal-structure': {
    key: 'internal-structure',
    label: '内齿 / 花键 / 内部缺陷',
    requiresMetrology: false,
    note: '需 X-ray CT 等绝对尺度非接触手段。',
  },
  'tool-metrology': {
    key: 'tool-metrology',
    label: '齿轮刀具刃口与齿面微观形貌',
    requiresMetrology: false,
    note: '需激光共聚焦或显微级手段。',
  },
};

/** Default requirement derived from ISO 1328-1 / 14253-1 reasoning; every field is overridable. */
export function defaultRequirement() {
  return {
    projectName: '航空齿轮测量方案选型',
    judgementType: 'iso1328-final',
    gearClass: '航空级渐开线圆柱齿轮',
    moduleMm: 3,
    diameterMm: 200,
    faceWidthMm: 40,
    toleranceUm: 8,
    annualVolume: 2000,
    methods: ['contact', 'non-contact', 'hybrid'],
    needsFinalAcceptance: true,
    space: { lengthM: 6, widthM: 4, heightM: 2.8, loadKg: 800, powerKw: 8, doorWidthMm: 900 },
    environment: { tempC: 20, tempStabilityK: 1, humidityPct: 50, vibration: '低', cleanliness: '计量间' },
    budget: { amount: 3000000, currency: 'CNY', includesInstallation: true },
    acceptance: {
      mpeRequired: true,
      uncertaintyRatio: 0.10,
      requireTraceability: true,
      requireGrR: true,
      requireThirdPartyCalibration: true,
      notes: '按 ISO 14253-1，判定不确定度 ≤ 允差的 10%；需索取该配置 MPE 报告与 VDI/VDE 2612 等级证明。',
    },
  };
}

function num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

/** Effective measurement uncertainty of a device at a given characteristic length (mm). */
export function effectiveMpe(device, lengthMm) {
  const a = device.accuracy;
  if (a.mpeBase === null || a.mpeBase === undefined) return null;
  const base = a.mpeBase;
  if (!a.mpeLenCoef) return base;
  const L = num(lengthMm);
  if (L === null) return base;
  return base + a.mpeLenCoef * L;
}

/** Coverage gate: can the device physically hold and resolve the workpiece? */
function checkCoverage(device, req) {
  const failures = [];
  const notes = [];
  const c = device.coverage;
  const mod = num(req.moduleMm);
  const dia = num(req.diameterMm);
  const face = num(req.faceWidthMm);

  if (mod !== null && c.moduleMin !== null && mod < c.moduleMin) {
    failures.push('模数 ' + mod + ' mm 低于下限 ' + c.moduleMin + ' mm');
  }
  if (mod !== null && c.moduleMax !== null && mod > c.moduleMax) {
    failures.push('模数 ' + mod + ' mm 超出上限 ' + c.moduleMax + ' mm');
  }
  if (dia !== null && c.maxDiaMm !== null && dia > c.maxDiaMm) {
    failures.push('外径 ' + dia + ' mm 超出最大 ' + c.maxDiaMm + ' mm');
  }
  if (face !== null && c.maxHeightMm !== null && face > c.maxHeightMm) {
    failures.push('齿宽 ' + face + ' mm 超出最大工件高度 ' + c.maxHeightMm + ' mm');
  }
  if (c.moduleMin === null || c.moduleMax === null) notes.push('模数范围待核实');
  if (c.maxDiaMm === null) notes.push('最大外径待核实');
  if (c.maxHeightMm === null) notes.push('最大工件高度待核实');
  return { pass: failures.length === 0, failures, notes };
}

/** Space gate: does the machine and its required footprint fit the lab? */
function checkSpace(device, req) {
  const failures = [];
  const notes = [];
  const s = device.space;
  const roomL = (num(req.space.lengthM) || 0) * 1000;
  const roomW = (num(req.space.widthM) || 0) * 1000;
  const roomH = (num(req.space.heightM) || 0) * 1000;

  if (s.lengthMm === null || s.widthMm === null) {
    notes.push('设备外形尺寸待核实，无法核算占地');
  } else {
    const margin = 800; // operator aisle on the long sides
    const needL = s.lengthMm + margin;
    const needW = s.widthMm + margin;
    if (needL > roomL || needW > roomW) {
      failures.push('含操作通道占地约 ' + Math.round(needL / 100) / 10 + ' × ' + Math.round(needW / 100) / 10
        + ' m，超出可用 ' + req.space.lengthM + ' × ' + req.space.widthM + ' m');
    }
  }
  if (s.heightMm === null) {
    notes.push('设备高度待核实');
  } else if (roomH > 0 && s.heightMm > roomH) {
    failures.push('设备高度 ' + s.heightMm + ' mm 超出层高 ' + Math.round(roomH) + ' mm');
  }
  if (s.weightKg === null) {
    notes.push('设备重量待核实，无法核算地坪承重');
  } else if (s.weightKg > (num(req.space.loadKg) || 0)) {
    failures.push('设备重量 ' + s.weightKg + ' kg 超出地坪承重 ' + req.space.loadKg + ' kg');
  }
  if (s.powerKw === null) {
    notes.push('设备功率待核实');
  } else if (s.powerKw > (num(req.space.powerKw) || 0)) {
    failures.push('设备功率 ' + s.powerKw + ' kW 超出供电 ' + req.space.powerKw + ' kW');
  }
  return { pass: failures.length === 0, failures, notes };
}

/** Environment gate: temperature band, vibration and cleanliness compatibility. */
function checkEnvironment(device, req) {
  const failures = [];
  const notes = [];
  const e = device.env;
  const t = num(req.environment.tempC);
  const tMin = num(e.tempMinC);
  const tMax = num(e.tempMaxC);

  if (t !== null && tMin !== null && tMax !== null) {
    if (t < tMin || t > tMax) {
      failures.push('工作温度 ' + t + ' °C 超出标定区间 ' + tMin + '–' + tMax + ' °C');
    }
  } else {
    notes.push('标定温度区间待核实');
  }
  if (req.environment.vibration === '高') {
    failures.push('现场振动为高等级，光学/激光方案需独立隔振基础');
  }
  if (req.environment.cleanliness === '洁净车间') {
    notes.push('现场为洁净车间，需确认设备排气与气源兼容性');
  }
  if (e.vibrationLimitMms !== null) {
    notes.push('允许振动速度上限 ' + e.vibrationLimitMms + ' mm/s（峰-峰）');
  } else {
    notes.push('振动允差待核实');
  }
  return { pass: failures.length === 0, failures, notes };
}

/** Measurement-principle compatibility: can this device legally make the required judgement? */
function checkPrinciple(device, req) {
  const jt = JUDGEMENT_TYPES[req.judgementType];
  const notes = [];
  const caps = device.capabilities || [];
  let status = 'ok';
  let role = 'primary';

  if (jt && !caps.includes(jt.key)) {
    // Cannot serve the requested judgement type at all -> route as a complementary device
    // when it clearly serves another task, otherwise exclude.
    const other = caps.filter((c) => c !== jt.key);
    if (other.length) {
      status = 'complementary';
      role = 'complementary';
      notes.push('不承担本任务的主判定角色，可作为配套：'
        + other.map((c) => (JUDGEMENT_TYPES[c] ? JUDGEMENT_TYPES[c].label : c)).join('、'));
    } else {
      status = 'mismatch';
      notes.push('测量原理不匹配：无法承担本任务要求的判定类型');
    }
  } else if (jt && jt.requiresMetrology && req.needsFinalAcceptance) {
    if (device.accuracy.metrology === 'process') {
      status = 'mismatch';
      notes.push('该设备公开指标不构成计量级判定源，不能出具最终合格判定结论');
    } else if (device.accuracy.metrology === 'metrology') {
      if (device.accuracy.mpeBase === null) {
        status = 'unverified';
        notes.push('计量级定位，但未公布 MPE_E0，判定能力待厂商报告证实');
      } else {
        notes.push('具备计量级公开 MPE，可支撑最终判定（仍须按实际配置索取报告）');
      }
    }
  } else {
    if (device.accuracy.metrology === 'metrology') {
      notes.push('该设备精度超出本任务所需，可降本使用');
    }
  }
  return { status, role, notes };
}

/** Accuracy score 0..100 against the required tolerance and judgement type. */
function scoreAccuracy(device, req) {
  const tol = num(req.toleranceUm);
  const metrology = device.accuracy.metrology;
  const notes = [];

  if (metrology === 'metrology') {
    const mpe = effectiveMpe(device, req.diameterMm);
    if (mpe === null) {
      return { score: 45, confidence: 'low', mpe: null, notes: ['未公布 MPE_E0，精度按保守中位估计，待核实'], verified: false };
    }
    if (tol === null) {
      return { score: 70, confidence: 'medium', mpe, notes: ['未填目标允差，无法核算精度余量'], verified: true };
    }
    const ratio = mpe / tol;
    let score;
    if (ratio <= 0.10) score = 100;
    else if (ratio <= 0.20) score = 90;
    else if (ratio <= 0.35) score = 75;
    else if (ratio <= 0.50) score = 60;
    else if (ratio <= 0.80) score = 40;
    else score = 20;
    notes.push('MPE_E0 约 ' + (Math.round(mpe * 100) / 100) + ' µm，为目标允差 ' + tol + ' µm 的 '
      + Math.round(ratio * 100) + '%');
    if (ratio > 0.10) {
      notes.push('MPE/允差 高于 10%，不满足 ISO 14253-1 的判定不确定度前提，需降允差要求或改用更高精度方案');
    }
    const evidence = device.evidence.find((e) => e.grade === 'A') || device.evidence[0];
    return { score, confidence: evidence && evidence.grade === 'A' ? 'high' : 'medium', mpe, notes, verified: !!(evidence && (evidence.grade === 'A' || evidence.grade === 'B')) };
  }

  // process-grade optical devices
  const band = device.accuracy.measurableToleranceUm;
  if (band) {
    const [lo, hi] = band;
    let score = 55;
    if (tol !== null) {
      if (tol >= lo && tol <= hi) score = 60;
      else if (tol > hi) score = 70;
      else score = 35;
    }
    notes.push('公开可测公差带 ' + lo + '–' + hi + ' µm（厂商口径，非 MPE）');
    notes.push('ISO 齿轮检测标准尚未定义光学方法，判定权须由企业规范或客户认可取得');
    return { score, confidence: 'medium', mpe: null, notes, verified: false };
  }
  return { score: 30, confidence: 'low', mpe: null, notes: ['缺少可核对的精度指标，待核实'], verified: false };
}

/** Stability score 0..100 from temperature behaviour, base type and thermal gradient. */
function scoreStability(device, req) {
  const s = device.stability;
  const notes = [];
  let score = 40;
  if (s.tempCompensated) { score += 20; notes.push('具备温度补偿'); }
  if (s.base === '气浮') { score += 15; notes.push('气浮基身，热稳定性较好'); }
  else if (s.base === '花岗岩') { score += 12; }
  else if (s.base === '待核实') { score -= 5; notes.push('基身形式待核实'); }
  if (s.tempRangeC && s.tempRangeC[1] - s.tempRangeC[0] >= 15) { score += 12; notes.push('标定温区宽（' + s.tempRangeC[0] + '–' + s.tempRangeC[1] + ' °C）'); }
  else if (s.tempRangeC) { score += 5; }
  else { score -= 5; notes.push('标定温区待核实'); }
  if (s.tempGradient) { score += 8; notes.push(s.tempGradient); }
  const wantStability = (num(req.environment.tempStabilityK) || 1) <= 0.5;
  if (wantStability && !s.tempCompensated) { score -= 10; notes.push('现场温度稳定度要求高，该设备未声明温度补偿'); }
  return { score: clamp(score, 0, 100), confidence: s.tempCompensated ? 'medium' : 'low', notes };
}

/** Fit score 0..100 from task coverage, throughput and required capability match. */
function scoreFit(device, req) {
  const notes = [];
  let score = 50;
  const cov = checkCoverage(device, req);
  if (cov.pass && !cov.notes.length) { score += 25; notes.push('覆盖范围完整匹配'); }
  else if (cov.pass) { score += 12; notes.push('覆盖范围匹配，部分参数待核实'); }
  else { score -= 25; }
  const jt = JUDGEMENT_TYPES[req.judgementType];
  const scen = (device.scenarios || []).join(' ');
  if (jt && scen.includes(jt.label.slice(0, 4))) { score += 15; notes.push('适用场景直接匹配'); }
  if (device.accuracy.metrology === 'metrology' && jt && !jt.requiresMetrology) { score += 10; notes.push('精度余量充足，可承担更高要求任务'); }
  if (jt && jt.key === 'waviness-nvh' && device.method === 'non-contact') { score += 15; notes.push('非接触全场方案适合波纹度/NVH'); }
  if (jt && jt.key === 'internal-structure' && /CT|射线/i.test(device.name + ' ' + (device.features || []).join(' '))) { score += 15; }
  if (jt && jt.key === 'tool-metrology' && /共聚焦|HYBRID/i.test(device.name + ' ' + (device.features || []).join(' '))) { score += 15; }
  const vol = num(req.annualVolume);
  if (vol !== null && device.cycleTime && /秒/.test(device.cycleTime)) {
    const secs = parseFloat(device.cycleTime.replace(/[^0-9.]/g, ''));
    const perDay = Math.floor((8 * 3600) / secs);
    if (vol / 365 <= perDay) { score += 10; notes.push('节拍约 ' + device.cycleTime + '，日产能满足年量 ' + vol + ' 件'); }
    else { score -= 15; notes.push('节拍 ' + device.cycleTime + ' 难以覆盖年产 ' + vol + ' 件'); }
  }
  return { score: clamp(score, 0, 100), confidence: 'medium', notes };
}

/** Cost score 0..100. Price is 待核实 for every device, so this is a documented gap, not a fake number. */
function scoreCost(device, req) {
  const notes = [];
  const budget = num(req.budget.amount);
  if (device.price.value === null || device.price.value === undefined) {
    notes.push('报价待核实（厂商询价制，无公开报价源）');
    const tier = device.budgetTierHint || null;
    if (tier) notes.push('量级参考：' + tier);
    return { score: 50, confidence: 'low', notes };
  }
  if (budget === null) return { score: 50, confidence: 'low', notes: ['未设置预算上限'] };
  const ratio = device.price.value / budget;
  const score = ratio <= 0.6 ? 100 : ratio <= 0.85 ? 85 : ratio <= 1.0 ? 70 : ratio <= 1.3 ? 45 : 20;
  notes.push('报价 ' + device.price.value + ' ' + device.price.currency + '，占预算 ' + Math.round(ratio * 100) + '%');
  return { score, confidence: 'medium', notes };
}

/** Evaluate one device against one requirement set. */
export function evaluateDevice(device, req) {
  const coverage = checkCoverage(device, req);
  const space = checkSpace(device, req);
  const environment = checkEnvironment(device, req);
  const principle = checkPrinciple(device, req);
  const accuracy = scoreAccuracy(device, req);
  const stability = scoreStability(device, req);
  const fit = scoreFit(device, req);
  const cost = scoreCost(device, req);

  const hardFailures = [];
  if (!coverage.pass) hardFailures.push(...coverage.failures);
  if (!space.pass) hardFailures.push(...space.failures);
  if (!environment.pass) hardFailures.push(...environment.failures);
  if (principle.status === 'mismatch') hardFailures.push('测量原理不匹配：无法承担本任务要求的判定类型');
  if (principle.status === 'complementary' && !coverage.pass) {
    // still record coverage problems, it affects the complementary role too
  }

  return {
    id: device.id,
    brand: device.brand,
    model: device.model,
    name: device.name,
    method: device.method,
    methodLabel: device.methodLabel,
    role: device.role,
    metrology: device.accuracy.metrology,
    standard: device.accuracy.standard,
    uncertaintyNote: device.accuracy.uncertaintyNote,
    cycleTime: device.cycleTime,
    price: device.price,
    features: device.features,
    scenarios: device.scenarios,
    limits: device.limits,
    evidence: device.evidence,
    coverage,
    space,
    environment,
    principle,
    scores: { accuracy, stability, fit, cost },
    hardFailures,
    routeRole: principle.role,
    eligible: hardFailures.length === 0 && principle.role !== 'complementary',
    complementary: principle.role === 'complementary',
    verifiedFlag: device.evidence.some((e) => e.grade === 'A' || e.grade === 'B'),
    pendingVerification: device.evidence.filter((e) => e.grade === 'C' || e.grade === 'D').length,
  };
}

/** Composite ranking for a decision mode. Ineligible devices are ranked separately. */
export function rankDevices(evaluations, modeKey) {
  const mode = MODES[modeKey] || MODES.accuracy;
  const w = mode.weights;
  const scored = evaluations.map((e) => {
    const total = e.scores.accuracy.score * w.accuracy
      + e.scores.stability.score * w.stability
      + e.scores.fit.score * w.fit
      + e.scores.cost.score * w.cost;
    return { ...e, composite: Math.round(total * 10) / 10, mode: mode.key, modeLabel: mode.label };
  });
  scored.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    return b.composite - a.composite;
  });
  return scored;
}

/** Build the primary + auxiliary configuration list for the recommended device. */
export function buildConfiguration(device, req, evaluations) {
  const byId = new Map(evaluations.map((e) => [e.id, e]));
  const primary = device;

  const site = [];
  const envItems = [];
  const aux = [];

  const s = primary.space;
  const floorNeed = s.lengthMm && s.widthMm
    ? Math.round((s.lengthMm * s.widthMm) / 1e6 * 10) / 10
    : null;
  site.push({
    item: '计量室面积与布局',
    spec: s.lengthMm && s.widthMm
      ? '设备占地约 ' + (Math.round(s.lengthMm / 100) / 10) + ' × ' + (Math.round(s.widthMm / 100) / 10) + ' m（约 ' + floorNeed + ' m²），'
        + '含操作与维修通道建议按 0.8 m 侧向裕量预留'
      : '设备外形尺寸待核实，需向厂商索取三维包络与检修空间',
    required: true,
    basis: '设备手册尺寸（待核实）',
  });
  site.push({
    item: '层高与吊装',
    spec: s.heightMm
      ? '设备高度 ' + s.heightMm + ' mm，需 ' + req.space.heightM + ' m 层高并预留吊装通道；门洞净宽 ≥ ' + req.space.doorWidthMm + ' mm'
      : '设备高度与吊装需求待核实；门洞净宽按 ' + req.space.doorWidthMm + ' mm 预留',
    required: true,
    basis: '搬运与安装可行性',
  });
  site.push({
    item: '地坪承重与隔振基础',
    spec: '地坪承载 ≥ ' + req.space.loadKg + ' kg；' + (primary.stability.base === '气浮'
      ? '气浮基身仍需独立平整基础，建议按设备自重 2 倍设计承重'
      : '建议配置独立隔振基础与减振垫，隔离邻近车床与冲床振动'),
    required: true,
    basis: '振动与承重约束',
  });
  site.push({
    item: '供电与气源',
    spec: '专线供电 ≥ ' + req.space.powerKw + ' kW，含独立回路与浪涌保护；'
      + (primary.method === 'non-contact' ? '蓝光/激光方案需注意环境光干扰与光学窗口清洁' : '触测方案需确认气浮气源压力等级与露点'),
    required: true,
    basis: '安装条件',
  });

  const tMin = primary.env.tempMinC;
  const tMax = primary.env.tempMaxC;
  envItems.push({
    item: '温度控制',
    spec: tMin !== null && tMax !== null
      ? '标定区间 ' + tMin + '–' + tMax + ' °C；目标 ' + req.environment.tempC + ' °C，'
        + (req.environment.tempC < tMin || req.environment.tempC > tMax
          ? '当前设定超出标定区间，需恒温舱补偿或重新标定'
          : '落在标定区间内，建议加装独立恒温柜控制波动 ≤ ' + req.environment.tempStabilityK + ' K')
      : '标定温度区间待核实；建议按 20 ± ' + req.environment.tempStabilityK + ' K 配置恒温环境',
    required: true,
    basis: 'MPE 温度条件',
  });
  envItems.push({
    item: '湿度与露点',
    spec: '相对湿度 ' + req.environment.humidityPct + '% ± 5%，气浮与气动系统需控制露点露化',
    required: true,
    basis: '气浮系统稳定性',
  });
  envItems.push({
    item: '振动隔离',
    spec: primary.env.vibrationLimitMms !== null
      ? '设备允许振动速度上限 ' + primary.env.vibrationLimitMms + ' mm/s（峰-峰），需实测背景振动'
      : '振动允差待核实；现场振动等级「' + req.environment.vibration + '」',
    required: true,
    basis: '设备振动允差',
  });
  envItems.push({
    item: '洁净与光照',
    spec: req.environment.cleanliness + '；' + (primary.method === 'non-contact'
      ? '光学方案需避免直射光与强反射面，必要时加遮光罩'
      : '触测方案需控制粉尘与切屑液污染花岗岩平台'),
    required: true,
    basis: '测量原理与环境适配',
  });
  if (/CT|射线/i.test(primary.name)) {
    envItems.push({
      item: '辐射安全',
      spec: '射线屏蔽间、剂量监测、人员资质与辐射安全许可须先行落实',
      required: true,
      basis: '法规强制要求',
    });
  }

  const isOptical = primary.method === 'non-contact';
  aux.push({
    item: '标准齿轮工件',
    spec: 'DIN 3961/3962 标准齿轮 + BS ISO 18653 齿轮工件（NGML 与 PTB 联合研制）',
    required: true,
    basis: '溯源与量值比对',
  });
  aux.push({
    item: '量值比对与 GR&R',
    spec: '与现役接触式中心用同一标准件、同一评价口径做相关性试验；'
      + (req.acceptance.requireGrR ? '需出具 GR&R 报告' : 'GR&R 未被要求（可在采购条款中补充）'),
    required: req.acceptance.requireGrR,
    basis: '验收指标',
  });
  aux.push({
    item: '不确定度评估',
    spec: req.acceptance.requireTraceability
      ? '按 ISO/TS 15530-4 虚拟 CMM + 蒙特卡洛做不确定度评估，并索取该配置 MPE 报告'
      : '未要求溯源评估（光学方案建议强制要求）',
    required: req.acceptance.requireTraceability,
    basis: 'ISO 14253-1 / ISO/TS 15530-4',
  });
  aux.push({
    item: '第三方校准与资质证明',
    spec: '需 PTB/DAkkS 或 CNAS 校准证书' + (primary.accuracy.standard !== '待核实'
      ? '，以及 ' + primary.accuracy.standard + ' 等级证明' : ''),
    required: req.acceptance.requireThirdPartyCalibration,
    basis: '验收指标',
  });
  if (isOptical) {
    aux.push({
      item: '光学专项补充',
      spec: '要求厂商提供齿顶/齿根多边形化误差与点间距数据，说明反转（reversal）补偿对几何误差的抵消效果',
      required: true,
      basis: '光学方案特有风险',
    });
  }
  aux.push({
    item: '统计与数据系统',
    spec: '过程能力与 SPC 平台（QuickSPC / Gear AddOn 类），数据接口接入 PLM 或质量系统',
    required: false,
    basis: '运营需求',
  });
  aux.push({
    item: '备件与耗材',
    spec: '测针/样式库、扫描头校准件、标准件维护、易损件清单',
    required: false,
    basis: '运营需求',
  });

  const alternates = evaluations
    .filter((e) => e.id !== primary.id && e.eligible)
    .sort((a, b) => b.composite - a.composite)
    .slice(0, 3)
    .map((e) => ({ id: e.id, name: e.name, composite: e.composite, role: e.role }));

  // Complementary devices: excluded from the primary ranking, but each still carries a real
  // task it can own in the same lab. They are listed as auxiliary roles, never dropped.
  const complementary = evaluations
    .filter((e) => e.complementary)
    .sort((a, b) => b.composite - a.composite)
    .map((e) => ({
      id: e.id,
      name: e.name,
      composite: e.composite,
      role: e.role,
      serves: (e.principle.notes[0] || '').replace('不承担本任务的主判定角色，可作为配套：', ''),
      fitNotes: e.scores.fit.notes,
      warnings: e.hardFailures,
    }));

  const incompatible = evaluations
    .filter((e) => !e.eligible && !e.complementary)
    .map((e) => ({ id: e.id, name: e.name, reasons: e.hardFailures }));

  return {
    primary: { id: primary.id, name: primary.name, brand: primary.brand, model: primary.model, role: primary.role },
    site, environment: envItems, aux,
    alternates, complementary, incompatible,
  };
}

/** Full analysis for a requirement set. */
export function analyze(req, modeKey, deviceOverride) {
  const list = deviceOverride && Array.isArray(deviceOverride) && deviceOverride.length
    ? deviceOverride
    : DEVICES;
  const evaluations = list.map((d) => evaluateDevice(d, req));
  const ranked = rankDevices(evaluations, modeKey);
  const eligible = ranked.filter((e) => e.eligible);
  const best = eligible[0] || null;
  const deviceById = new Map(list.map((d) => [d.id, d]));
  const configuration = best ? buildConfiguration(deviceById.get(best.id), req, ranked) : null;
  return {
    mode: MODES[modeKey] || MODES.accuracy,
    ranked,
    eligibleCount: eligible.length,
    configuration,
    summary: {
      total: ranked.length,
      eligible: eligible.length,
      complementary: ranked.filter((e) => e.complementary).length,
      excluded: ranked.filter((e) => !e.eligible && !e.complementary).length,
      topName: best ? best.name : null,
      topScore: best ? best.composite : null,
    },
  };
}

export { DEVICES, REFRESH_SOURCES };

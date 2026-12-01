'use strict';

import { JUDGEMENT_TYPES, MODES } from './engine.mjs';

/** Escape for HTML text nodes and attribute values. */
function esc(v) {
  if (v === null || v === undefined) return '';
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmt(n, digits) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return n.toFixed(digits === undefined ? 1 : digits);
}

function scoreLabel(v) {
  if (v === null || v === undefined) return '待核实';
  if (v >= 85) return '优';
  if (v >= 70) return '良';
  if (v >= 55) return '中';
  return '弱';
}

/** Build a standalone, self-contained HTML comparison sheet (no external assets). */
export function buildHtmlReport(result, requirement, generatedAt) {
  const cfg = result.configuration;
  const jt = JUDGEMENT_TYPES[requirement.judgementType] || { label: requirement.judgementType };
  const rows = result.ranked;

  const deviceRows = rows.map((r) => {
    const role = r.eligible ? '主设备候选' : (r.complementary ? '配套设备' : '不满足硬约束');
    const badges = [];
    if (r.eligible) badges.push('<span class="badge ok">合格</span>');
    if (r.complementary) badges.push('<span class="badge info">配套</span>');
    if (!r.eligible && !r.complementary) badges.push('<span class="badge warn">排除</span>');
    if (r.verifiedFlag) badges.push('<span class="badge ok">A/B 级证据</span>');
    else badges.push('<span class="badge warn">待核实</span>');
    const reasons = r.hardFailures.length
      ? '<ul class="reasons">' + r.hardFailures.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>'
      : '<span class="muted">—</span>';
    const serves = r.principle.notes && r.principle.notes.length ? r.principle.notes.join('；') : '—';
    return '<tr>'
      + '<td><strong>' + esc(r.brand) + '</strong><br><span class="muted">' + esc(r.model) + '</span><br>' + badges.join(' ') + '</td>'
      + '<td>' + esc(r.methodLabel) + '<br><span class="muted">' + esc(role) + '</span></td>'
      + '<td>' + esc(r.standard || '—') + '<br><span class="muted">' + esc(r.uncertaintyNote || '') + '</span></td>'
      + '<td>' + esc(r.scores.accuracy.score) + ' <span class="muted">(' + scoreLabel(r.scores.accuracy.score) + ')</span></td>'
      + '<td>' + esc(r.scores.stability.score) + ' <span class="muted">(' + scoreLabel(r.scores.stability.score) + ')</span></td>'
      + '<td>' + esc(r.scores.fit.score) + '</td>'
      + '<td>' + esc(r.scores.cost.score) + '</td>'
      + '<td><strong>' + esc(r.composite) + '</strong></td>'
      + '<td>' + serves + reasons + '</td>'
      + '</tr>';
  }).join('');

  const listSection = (title, items) => items && items.length
    ? '<section><h2>' + esc(title) + '</h2><table class="cfg"><tbody>'
      + items.map((i) => '<tr><td class="k">' + esc(i.item) + '</td><td>' + esc(i.spec)
        + '<div class="muted">依据：' + esc(i.basis) + (i.required ? ' · 必备' : ' · 建议') + '</div></td></tr>').join('')
      + '</tbody></table></section>'
    : '';

  const altRows = (cfg.alternates || []).map((a) =>
    '<li><strong>' + esc(a.name) + '</strong>（综合分 ' + esc(a.composite) + '）— ' + esc(a.role) + '</li>').join('');

  const compRows = (cfg.complementary || []).map((c) =>
    '<li><strong>' + esc(c.name) + '</strong> — 可承担：' + esc(c.serves)
    + (c.warnings && c.warnings.length ? '<div class="muted">约束提示：' + esc(c.warnings.join('；')) + '</div>' : '')
    + '</li>').join('');

  const exclRows = (cfg.incompatible || []).map((c) =>
    '<li><strong>' + esc(c.name) + '</strong><div class="muted">' + esc(c.reasons.join('；')) + '</div></li>').join('');

  return '<!doctype html>\n'
    + '<html lang="zh-CN"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + esc(requirement.projectName) + ' · 齿轮测量方案对比表</title>'
    + '<style>'
    + ':root{--bg:#fff;--fg:#171717;--mut:#666;--line:#e5e5e5;--soft:#fafafa;--acc:#0094fc;--ok:#04b54b;--warn:#f56811;--bad:#f73646}'
    + '*{box-sizing:border-box}body{margin:0;padding:32px;font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:var(--fg);background:var(--bg)}'
    + 'h1{font-size:22px;margin:0 0 6px}h2{font-size:16px;margin:32px 0 12px;padding-bottom:8px;border-bottom:1px solid var(--line)}'
    + '.sub{color:var(--mut);margin:0 0 20px}.meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin:16px 0 8px}'
    + '.meta div{background:var(--soft);border:1px solid var(--line);border-radius:8px;padding:10px 12px}.meta b{display:block;font-weight:600;margin-top:2px}'
    + 'table{width:100%;border-collapse:collapse;margin:10px 0 4px;font-size:13px}'
    + 'th,td{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}'
    + 'th{background:var(--soft);font-weight:600}td.k{width:180px;font-weight:500}'
    + '.muted{color:var(--mut);font-size:12px}.badge{display:inline-block;padding:1px 7px;border-radius:999px;font-size:11px;margin:2px 4px 0 0;border:1px solid}'
    + '.badge.ok{color:var(--ok);border-color:var(--ok)}.badge.warn{color:var(--warn);border-color:var(--warn)}.badge.info{color:var(--acc);border-color:var(--acc)}'
    + '.reasons{margin:4px 0 0;padding-left:16px;color:var(--bad);font-size:12px}'
    + '.warnbox{border:1px solid var(--warn);border-radius:8px;padding:12px 14px;background:#fff8f2;margin:16px 0}'
    + 'ul{padding-left:18px}li{margin:3px 0}footer{margin-top:32px;padding-top:14px;border-top:1px solid var(--line);color:var(--mut);font-size:12px}'
    + '@media print{body{padding:12px}.badge{border-color:#999}}'
    + '</style></head><body>'
    + '<h1>' + esc(requirement.projectName) + ' · 齿轮测量方案对比表</h1>'
    + '<p class="sub">' + esc(requirement.gearClass) + ' · 判定类型：' + esc(jt.label) + ' · 决策模式：' + esc(result.mode.label) + '</p>'
    + '<div class="meta">'
    + '<div>模数<b>' + esc(requirement.moduleMm) + ' mm</b></div>'
    + '<div>外径<b>' + esc(requirement.diameterMm) + ' mm</b></div>'
    + '<div>齿宽<b>' + esc(requirement.faceWidthMm) + ' mm</b></div>'
    + '<div>目标允差<b>' + esc(requirement.toleranceUm) + ' µm</b></div>'
    + '<div>年产<b>' + esc(requirement.annualVolume) + ' 件</b></div>'
    + '<div>预算<b>' + esc(requirement.budget.amount) + ' ' + esc(requirement.budget.currency) + '</b></div>'
    + '<div>实验室<b>' + esc(requirement.space.lengthM) + '×' + esc(requirement.space.widthM) + '×' + esc(requirement.space.heightM) + ' m</b></div>'
    + '<div>温度<b>' + esc(requirement.environment.tempC) + ' °C ±' + esc(requirement.environment.tempStabilityK) + ' K</b></div>'
    + '</div>'
    + '<div class="warnbox"><strong>口径声明</strong>：本表由内置核实库生成。证据分级 A=原厂一手页面，B=权威二手，'
    + 'C=经销商转述，D=推断或待核实。价格一律为待核实（厂商询价制，无公开报价源）。'
    + '标称 MPE 不等同于 ISO 14253-1 的判定不确定度，最终结论须以实际配置的校准与比对报告为准。</div>'
    + '<section><h2>一、设备对比表（' + esc(result.summary.total) + ' 台：合格 '
    + esc(result.summary.eligible) + ' / 配套 ' + esc(result.summary.complementary) + ' / 排除 '
    + esc(result.summary.excluded) + '）</h2>'
    + '<table><thead><tr><th>设备</th><th>测量原理 / 角色</th><th>精度与标准</th><th>精度分</th><th>稳定性分</th>'
    + '<th>适配分</th><th>成本分</th><th>综合分</th><th>说明与约束</th></tr></thead><tbody>'
    + deviceRows + '</tbody></table></section>'
    + '<section><h2>二、推荐主设备</h2>'
    + (cfg.primary
      ? '<p><strong>' + esc(cfg.primary.name) + '</strong> — ' + esc(cfg.primary.role) + '</p>'
      : '<p class="muted">无满足全部硬约束的设备，需放宽约束或补充候选。</p>')
    + (altRows ? '<h3>备选</h3><ul>' + altRows + '</ul>' : '')
    + '</section>'
    + '<section><h2>三、配套设备角色</h2>'
    + (compRows ? '<ul>' + compRows + '</ul>' : '<p class="muted">无</p>')
    + '</section>'
    + listSection('四、场地配置清单', cfg.site)
    + listSection('五、环境配置清单', cfg.environment)
    + listSection('六、辅助设备与验收要求', cfg.aux)
    + (exclRows ? '<section><h2>七、不满足硬约束的设备</h2><ul>' + exclRows + '</ul></section>' : '')
    + '<footer>生成时间：' + esc(generatedAt) + ' · 决策模式：' + esc(result.mode.label)
    + '（精度 ' + esc(result.mode.weights.accuracy) + ' / 稳定性 ' + esc(result.mode.weights.stability)
    + ' / 适配 ' + esc(result.mode.weights.fit) + ' / 成本 ' + esc(result.mode.weights.cost) + '）</footer>'
    + '</body></html>';
}

/** Markdown twin of the HTML report. */
export function buildMarkdownReport(result, requirement, generatedAt) {
  const cfg = result.configuration;
  const jt = JUDGEMENT_TYPES[requirement.judgementType] || { label: requirement.judgementType };
  const L = [];
  L.push('# ' + requirement.projectName + ' · 齿轮测量方案对比表');
  L.push('');
  L.push('- 判定类型：' + jt.label);
  L.push('- 决策模式：' + result.mode.label);
  L.push('- 测量对象：' + requirement.gearClass
    + '，模数 ' + requirement.moduleMm + ' mm，外径 ' + requirement.diameterMm + ' mm，齿宽 ' + requirement.faceWidthMm + ' mm');
  L.push('- 目标允差：' + requirement.toleranceUm + ' µm；年产 ' + requirement.annualVolume + ' 件');
  L.push('- 预算：' + requirement.budget.amount + ' ' + requirement.budget.currency
    + '；实验室 ' + requirement.space.lengthM + '×' + requirement.space.widthM + '×' + requirement.space.heightM + ' m');
  L.push('- 环境：' + requirement.environment.tempC + ' °C ±' + requirement.environment.tempStabilityK
    + ' K，湿度 ' + requirement.environment.humidityPct + '%，振动「' + requirement.environment.vibration + '」');
  L.push('');
  L.push('> 口径声明：证据分级 A=原厂一手页面，B=权威二手，C=经销商转述，D=推断或待核实。'
    + '价格一律待核实（厂商询价制）。标称 MPE 不等同于 ISO 14253-1 判定不确定度。');
  L.push('');
  L.push('## 一、设备对比表');
  L.push('');
  L.push('| 设备 | 原理 / 角色 | 精度与标准 | 精度分 | 稳定性分 | 适配分 | 成本分 | 综合分 | 说明与约束 |');
  L.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of result.ranked) {
    const role = r.eligible ? '主设备候选' : (r.complementary ? '配套' : '排除');
    const notes = r.principle.notes.join('；');
    const fails = r.hardFailures.length ? '；约束：' + r.hardFailures.join('；') : '';
    L.push('| ' + [r.brand + ' ' + r.model, r.methodLabel + ' / ' + role,
      (r.standard || '—') + '；' + (r.uncertaintyNote || ''),
      r.scores.accuracy.score, r.scores.stability.score, r.scores.fit.score, r.scores.cost.score,
      '**' + r.composite + '**', (notes + fails || '—')].join(' | ') + ' |');
  }
  L.push('');
  L.push('## 二、推荐主设备');
  L.push('');
  L.push(cfg.primary ? '**' + cfg.primary.name + '** — ' + cfg.primary.role : '无满足全部硬约束的设备');
  if (cfg.alternates.length) {
    L.push('');
    L.push('备选：');
    for (const a of cfg.alternates) L.push('- ' + a.name + '（综合分 ' + a.composite + '）— ' + a.role);
  }
  L.push('');
  L.push('## 三、配套设备角色');
  L.push('');
  if (cfg.complementary.length) {
    for (const c of cfg.complementary) {
      L.push('- **' + c.name + '** — 可承担：' + c.serves
        + (c.warnings.length ? '；约束提示：' + c.warnings.join('；') : ''));
    }
  } else L.push('- 无');
  const sec = (title, items) => {
    L.push('');
    L.push('## ' + title);
    L.push('');
    L.push('| 项目 | 要求 | 依据 |');
    L.push('| --- | --- | --- |');
    for (const i of items) L.push('| ' + i.item + ' | ' + i.spec + ' | ' + i.basis + (i.required ? '（必备）' : '（建议）') + ' |');
  };
  sec('四、场地配置清单', cfg.site);
  sec('五、环境配置清单', cfg.environment);
  sec('六、辅助设备与验收要求', cfg.aux);
  if (cfg.incompatible.length) {
    L.push('');
    L.push('## 七、不满足硬约束的设备');
    L.push('');
    for (const c of cfg.incompatible) L.push('- ' + c.name + '：' + c.reasons.join('；'));
  }
  L.push('');
  L.push('---');
  L.push('生成时间：' + generatedAt + ' · 决策模式：' + result.mode.label
    + '（精度 ' + result.mode.weights.accuracy + ' / 稳定性 ' + result.mode.weights.stability
    + ' / 适配 ' + result.mode.weights.fit + ' / 成本 ' + result.mode.weights.cost + '）');
  return L.join('\n');
}

export { MODES };

// 流水线编排：输入 → 构建 → 模型方案 → 落地改动 → 自检 → 出件
import fs from 'node:fs';
import path from 'node:path';
import {
  DIRECTIONS,
  applyPlaceholder,
  applySectionOrder,
  applyTokens,
  diffLines,
  prepareBuild,
  readComplianceWords,
  readRootTokens,
  readSectionOrder,
  sectionTexts,
} from './site.mjs';
import { checkContrast, checkLayout, checkPublish, freePort, runScript } from './checks.mjs';
import { toolsDir } from './config.mjs';
import { planChanges, reviewCopy } from './model.mjs';

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function atomicWrite(file, content) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

export function readRunRecord(runDir) {
  const file = path.join(runDir, 'run.json');
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export async function runPipeline({ context, siteRoot, input, onStep, runId: givenRunId }) {
  const dir = DIRECTIONS[input.direction] || DIRECTIONS.C;
  const runId = givenRunId || `${stamp()}-${input.direction || 'C'}`;
  const runDir = path.join(siteRoot, '.design/runs', runId);
  fs.mkdirSync(runDir, { recursive: true });

  const record = {
    runId,
    status: 'running',
    startedAt: new Date().toISOString(),
    siteRoot,
    runDir,
    input,
    steps: [],
    checks: [],
    changes: { tokens: [], copy_edits: [], sectionOrder: null, placeholder: null },
    model: { plan: null, review: null, errors: [] },
    artifacts: {},
    diff: null,
    gate: { ok: false, reasons: [] },
  };
  const step = (name, status, detail, extra = {}) => {
    record.steps.push({ name, status, detail, at: new Date().toISOString(), ...extra });
    onStep?.(record);
  };
  const save = () => {
    try {
      atomicWrite(path.join(runDir, 'run.json'), JSON.stringify(record, null, 2));
    } catch { /* 记录写失败不影响构建 */ }
    onStep?.(record);
  };

  try {
    // 1. 构建副本：源站不动，改动全部落在副本里
    const { build, css, home } = prepareBuild(siteRoot, runDir, dir.id);
    const baselineHtml = fs.readFileSync(home, 'utf8');
    const baseTokens = readRootTokens(fs.readFileSync(css, 'utf8'));
    step('准备构建副本', 'ok', `${dir.name} → ${path.basename(build)}`, { build });

    // 2. 模型方案：自由文本设计方向 → :root 取值 + 文案改动
    let plan = null;
    const baseTexts = sectionTexts(baselineHtml);
    if (input.designNote && String(input.designNote).trim()) {
      try {
        plan = await planChanges(context.agent, {
          designNote: input.designNote,
          tokens: baseTokens,
          sections: readSectionOrder(baselineHtml),
          copyLines: Object.entries(baseTexts).map(([section, lines]) => ({ section, lines })),
        });
        record.model.plan = { sessionId: plan.sessionId, notes: plan.notes, tokens: plan.tokens, copyEdits: plan.copy_edits.length };
        step('模型出方案', 'ok', plan.notes || `改 ${Object.keys(plan.tokens).length} 个 token`, { sessionId: plan.sessionId });
      } catch (error) {
        record.model.errors.push({ stage: 'plan', message: error.message });
        step('模型出方案', 'warn', `未拿到方案：${error.message}`);
      }
    } else {
      step('模型出方案', 'skip', '没有指定设计方向，本轮只做体检与出件');
    }

    // 3. 落地改动：用户显式给的 token 优先于模型方案
    const tokenMap = { ...(plan?.tokens ?? {}) };
    for (const [name, value] of Object.entries(input.tokens ?? {})) {
      if (value !== undefined && value !== null && String(value).trim()) tokenMap[name] = String(value).trim();
    }
    if (Object.keys(tokenMap).length) {
      const applied = applyTokens(css, tokenMap);
      record.changes.tokens = applied.applied;
      record.changes.derivedTokens = applied.derived ?? [];
      const detail = `${applied.applied.length} 项写入${applied.derived?.length ? `，${applied.derived.length} 项同色变体跟随` : ''}`;
      if (applied.rejected.length) {
        step('写入 :root token', 'warn', `${detail}，${applied.rejected.length} 项被拒绝`, { rejected: applied.rejected });
      } else {
        step('写入 :root token', 'ok', detail);
      }
    } else {
      step('写入 :root token', 'skip', '本轮没有改 token');
    }

    // 4. 文案改动（模型提的，逐条落地；找不到原文就如实记下来）
    let html = fs.readFileSync(home, 'utf8');
    const editResults = [];
    for (const edit of plan?.copy_edits ?? []) {
      const find = String(edit.find ?? '');
      const replace = String(edit.replace ?? '');
      if (!find) continue;
      if (!html.includes(find)) {
        editResults.push({ ...edit, applied: false, reason: '页面里找不到这段原文' });
        continue;
      }
      html = html.split(find).join(replace);
      editResults.push({ ...edit, applied: true });
    }
    record.changes.copy_edits = editResults;
    if (editResults.length) {
      const okCount = editResults.filter((e) => e.applied).length;
      const failed = editResults.filter((e) => !e.applied);
      step('应用文案改动', okCount === editResults.length ? 'ok' : 'warn',
        `${okCount}/${editResults.length} 条已应用${failed.length ? `；${failed.map((e) => `「${e.find}」${e.reason}`).join('；')}` : ''}`);
    }

    // 5. 章节顺序
    if (input.sectionOrder?.length) {
      const res = applySectionOrder(html, input.sectionOrder);
      html = res.html;
      record.changes.sectionOrder = res.order || res.note;
      step('重排章节', res.changed ? 'ok' : 'skip', res.changed ? `新顺序：${(res.order || []).join(' → ')}` : '顺序与现状一致');
    } else {
      step('重排章节', 'skip', '未指定章节顺序');
    }

    // 6. 占位（ICP / 备案号）
    if (input.icp) {
      const res = applyPlaceholder(html, 'icp', input.icp);
      html = res.html;
      record.changes.placeholder = { icp: input.icp, replaced: res.replaced };
      step('补占位', res.replaced ? 'ok' : 'warn', res.replaced ? `ICP 备案号已填：${input.icp}` : '页脚里没找到 ICP 占位块');
    } else {
      record.changes.placeholder = { icp: null, replaced: false };
      step('补占位', 'skip', '未提供 ICP 备案号');
    }

    fs.writeFileSync(home, html);
    save();

    // 7. 自检
    const node = process.execPath;
    const tools = toolsDir(siteRoot);
    const contrast = await checkContrast({ node, tools, siteRoot, build });
    record.checks.push(contrast);
    step('对比度断言', contrast.ok ? 'ok' : 'fail', contrast.detail);
    save();

    const layout = await checkLayout({ node, tools, siteRoot, build });
    record.checks.push(layout);
    step('横向溢出 · 图片比例', layout.ok ? 'ok' : 'fail', layout.detail);
    save();

    const publish = await checkPublish({ node, tools, siteRoot, build, activeCss: dir.css });
    record.checks.push(publish);
    step('上线前静态检查', publish.ok ? 'ok' : 'fail', publish.detail);
    save();

    // 8. 逐行文案差异 + 敏感词 → 模型裁决
    const newTexts = sectionTexts(fs.readFileSync(home, 'utf8'));
    const words = readComplianceWords(siteRoot, tools);
    const diffs = [];
    const hits = [];
    for (const id of Object.keys(newTexts)) {
      const before = baseTexts[id] ?? [];
      const after = newTexts[id] ?? [];
      const d = diffLines(before, after);
      const changed = d.filter((l) => l.type !== 'ctx');
      if (changed.length) diffs.push({ section: id, lines: changed });
      for (const line of after) {
        for (const w of words) {
          if (line.toLowerCase().includes(w.word.toLowerCase())) {
            hits.push({ section: id, where: '正文', quote: line, word: w.word, kind: w.kind, note: w.note });
          }
        }
      }
    }
    record.diff = { sections: diffs.map((d) => d.section), changedLines: diffs.reduce((n, d) => n + d.lines.length, 0), detail: diffs };

    if (diffs.length || hits.length) {
      const diffText = diffs.map((d) => `【${d.section}】\n${d.lines.map((l) => (l.type === 'add' ? `+ ${l.text}` : l.type === 'del' ? `- ${l.text}` : `  ${l.text}`)).join('\n')}`).join('\n\n');
      try {
        const review = await reviewCopy(context.agent, { diffText, hits });
        record.model.review = { sessionId: review.sessionId, verdict: review.verdict, findings: review.findings, summary: review.summary };
        const high = review.findings.filter((f) => String(f.severity).toLowerCase() === 'high');
        const ok = review.verdict !== 'block' && high.length === 0;
        record.checks.push({
          name: '逐行文案 diff · 敏感词',
          ok,
          detail: `模型裁决 ${review.verdict}：${review.summary || '（无结论）'}`,
          output: review.findings.map((f) => `[${f.severity}] ${f.where} ${f.quote} — ${f.explanation}`),
          raw: { verdict: review.verdict, findings: review.findings },
          exit: ok ? 0 : 1,
        });
        step('逐行文案 diff · 敏感词', ok ? 'ok' : 'fail', review.summary || `裁决 ${review.verdict}`, { sessionId: review.sessionId });
      } catch (error) {
        record.model.errors.push({ stage: 'review', message: error.message });
        record.checks.push({
          name: '逐行文案 diff · 敏感词',
          ok: false,
          detail: `模型复核未完成：${error.message}`,
          output: [],
          exit: -1,
        });
        step('逐行文案 diff · 敏感词', 'fail', `模型复核未完成：${error.message}`);
      }
    } else {
      record.checks.push({
        name: '逐行文案 diff · 敏感词',
        ok: true,
        detail: '本轮没有文案改动，也没有敏感词命中，无需模型裁决',
        output: [],
        exit: 0,
      });
      step('逐行文案 diff · 敏感词', 'ok', '无文案改动、无敏感词命中');
    }
    save();

    // 9. 出件：三档截图 + 打印稿 PDF
    const shotsDir = path.join(runDir, 'shots');
    const printDir = path.join(runDir, 'print');
    fs.mkdirSync(shotsDir, { recursive: true });
    fs.mkdirSync(printDir, { recursive: true });
    const port = await freePort();
    const cdpPort = await freePort();
    const shots = await runScript(node, [path.join(tools, 'capture.mjs'), 'shots'], {
      cwd: siteRoot,
      env: { SITE_ROOT: build, OUT_DIR: shotsDir, PAGE: 'index.html', PORT: String(port), CDP_PORT: String(cdpPort) },
      timeout: 300000,
    });
    record.artifacts.shots = fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir).filter((f) => f.endsWith('.png')).map((f) => path.join(shotsDir, f)) : [];
    step('三档截图', shots.code === 0 ? 'ok' : 'fail', `${record.artifacts.shots.length} 张（1440 / 1100 / 390）`);

    const pdfPort = await freePort();
    const pdfCdp = await freePort();
    const pdf = await runScript(node, [path.join(tools, 'capture.mjs'), 'pdf'], {
      cwd: siteRoot,
      env: { SITE_ROOT: build, OUT_DIR: printDir, NAME: 'print-draft', PAGE: 'index.html', PORT: String(pdfPort), CDP_PORT: String(pdfCdp) },
      timeout: 300000,
    });
    const pdfFile = path.join(printDir, 'print-draft.pdf');
    record.artifacts.pdf = pdf.code === 0 && fs.existsSync(pdfFile) ? pdfFile : null;
    step('打印稿 PDF', record.artifacts.pdf ? 'ok' : 'fail', record.artifacts.pdf ? '已生成 A4 打印稿' : '未生成');
    save();

    // 10. 交付包
    const report = buildReport(record);
    fs.writeFileSync(path.join(runDir, 'report.md'), report);
    const zipName = `website-redesign-${dir.id}-${(record.startedAt || '').replace(/[-:T]/g, '').slice(0, 12)}.zip`;
    const zipPath = path.join(path.dirname(siteRoot), zipName);
    const packed = await runScript(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), [path.join(tools, 'pack.py'), '--root', runDir, '--prefix', '', '--home', 'index.html', '--out', zipPath], {
      cwd: siteRoot,
      timeout: 180000,
    });
    record.artifacts.zip = packed.code === 0 && fs.existsSync(zipPath) ? zipPath : null;
    record.artifacts.site = build;
    record.artifacts.report = path.join(runDir, 'report.md');
    step('交付包', record.artifacts.zip ? 'ok' : 'fail', record.artifacts.zip ? path.basename(zipPath) : '打包失败');
    save();

    // 11. 总闸
    const reasons = record.checks.filter((c) => !c.ok).map((c) => c.name);
    record.gate = { ok: reasons.length === 0, reasons };
    record.status = 'done';
    record.finishedAt = new Date().toISOString();
    step('总闸', record.gate.ok ? 'ok' : 'fail', record.gate.ok ? '全部通过' : `不通过：${reasons.join('、')}`);
    save();
    return record;
  } catch (error) {
    record.status = 'failed';
    record.error = error.message;
    record.finishedAt = new Date().toISOString();
    step('流水线中断', 'fail', error.message);
    save();
    return record;
  }
}

export function buildReport(record) {
  const lines = [];
  lines.push(`# 官网页面改版 · 运行报告`);
  lines.push('');
  lines.push(`- 运行号：${record.runId}`);
  lines.push(`- 站点：${record.siteRoot}`);
  lines.push(`- 方向：${record.input.direction}`);
  lines.push(`- 完成时间：${record.finishedAt || '未完成'}`);
  lines.push('');
  lines.push('## 输入');
  lines.push('');
  lines.push(`- 设计方向：${record.input.designNote || '（未指定）'}`);
  lines.push(`- 色板 token：${JSON.stringify(record.input.tokens ?? {}, null, 2)}`);
  lines.push(`- 章节顺序：${(record.input.sectionOrder ?? []).join(' → ') || '（沿用现状）'}`);
  lines.push(`- 待补占位：${record.input.icp || '（未提供）'}`);
  lines.push('');
  lines.push('## 改动');
  lines.push('');
  for (const t of record.changes.tokens ?? []) {
    lines.push(`- \`${t.token}\`：${t.value}${t.printValue && t.printValue !== t.value ? `（打印稿取 ${t.printValue}）` : ''}`);
  }
  for (const e of record.changes.copy_edits ?? []) {
    lines.push(`- 文案：${e.applied ? '已改' : `未改（${e.reason}）`} 「${e.find}」→「${e.replace}」`);
  }
  lines.push(`- 章节顺序：${(record.changes.sectionOrder ?? []).join(' → ') || '未改'}`);
  lines.push(`- 占位：${record.changes.placeholder?.replaced ? `ICP ${record.changes.placeholder.icp}` : '未补'}`);
  lines.push('');
  lines.push('## 模型');
  lines.push('');
  if (record.model.plan) lines.push(`- 设计方案（会话 ${record.model.plan.sessionId}）：${record.model.plan.notes || '—'}`);
  if (record.model.review) lines.push(`- 文案复核（会话 ${record.model.review.sessionId}）：${record.model.review.verdict} — ${record.model.review.summary || ''}`);
  for (const err of record.model.errors ?? []) lines.push(`- 错误（${err.stage}）：${err.message}`);
  lines.push('');
  lines.push('## 逐行文案差异');
  lines.push('');
  if (!record.diff || !record.diff.changedLines) {
    lines.push('本轮没有文案改动。');
  } else {
    for (const d of record.diff.detail) {
      lines.push(`### ${d.section}`);
      lines.push('');
      for (const l of d.lines) lines.push(`${l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '} ${l.text}`);
      lines.push('');
    }
  }
  lines.push('');
  lines.push('## 自检');
  lines.push('');
  for (const c of record.checks) {
    lines.push(`### ${c.ok ? 'PASS' : 'FAIL'} ${c.name}`);
    lines.push('');
    lines.push(c.detail);
    for (const o of c.output ?? []) lines.push(`- ${o}`);
    lines.push('');
  }
  lines.push(`**总闸：${record.gate?.ok ? '通过' : `不通过（${(record.gate?.reasons ?? []).join('、')}）`}**`);
  lines.push('');
  lines.push('## 产物');
  lines.push('');
  lines.push(`- 可部署静态站：${record.artifacts.site ?? '—'}`);
  lines.push(`- 三档截图：${(record.artifacts.shots ?? []).join('、') || '—'}`);
  lines.push(`- 打印稿 PDF：${record.artifacts.pdf ?? '—'}`);
  lines.push(`- 交付包：${record.artifacts.zip ?? '—'}`);
  return lines.join('\n');
}

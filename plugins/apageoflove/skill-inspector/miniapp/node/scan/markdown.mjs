// Markdown rendering of a report. The text is derived from the report object only, so the same
// report always renders to the same bytes.

import { LEVELS } from './rules.mjs';

function indent(text) {
  return text
    .split('\n')
    .map((line) => (line.length === 0 ? '' : `    ${line}`))
    .join('\n');
}

function location(finding) {
  return finding.line > 0 ? `${finding.file}:${finding.line}` : finding.file;
}

function inputKind(kind) {
  if (kind === 'github') return 'GitHub 仓库';
  return kind === 'zip' ? 'zip 文件' : '目录';
}

const LIMITATIONS = [
  '规则是静态文本匹配，有盲区；别名调用、动态拼接、模板字符串表达式和二进制内容可能漏报。',
  '覆盖统计只说明读到了多少条目，不代表已完整检查；第三方打包和跳过的内容没有逐行分析。',
  '发现数是命中条数，不是风险数；请结合原文和上下文逐条判断。',
];

function listFiles(files) {
  return files.slice(0, 4).join('、') + (files.length > 4 ? ` 等 ${files.length} 个文件` : '');
}

/**
 * @param {object} report
 * @returns {string}
 */
export function renderMarkdown(report) {
  const { summary, input } = report;
  const lines = [];
  lines.push('# skill-inspector 报告');
  lines.push('');
  lines.push(`- 扫描时间：${report.scannedAt}`);
  lines.push(`- 输入：${input.path}（${inputKind(input.kind)}）`);
  if (input.github) {
    lines.push(`- GitHub 规范链接：${input.github.canonicalUrl}`);
    lines.push(`- GitHub 下载地址：${input.github.downloadUrl}`);
  }
  lines.push(`- 扫描根（真实路径）：${input.root}`);
  lines.push(
    `- 覆盖：条目 ${summary.entries} 个；逐行分析 ${summary.analyzed} 个；第三方打包 ${summary.unanalyzable} 个；跳过 ${summary.skipped} 个`,
  );
  lines.push(
    `- 发现：${summary.findings} 条（${LEVELS.map((level) => `${level} ${summary.levels[level]}`).join(' / ')}）`,
  );
  lines.push('');

  lines.push('## 风险级别统计');
  lines.push('');
  lines.push('| 级别 | 条数 |');
  lines.push('| --- | --- |');
  for (const level of LEVELS) {
    lines.push(`| ${level} | ${summary.levels[level]} |`);
  }
  lines.push('');

  lines.push('## 命令执行（按包汇总）');
  lines.push('');
  if (report.commands.length === 0) {
    lines.push('没有命中。');
  } else {
    for (const entry of report.commands) {
      lines.push(`- ${entry.label}（${entry.count} 处；${listFiles(entry.files)}）`);
      lines.push(indent(entry.snippet));
    }
  }
  lines.push('');

  lines.push('## 外部域名（按包汇总）');
  lines.push('');
  if (report.network.length === 0) {
    lines.push('没有命中。');
  } else {
    for (const entry of report.network) {
      lines.push(`- ${entry.host}（${entry.count} 处；${listFiles(entry.files)}）`);
    }
  }
  lines.push('');

  lines.push('## 包外路径（按包汇总）');
  lines.push('');
  if (report.outsidePaths.length === 0) {
    lines.push('没有命中。');
  } else {
    for (const entry of report.outsidePaths) {
      const kind = entry.kind === 'api' ? '运行时解析' : '路径';
      lines.push(`- ${entry.path}（${kind}，${entry.count} 处；${listFiles(entry.files)}）`);
    }
  }
  lines.push('');

  lines.push('## 声明权限与实际调用');
  lines.push('');
  const permissions = report.permissions;
  if (permissions.status === 'not-applicable') {
    lines.push('- 状态：不适用（被扫包里没有 miniapp/miniapp.json）');
  } else {
    lines.push(`- 状态：已核对（清单：${permissions.manifest}）`);
    lines.push(permissions.declared.length > 0 ? `- 声明：${permissions.declared.join('、')}` : '- 声明：无');
    lines.push(
      permissions.used.length > 0
        ? `- 检测到的调用：${permissions.used.map((used) => `${used.grant}（${used.file}:${used.line}）`).join('、')}`
        : '- 检测到的调用：无',
    );
    lines.push(
      permissions.undeclared.length > 0
        ? `- 未声明：${permissions.undeclared.map((used) => `${used.grant}（${used.file}:${used.line}）`).join('、')}`
        : '- 未声明：无',
    );
  }
  lines.push('');

  lines.push('## 第三方打包代码，无法逐行分析');
  lines.push('');
  if (report.unanalyzable.length === 0) {
    lines.push('没有这类文件。');
  } else {
    for (const entry of report.unanalyzable) {
      lines.push(`- ${entry.file}（${entry.kind === 'vendor' ? '第三方目录' : '打包产物'}，${entry.bytes} 字节）`);
    }
  }
  lines.push('');

  lines.push('## 已跳过的条目');
  lines.push('');
  if (report.skipped.length === 0) {
    lines.push('没有跳过的条目。');
  } else {
    for (const entry of report.skipped) {
      lines.push(`- ${entry.file || '(zip)'}：${entry.label} — ${entry.detail}`);
    }
  }
  lines.push('');

  lines.push('## 发现列表');
  lines.push('');
  if (report.findings.length === 0) {
    lines.push('没有发现。');
  } else {
    report.findings.forEach((finding, index) => {
      lines.push(`### ${index + 1}. [${finding.level}] ${finding.title}`);
      lines.push('');
      lines.push(`- 规则：\`${finding.rule}\``);
      lines.push(`- 位置：\`${location(finding)}\``);
      if (finding.inTests) lines.push('- 来源：测试目录');
      lines.push('- 命中：');
      lines.push(indent(finding.match));
      lines.push('- 片段：');
      lines.push(indent(finding.snippet));
      lines.push(`- 说明：${finding.detail}`);
      if (finding.context) {
        lines.push(`- 上下文（第 ${finding.context.startLine}–${finding.context.endLine} 行，\`>\` 开头的是命中行）：`);
        lines.push(indent(finding.context.text));
      }
      lines.push('');
    });
  }

  if (report.notes.length > 0) {
    lines.push('## 说明');
    lines.push('');
    for (const note of report.notes) {
      if (!LIMITATIONS.includes(note)) lines.push(`- ${note}`);
    }
    if (report.notes.every((note) => LIMITATIONS.includes(note))) lines.push('- 无额外说明。');
    lines.push('');
  }

  lines.push('## 规则局限');
  lines.push('');
  for (const note of LIMITATIONS) lines.push(`- ${note}`);
  lines.push('');

  return lines.join('\n');
}

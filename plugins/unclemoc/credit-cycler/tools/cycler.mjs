#!/usr/bin/env node
/**
 * 守护命令行 —— 夜间无人值守就用它（系统计划任务每 N 分钟跑一次）。
 *
 *   node tools/cycler.mjs once                 执行一轮判定（读额度、续跑执行器任务、判重置）
 *   node tools/cycler.mjs status               打印当前状态 JSON
 *   node tools/cycler.mjs journal -n 50        打印最近日志
 *   node tools/cycler.mjs tasks                打印任务队列
 *   node tools/cycler.mjs config               打印生效配置与校验结果
 *   node tools/cycler.mjs config --set dryRun=false --set autoSpendGrantHours=8
 *   node tools/cycler.mjs ledger               打印账本
 *   node tools/cycler.mjs ledger --import ledger.json   覆盖写入账本
 *   node tools/cycler.mjs approve              结算待确认刷卡（等同面板确认）
 *   node tools/cycler.mjs dismiss              忽略待确认刷卡
 *   node tools/cycler.mjs cards                读官方账号里的重置卡（只读）
 *   node tools/cycler.mjs sync                 把官方重置卡同步进账本
 *   node tools/cycler.mjs disarm               撤销自动核销授权，改回人工确认
 *
 * 这里没有「打开自动核销」：授权只能由人在面板上点，给了也不能在这儿开。
 *
 * 守护进程在宿主之外运行：它能读额度、判定、写日志、跑执行器命令（续跑与刷卡），
 * 但开不了 Agent 回合，所以「会话续跑」类任务会被跳过，等宿主里的面板去投递。
 *
 * 数据目录默认 ~/.config/mcode-credit-cycler，可用 CREDIT_CYCLER_DATA_DIR 覆盖。
 * 这个文件不在运行时载荷里（miniapp/node 归宿主，stdout 归宿主），所以可以正常往 stdout 打印。
 */
import { readFileSync } from 'node:fs';
import { createService } from '../miniapp/node/lib/service.mjs';
import { createQuotaReader } from '../miniapp/node/lib/quota.mjs';
import { createLeaseClient } from '../miniapp/node/lib/authlease.mjs';
import { createResetCardClient } from '../miniapp/node/lib/resetcard.mjs';
import { dataFiles } from '../miniapp/node/lib/paths.mjs';

function parseScalar(text) {
  const low = text.toLowerCase();
  if (low === 'true') return true;
  if (low === 'false') return false;
  if (low === 'null' || low === 'none') return null;
  const num = Number(text);
  if (text !== '' && Number.isFinite(num)) return num;
  return text;
}

function parseArgs(argv) {
  const positional = [];
  const flags = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags.set(key, true);
      } else {
        if (!flags.has(key)) flags.set(key, []);
        const list = flags.get(key);
        if (Array.isArray(list)) list.push(next);
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

const print = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

async function main(argv) {
  const { positional, flags } = parseArgs(argv);
  const command = positional[0] ?? 'status';
  const service = createService({
    files: dataFiles(),
    quotaReader: createQuotaReader({ logger: null }),
    // 重置卡通道：桌面端在运行时，守护进程也能借到它的短期令牌
    cardClient: createResetCardClient({ leaseClient: createLeaseClient() }),
    source: 'daemon',
  });

  switch (command) {
    case 'once': {
      const report = await service.sweep({ source: 'daemon' });
      print(report);
      return report.ok ? 0 : 1;
    }
    case 'status':
      print(service.status());
      return 0;
    case 'journal':
      print(service.journalTail(Number(flags.get('n') ?? 20)));
      return 0;
    case 'tasks': {
      const status = service.status();
      print({ tasks: status.tasks, tasksError: status.tasksError });
      return 0;
    }
    case 'config': {
      const sets = flags.get('set');
      if (Array.isArray(sets) && sets.length > 0) {
        const changes = {};
        for (const pair of sets) {
          const index = pair.indexOf('=');
          if (index < 0) {
            process.stderr.write(`--set 需要 key=value 形式，收到 ${pair}\n`);
            return 2;
          }
          changes[pair.slice(0, index).trim()] = parseScalar(pair.slice(index + 1).trim());
        }
        print({ ok: true, config: await service.setConfig(changes) });
        return 0;
      }
      const { config, errors, notices } = service.readConfig();
      print({ config, errors, notices });
      return errors.length > 0 ? 1 : 0;
    }
    case 'ledger': {
      const importPath = flags.get('import');
      if (typeof importPath === 'string') {
        const raw = JSON.parse(readFileSync(importPath, 'utf8'));
        print({ ok: true, ledger: await service.setLedger(raw) });
        return 0;
      }
      print(service.getLedger());
      return 0;
    }
    case 'approve':
      print(await service.approveReset());
      return 0;
    case 'cards': {
      const result = await service.listUpstreamCards();
      print(result);
      return result.ok ? 0 : 1;
    }
    case 'sync': {
      const result = await service.syncCards({ force: true });
      print(result);
      return result.ok ? 0 : 1;
    }
    case 'dismiss':
      print(await service.dismissReset());
      return 0;
    case 'disarm':
      print(await service.disarmAutoSpend());
      return 0;
    default:
      process.stderr.write(`未知命令：${command}\n`);
      return 2;
  }
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    process.stderr.write(`${error.code || 'ERROR'}: ${error.message}\n`);
    process.exitCode = 1;
  });

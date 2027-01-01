// feishu.mjs — 万能提醒：飞书群机器人 Webhook 发送与消息卡片
import { createHmac } from 'node:crypto';
import { STATUTORY_HOLIDAY_NAMES, diffDays, dueCycleLabel, WEEKDAY_NAMES } from './engine.mjs';

export function signWebhook(secret, timestamp) {
  const stringToSign = `${timestamp}\n${secret}`;
  return createHmac('sha256', stringToSign).update('').digest('base64');
}

/**
 * 发送群机器人 Webhook 消息。成功返回 { ok: true }，失败抛出带中文说明的 Error。
 */
export async function postWebhook({ url, secret, body, fetchImpl = fetch, now = new Date() }) {
  if (!url) throw new Error('未配置飞书 Webhook 地址');
  const payload = { ...body };
  if (secret) {
    const timestamp = String(Math.floor(now.getTime() / 1000));
    payload.timestamp = timestamp;
    payload.sign = signWebhook(secret, timestamp);
  }
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new Error(`无法连接飞书：${err?.name === 'TimeoutError' ? '请求超时' : (err?.message || '网络错误')}`);
  }
  const text = await res.text().catch(() => '');
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) throw new Error(`飞书接口返回 HTTP ${res.status}`);
  const code = json?.code ?? json?.StatusCode;
  if (code !== 0) {
    const detail = json?.msg || json?.StatusMessage || text.slice(0, 200) || '未知错误';
    throw new Error(`飞书返回错误：${detail}`);
  }
  return { ok: true };
}

function card({ template, title, markdown, note = '来自「万能提醒」· 本机推送' }) {
  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        template,
        title: { tag: 'plain_text', content: title },
      },
      elements: [
        { tag: 'div', text: { tag: 'lark_md', content: markdown } },
        { tag: 'note', elements: [{ tag: 'plain_text', content: note }] },
      ],
    },
  };
}

function daysText(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return '长期有效';
  if (daysLeft === 0) return '今天到期';
  if (daysLeft > 0) return `剩余 ${daysLeft} 天`;
  return `已过期 ${-daysLeft} 天`;
}

export function buildReminderCard(reminder, inst, today, description, noteText) {
  const isDoc = reminder.type === 'document';
  const daysLeft = inst.dueDate ? diffDays(inst.dueDate, today) : null;
  const template = daysLeft !== null && daysLeft <= 7 ? 'red' : daysLeft !== null && daysLeft <= 30 ? 'orange' : 'blue';
  const title = isDoc ? '万能提醒 · 证件到期' : '万能提醒 · 事项到期';
  const lines = [];
  lines.push(`**${reminder.name}**`);
  lines.push(`分类：${reminder.category || '未分类'} · ${isDoc ? '证件' : '常规提醒'}`);
  let dueLine = `到期日：${inst.dueDate}（${daysText(daysLeft)}）`;
  const isGeneral = reminder.type === 'general';
  if (isGeneral && inst.adjustedDueDate && inst.adjustedDueDate !== inst.dueDate && inst.dueAdjustment) {
    const adj = inst.dueAdjustment;
    const verb = adj.direction === 'advance' ? '提前' : '顺延';
    if (adj.sameWeekday) {
      const wdName = WEEKDAY_NAMES[Number(adj.weekday)] || '';
      dueLine += ` · 遇${adj.fromDesc || '非工作日'}，${verb}到最近的${wdName} ${inst.adjustedDueDate}`;
    } else {
      dueLine += ` · 遇${adj.fromDesc || '非工作日'}，${verb}至 ${inst.adjustedDueDate}`;
    }
  }
  if (isGeneral && reminder.dueMode === 'cycle' && reminder.dueCycle) {
    dueLine += ` · ${dueCycleLabel(reminder.dueCycle)}`;
  } else if (reminder.repeatYearly) {
    dueLine += ' · 每年重复';
  }
  lines.push(dueLine);
  if (description) lines.push(`本次提醒：${description}`);
  const note = typeof noteText === 'string' ? noteText : reminder.note || '';
  if (note) {
    const shown = note.length > 4000 ? note.slice(0, 4000) + '…（已截断）' : note;
    lines.push(`备注：${shown}`);
  }
  return card({ template, title, markdown: lines.join('\n') });
}

export function buildAnnualCard(year) {
  const list = STATUTORY_HOLIDAY_NAMES.map((n) => `- ${n}`).join('\n');
  const md = [
    `请对照国务院办公厅公布的最新通知，填写 **${year} 年**节假日安排：`,
    '',
    list,
    '',
    `打开 MiniMax Code →「万能提醒」→「节假日」，填写放假日期与调休上班日后点击「保存并确认」。确认后不再提醒。`,
  ].join('\n');
  return card({ template: 'orange', title: `万能提醒 · 请填写 ${year} 年节假日安排`, markdown: md });
}

export function buildTestCard() {
  return card({
    template: 'green',
    title: '万能提醒 · 测试消息',
    markdown: '飞书通道配置成功。\n之后的证件与事项到期提醒会通过这里发送。',
    note: '来自「万能提醒」· 测试发送',
  });
}

// Bunny 原生链接：面板与 Bunny 主对话之间的桥。
//
// Bunny 自己写任务链接用的就是这套格式：任务 [名字](#bunny/task/<会话ID>)，
// 事项 [名字](#bunny/space/<事项ID>)。这类链接在主对话里会渲染成原生卡片，
// 点一下就是 Bunny 自己的跳转（跳到那个任务、或跳到「我的事项」里的那个事项）。
// 面板不自己造跳转方式，只复用 Bunny 已经认的格式，所以链接一定点得动。
//
// 为什么单独一个模块：链接格式是宿主认死的约定，写错一个字符链接就变成死字符串。
// 抽出来单独测，比混在视图里靠肉眼看靠谱。

export const LINK_KINDS = ['task', 'space', 'cron'];

// 宿主只认这一种 id 形态：字母、数字、下划线、连字符。
const ID_SOURCE = /^[A-Za-z0-9_-]+$/;

/** 生成原生链接；种类不认识或 id 不合法就返回 null，绝不拼出一个点不动的链接。 */
export function formatLink(kind, id) {
  if (!LINK_KINDS.includes(kind)) return null;
  const raw = String(id === null || id === undefined ? '' : id).trim();
  if (!ID_SOURCE.test(raw)) return null;
  return `#bunny/${kind}/${raw}`;
}

/** Markdown 形式的原生链接；链接不成时退回纯文本，不留半截残缺的括号。 */
export function markdownLink(label, kind, id) {
  const text = String(label === null || label === undefined ? '' : label).trim() || '（没有标题）';
  const href = formatLink(kind, id);
  return href ? `[${text}](${href})` : text;
}

const line = (value) => String(value === null || value === undefined ? '' : value).trim();

/**
 * 引用任务：任务名用原生任务链接，所属事项用原生事项链接。
 * 这和 Bunny 自己写链接的格式一致，发出去就能点。
 */
export function quoteTask(input = {}) {
  const title = line(input.title) || '（没有标题）';
  const out = [`【引用 · Bunny 任务】${markdownLink(title, 'task', input.sessionId)}`];
  const spaceName = line(input.spaceName);
  if (spaceName) out.push(`所属事项：${markdownLink(spaceName, 'space', input.spaceId)}`);
  const goal = line(input.goal);
  if (goal) out.push(`目标：${goal}`);
  return out.join('\n');
}

/** 引用事项：事项名用原生事项链接，点开就是 Bunny「我的事项」里的那一条。 */
export function quoteSpace(input = {}) {
  const name = line(input.name) || '（没有名称）';
  const out = [`【引用 · Bunny 事项】${markdownLink(name, 'space', input.id)}`];
  const goal = line(input.goal);
  if (goal) out.push(`目标：${goal}`);
  return out.join('\n');
}

/**
 * 引用原话：把主对话里那句交代原样带进对话框。
 * 只记得一句模糊印象的时候，能接着那句话往下说，而不是靠记忆复述。
 */
export function quoteOrigin(input = {}) {
  const out = ['【引用 · Bunny 原话】'];
  const content = line(input.content);
  if (content) out.push(content);
  const where = [];
  if (line(input.turnId)) where.push(`轮次 ${line(input.turnId)}`);
  if (line(input.msgId)) where.push(`消息 ${line(input.msgId)}`);
  if (line(input.atText)) where.push(line(input.atText));
  if (where.length) out.push(`—— 来自 Bunny 主对话 · ${where.join(' · ')}`);
  const taskTitle = line(input.taskTitle);
  if (taskTitle) out.push(`相关任务：${markdownLink(taskTitle, 'task', input.taskSessionId)}`);
  const spaceName = line(input.spaceName);
  if (spaceName) out.push(`所属事项：${markdownLink(spaceName, 'space', input.spaceId)}`);
  return out.join('\n');
}

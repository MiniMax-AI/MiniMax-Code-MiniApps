/**
 * 预判工作台 · 闸门规则引擎
 *
 * 这份文件是唯一的判定来源：Node 领域服务用它给决策打快照，浏览器端用它做实时反馈。
 * 两边 import 同一份代码，规则不会漂移。
 *
 * 等级：red（红灯）> amber（黄灯）> green（绿灯）
 * 判定：只要有一道红灯，整体为红灯；否则有黄灯即黄灯；全绿为绿灯。
 */

export const VERDICTS = {
  red: { key: 'red', label: '红灯', headline: '不建议直接推进：先修红灯' },
  amber: { key: 'amber', label: '黄灯', headline: '有条件推进：先把黄灯变成动作' },
  green: { key: 'green', label: '绿灯', headline: '可以推进，但仍需定期复检' },
  incomplete: { key: 'incomplete', label: '未开始', headline: '还没开始：先写下这个决定' },
};

const val = (inputs, key) => {
  const v = inputs ? inputs[key] : undefined;
  return v === undefined || v === null ? '' : v;
};

const listVal = (inputs, key) => {
  const v = inputs ? inputs[key] : undefined;
  return Array.isArray(v) ? v : [];
};

const filled = (inputs, key) => {
  const v = val(inputs, key);
  if (Array.isArray(v)) return v.length > 0;
  return v !== '';
};

const num = (inputs, key) => {
  const raw = val(inputs, key);
  if (raw === '' || raw === null || raw === undefined) return null;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
};

export const GATES = [
  {
    id: 'survival',
    title: '出局检验',
    source: '第 1 条 · 降低方差优先于提高期望',
    question: '最坏结果会让我出局吗？',
    fields: [
      {
        key: 'downside',
        type: 'select',
        label: '最坏结果我扛得住吗？',
        options: [
          { v: 'ok', l: '扛得住' },
          { v: 'tight', l: '勉强扛住' },
          { v: 'no', l: '扛不住，会出局' },
          { v: 'na', l: '不涉及' },
        ],
      },
      {
        key: 'cappedVersion',
        type: 'select',
        label: '有没有损失有上限的同构版本？',
        hint: '同钱同时间、但损失封顶的小版本',
        options: [
          { v: 'yes', l: '有' },
          { v: 'none', l: '没有' },
          { v: 'na', l: '不适用' },
        ],
      },
    ],
    evaluate(inputs) {
      const downside = val(inputs, 'downside');
      const capped = val(inputs, 'cappedVersion');
      if (downside === 'no') {
        return {
          level: 'red',
          why: '最坏结果会让你出局——一次归零吞掉一百次小赢，机会也不会再来。',
          action: '把投入规模降到扛得住的量级，或换一个损失有上限的同构版本：先试运行，通过了再加注。',
        };
      }
      if (downside === 'tight' && capped === 'none') {
        return {
          level: 'amber',
          why: '最坏情况勉强扛得住，但没有上限版本兜底，一次意外就可能击穿。',
          action: '先做可撤销的小版本：同钱、同时间的试运行，再决定是否加注。',
        };
      }
      if (downside === '' || downside === 'na') {
        return {
          level: downside === '' ? 'amber' : 'green',
          why: downside === '' ? '还没写下最坏情况。' : '这条不涉及出局风险。',
          action: downside === '' ? '写下最坏情况的具体样子，再回答扛不扛得住。' : '',
        };
      }
      return { level: 'green', why: '最坏结果在承受范围内，且有上限版本兜底。', action: '' };
    },
  },
  {
    id: 'reversibility',
    title: '可逆性',
    source: '第 2 / 3 条 · 把不可逆做成可逆',
    question: '这一步能不能撤销？',
    fields: [
      {
        key: 'reversibility',
        type: 'select',
        label: '这个决定的可逆程度',
        options: [
          { v: 'full', l: '完全可逆' },
          { v: 'partial', l: '部分可逆' },
          { v: 'no', l: '不可逆' },
          { v: 'na', l: '不涉及' },
        ],
      },
      {
        key: 'smallVersion',
        type: 'select',
        label: '有没有同构的小版本可以先试？',
        options: [
          { v: 'yes', l: '有' },
          { v: 'none', l: '没有' },
          { v: 'na', l: '不适用' },
        ],
      },
    ],
    evaluate(inputs) {
      const rev = val(inputs, 'reversibility');
      const small = val(inputs, 'smallVersion');
      if (rev === 'no' && small === 'none') {
        return {
          level: 'red',
          why: '这一步不可逆，又没有同构的小版本——你把全部筹码押在一次判断上。',
          action: '先造一个损失有上限的小版本（小额、短期、可撤销），用它替代原方案。',
        };
      }
      if (rev === 'no') {
        return {
          level: 'amber',
          why: '不可逆，但有小版本可替代，代价是时间和一次额外的决定。',
          action: '把大版本推迟到小版本验证通过之后，不要同时下两个注。',
        };
      }
      if (rev === 'partial' && small === 'none') {
        return {
          level: 'amber',
          why: '部分可逆，撤回的代价是显性的，而且没有小版本可以先试。',
          action: '先造一个小版本；没有小版本，就给这一步设一个明确的撤回条件。',
        };
      }
      if (rev === 'partial') {
        return { level: 'green', why: '部分可逆，但有小版本可先试。', action: '' };
      }
      if (rev === '') {
        return { level: 'amber', why: '还没判断可逆程度。', action: '判断这一步能不能撤销，以及有没有小版本可以先试。' };
      }
      return { level: 'green', why: '可逆，错了能撤。', action: '' };
    },
  },
  {
    id: 'information',
    title: '信息时序',
    source: '第 2 条 · 别人开口之前不要报价',
    question: '我是不是已经先开了口？',
    fields: [
      {
        key: 'bidState',
        type: 'select',
        label: '现在的信息位置',
        options: [
          { v: 'silent', l: '对方还没开口，数字在我这边' },
          { v: 'bid', l: '我已经先报价或先表态了' },
          { v: 'na', l: '不涉及谈判' },
        ],
      },
    ],
    evaluate(inputs) {
      const bid = val(inputs, 'bidState');
      if (bid === 'bid') {
        return {
          level: 'amber',
          why: '你先给了数字，等于替对方做了锚定；对方手里的信息比你多。',
          action: '下一次先要数字、排期、优先级。若必须先开口，只给框架：计价单位、包含项、分期、验收口径，不给价格。',
        };
      }
      if (bid === 'silent') {
        return { level: 'green', why: '对方还没开口，信息仍然在你这边。', action: '' };
      }
      if (bid === 'na') {
        return { level: 'green', why: '这条不涉及谈判时序。', action: '' };
      }
      return { level: 'amber', why: '还没确认自己是否已经先开了口。', action: '确认信息位置：谁还没说话？' };
    },
  },
  {
    id: 'halflife',
    title: '知识半衰期',
    source: '第 3 条 · 在答案变便宜之前动手',
    question: '等下去会不会等到优势过期？',
    fields: [
      { key: 'edgeTtlDays', type: 'number', label: '我手上信息的独占期（天）', hint: '估计即可' },
      { key: 'waitDays', type: 'number', label: '为拿到更多信息还要等（天）', hint: '估计即可' },
    ],
    evaluate(inputs) {
      const ttl = num(inputs, 'edgeTtlDays');
      const wait = num(inputs, 'waitDays');
      if (ttl === null || wait === null) {
        return {
          level: 'amber',
          why: '还没量化：你的优势还能保鲜多久，等下去要多久。',
          action: '估两个数：优势独占期、等待时长。等待时长超过独占期，就不能只等。',
        };
      }
      if (ttl < wait) {
        return {
          level: 'red',
          why: '等你等到优势过期：你手上的独家信息撑不到你拿到新信息的那一刻。',
          action: '要么现在就用（接受不完美），要么去换一个保鲜期更长的优势。不要两头等。',
        };
      }
      if (ttl < wait * 1.5) {
        return {
          level: 'amber',
          why: '优势保鲜期只比等待时长多一点点，缓冲很薄。',
          action: '把等待期的用途定死为验证，不是犹豫：到期就动。',
        };
      }
      return { level: 'green', why: '等待不会让你的优势过期。', action: '' };
    },
  },
  {
    id: 'premortem',
    title: '失败预演',
    source: '第 5 条 · 预演失败而不是预演成功',
    question: '一年后它为什么废掉？',
    fields: [
      {
        key: 'failReasons',
        type: 'list',
        label: '最可能的失败原因',
        itemLabel: '原因',
        addLabel: '加一条失败原因',
        itemFields: [
          { key: 'reason', type: 'text', label: '失败原因' },
          { key: 'signal', type: 'text', label: '现在就能查的信号' },
          {
            key: 'checked',
            type: 'select',
            label: '信号是否已查',
            options: [
              { v: 'yes', l: '已查' },
              { v: 'no', l: '未查' },
            ],
          },
        ],
      },
    ],
    evaluate(inputs, ctx) {
      const reasons = listVal(inputs, 'failReasons');
      if (reasons.length === 0) {
        if (ctx && ctx.answered === 0) {
          return {
            level: 'amber',
            why: '还没做失败预演——叙事免疫层会让坏消息进不来。',
            action: '写下 12 个月后这件事已经废掉的 3 个最可能原因，每条配一个现在就能查的信号。',
          };
        }
        return {
          level: 'red',
          why: '其他闸门都答了，唯独没做失败预演——这是最容易漏掉的一步。',
          action: '写下 12 个月后这件事已经废掉的 3 个最可能原因，每条配一个现在就能查的信号。',
        };
      }
      const missingSignal = reasons.filter((r) => !String(r.signal || '').trim()).length;
      if (missingSignal > 0) {
        return {
          level: 'amber',
          why: `有 ${reasons.length} 条失败原因，但其中 ${missingSignal} 条还没配上现在就能查的信号。`,
          action: '给每条原因配一个现在就能查证的信号。',
        };
      }
      const unchecked = reasons.filter((r) => r.checked !== 'yes').length;
      if (unchecked > 0) {
        return {
          level: 'amber',
          why: `信号还没查：${unchecked} 条原因的可查信号没有验证过。`,
          action: '本周内去查这些信号，查完标上。',
        };
      }
      return { level: 'green', why: '每条失败原因都配了信号，而且信号都查过了。', action: '' };
    },
  },
  {
    id: 'falsifier',
    title: '证伪句',
    source: '第 6 条 · 写下什么会证明我错',
    question: '什么证据会让我减少下注？',
    fields: [
      {
        key: 'falsifierSentence',
        type: 'text',
        label: '如果 X 在 T 之前没出现，我该减少 Y',
        placeholder: '例：如果 6 周内没有第二个客户愿意付费，我该砍掉这条产品线。',
      },
      { key: 'falsifierAction', type: 'text', label: '我现在要做的搜索动作', placeholder: '例：问 10 个目标客户' },
      { key: 'falsifierDeadline', type: 'text', label: '截止时间', placeholder: '例：2027-01-31' },
    ],
    evaluate(inputs, ctx) {
      const sentence = String(val(inputs, 'falsifierSentence') || '').trim();
      const action = String(val(inputs, 'falsifierAction') || '').trim();
      const deadline = String(val(inputs, 'falsifierDeadline') || '').trim();
      if (!sentence) {
        const fresh = ctx && ctx.answered === 0;
        return {
          level: fresh ? 'amber' : 'red',
          why: fresh
            ? '还没写证伪句——这个判断目前不会被推翻，因为它没被写成可以被推翻的形式。'
            : '其他闸门都答了，唯独没有可证伪句——这个判断不会被推翻，因为它没被写成可以被推翻的形式。',
          action: '写一句：如果 X 在 T 之前没有出现，我该减少 Y。',
        };
      }
      if (!action) {
        return {
          level: 'amber',
          why: '有证伪句，但没配搜索动作，证伪就永远不会被执行。',
          action: '给它配一个具体的搜索动作：问谁、看哪个数、试哪个小动作。',
        };
      }
      if (!deadline) {
        return {
          level: 'amber',
          why: '证伪句没有截止时间，会一直往后拖。',
          action: '给它一个截止日。',
        };
      }
      return { level: 'green', why: '证伪句、搜索动作、截止时间都齐了。', action: '' };
    },
  },
  {
    id: 'peers',
    title: '他人失败归因',
    source: '第 8 条 · 把别人的失败当数据',
    question: '别人踩过的坑，我会踩吗？',
    fields: [
      {
        key: 'peerFailures',
        type: 'list',
        label: '同类失败案例',
        itemLabel: '案例',
        addLabel: '加一个失败案例',
        itemFields: [
          { key: 'case', type: 'text', label: '案例' },
          {
            key: 'transfer',
            type: 'select',
            label: '失败原因会不会迁移到我',
            options: [
              { v: 'migrate', l: '会迁移' },
              { v: 'no', l: '不会迁移' },
            ],
          },
          {
            key: 'alsoMe',
            type: 'select',
            label: '这也是我的弱点吗',
            options: [
              { v: 'yes', l: '是' },
              { v: 'no', l: '不是' },
            ],
          },
        ],
      },
    ],
    evaluate(inputs) {
      const peers = listVal(inputs, 'peerFailures');
      if (peers.length < 3) {
        return {
          level: 'amber',
          why: `同类失败样本只有 ${peers.length} 个，归因还没有底。`,
          action: '再找 2 个做砸的同类案例，逐条标注失败原因是否可迁移。',
        };
      }
      const fatal = peers.filter((p) => p.transfer === 'migrate' && p.alsoMe === 'yes');
      if (fatal.length > 0) {
        return {
          level: 'red',
          why: '有失败原因可迁移，而且它也是你的弱点——别人替你踩过的坑，你会再踩一次。',
          action: '针对这条原因加一道防线（合同条款、退出机制、检查清单），再决定要不要上。',
        };
      }
      return {
        level: 'green',
        why: '别人的失败原因不迁移——这是别人替你做完了试错。',
        action: '把他们的约束条件抄进你的方案。',
      };
    },
  },
  {
    id: 'mismatch',
    title: '错配配置',
    source: '第 9 条 · 在别人最强的维度退一步',
    question: '我是不是正打在对手最强的地方？',
    fields: [
      {
        key: 'onStrongest',
        type: 'select',
        label: '与对手强项的重合度',
        options: [
          { v: 'no', l: '否，重合很低' },
          { v: 'part', l: '部分重合' },
          { v: 'yes', l: '是，正面对撞' },
        ],
      },
    ],
    evaluate(inputs) {
      const v = val(inputs, 'onStrongest');
      if (v === 'yes') {
        return {
          level: 'red',
          why: '你正打在对手最强的地方——这是局部最优陷阱，也是价格战的起点。',
          action: '退一步：找对手不擅长、但需求真实且服务粗糙的缝隙；或者承认这是价格战，重新算账。',
        };
      }
      if (v === 'part') {
        return {
          level: 'amber',
          why: '部分打在对手最强的维度上。',
          action: '把重合部分改成对手不愿跟进的形态：价格、服务、渠道或速度。',
        };
      }
      if (v === 'no') {
        return { level: 'green', why: '没有正面对撞对手的强项。', action: '' };
      }
      return { level: 'amber', why: '还没判断与对手强项的重合度。', action: '对照最强对手，列出重合的那一项。' };
    },
  },
  {
    id: 'reciprocity',
    title: '互惠预付',
    source: '第 7 条 · 先让对方欠你一次小的',
    question: '我要开口求人吗？',
    fields: [
      {
        key: 'requestCost',
        type: 'select',
        label: '这次开口的成本',
        options: [
          { v: 'low', l: '低' },
          { v: 'med', l: '中' },
          { v: 'high', l: '高，需要对方点头' },
          { v: 'na', l: '不涉及' },
        ],
      },
      {
        key: 'prePaid',
        type: 'select',
        label: '我有没有先给对方点什么',
        options: [
          { v: 'yes', l: '已经预付过' },
          { v: 'no', l: '还没有' },
          { v: 'na', l: '不涉及' },
        ],
      },
    ],
    evaluate(inputs) {
      const cost = val(inputs, 'requestCost');
      const paid = val(inputs, 'prePaid');
      if (cost === 'high' && paid === 'no') {
        return {
          level: 'amber',
          why: '这次要开口求人，但还没给对方任何东西，启动成本全在你这边。',
          action: '先送一份对方一定用得上的东西：整理好的资料、一次引荐、一段有用信息，然后再开口。',
        };
      }
      if (cost === 'med' && paid === 'no') {
        return {
          level: 'amber',
          why: '中等成本的请求，对方没有理由优先回应你。',
          action: '用「我先做了一半」的提法，把对方的启动成本降到接近零。',
        };
      }
      if (cost === '' || paid === '') {
        return { level: 'amber', why: '还没评估这次请求的成本与预付情况。', action: '想清楚这次要不要开口，以及先给什么。' };
      }
      return { level: 'green', why: '请求成本可控，或者你已经预付过。', action: '' };
    },
  },
  {
    id: 'exploration',
    title: '探索余量',
    source: '第 10 条 · 留出无聊与冗余',
    question: '这件事会不会把探索时间挤光？',
    fields: [
      {
        key: 'exploreRoom',
        type: 'select',
        label: '这段时间的探索余量',
        options: [
          { v: 'kept', l: '还留着' },
          { v: 'crowded', l: '会被这次决策挤掉' },
          { v: 'na', l: '不涉及' },
        ],
      },
    ],
    evaluate(inputs) {
      const v = val(inputs, 'exploreRoom');
      if (v === 'crowded') {
        return {
          level: 'amber',
          why: '这次决策会把探索时间挤干净——意外组合几乎都来自无计划的暴露。',
          action: '为这段决策留一段不排期的时间，不安排任何有用的事。',
        };
      }
      if (v === 'kept') {
        return { level: 'green', why: '探索余量还在。', action: '' };
      }
      if (v === 'na') {
        return { level: 'green', why: '这条不涉及时间分配。', action: '' };
      }
      return { level: 'amber', why: '还没算时间账。', action: '算一下这段时间还剩多少不排期的空白。' };
    },
  },
  {
    id: 'asymmetry',
    title: '不对称性',
    source: '防偏误闸门 · 更高的上限，还是更低下限',
    question: '我买到的是上限还是下限？',
    fields: [
      {
        key: 'upside',
        type: 'select',
        label: '这个决定改变的是哪一端',
        options: [
          { v: 'up', l: '买到的是更高上限' },
          { v: 'both', l: '上限和下限都变了' },
          { v: 'down', l: '只有更低下限' },
          { v: 'neither', l: '都不是' },
        ],
      },
    ],
    evaluate(inputs) {
      const v = val(inputs, 'upside');
      if (v === 'down') {
        return {
          level: 'red',
          why: '你只买到了更低下限，没有上限——这是赌博，不是优势。',
          action: '换一个能改变上限的方案：可扩张、可复用、有人付费；或者把下限抬起来。',
        };
      }
      if (v === 'neither') {
        return {
          level: 'amber',
          why: '既没有更高上限，也没抬高下限，这个决定不产生不对称。',
          action: '说清楚：这个决定到底改变了结果的哪一端？说不清就换一个。',
        };
      }
      if (v === 'up' || v === 'both') {
        return { level: 'green', why: '买到了上限，或两端同时改善。', action: '' };
      }
      return { level: 'amber', why: '还没判断这个决定买的是上限还是下限。', action: '问一句：结果变好时我能拿到多少，变差时我赔多少？' };
    },
  },
  {
    id: 'constraintGap',
    title: '约束缺口',
    source: '防偏误闸门 · 别人不做，是有原因的',
    question: '我缺了哪条约束条件？',
    fields: [
      {
        key: 'missingConstraint',
        type: 'textarea',
        label: '99% 的人不做的那件事，缺的是什么约束？我这条缺哪条？',
        placeholder: '例：他们缺的是客户名单或资质，我缺的是现金流缓冲。',
      },
    ],
    evaluate(inputs) {
      const v = String(val(inputs, 'missingConstraint') || '').trim();
      if (!v) {
        return {
          level: 'amber',
          why: '还没识别约束条件——「别人都不做」有时是因为他们缺一条你缺的条件，反过来也一样。',
          action: '写下：多数人不做的那件事缺的是什么约束？我这条缺哪条？',
        };
      }
      return { level: 'green', why: '约束缺口已经写下来了。', action: '' };
    },
  },
  {
    id: 'feedback',
    title: '反馈周期',
    source: '防偏误闸门 · 真优势第一次看起来很普通',
    question: '三个月内我能知道自己错没错吗？',
    fields: [
      {
        key: 'feedback90',
        type: 'select',
        label: '90 天内能不能拿到有效反馈',
        options: [
          { v: 'yes', l: '能' },
          { v: 'no', l: '不能' },
        ],
      },
    ],
    evaluate(inputs) {
      const v = val(inputs, 'feedback90');
      if (v === 'no') {
        return {
          level: 'amber',
          why: '90 天内拿不到反馈，你无法知道自己错没错。',
          action: '把大决定换成 90 天内能给你反馈的小版本先试。',
        };
      }
      if (v === 'yes') {
        return { level: 'green', why: '三个月内有反馈信号，这条能自我纠错。', action: '' };
      }
      return { level: 'amber', why: '还没确认反馈周期。', action: '写下：三个月后你会看到什么，才算这个决定对。' };
    },
  },
  {
    id: 'stage',
    title: '阶段定位',
    source: '成本维度 · 事件进展到哪一步',
    question: '这件事现在走到哪一步了？',
    fields: [
      {
        key: 'stage',
        type: 'select',
        label: '当前阶段',
        options: [
          { v: 'plan', l: '计划 / 预估（还没动手花钱）' },
          { v: 'early', l: '执行初期' },
          { v: 'mid', l: '中期' },
          { v: 'late', l: '后期' },
          { v: 'final', l: '最终决策阶段' },
        ],
      },
      {
        key: 'stageDiscipline',
        type: 'select',
        label: '这一阶段有没有事先定好的复核点和退出条件',
        options: [
          { v: 'yes', l: '两个都有' },
          { v: 'partial', l: '有复核点，没有退出条件' },
          { v: 'no', l: '都没有' },
          { v: 'na', l: '还没进入执行' },
        ],
      },
      {
        key: 'lateBehaviour',
        type: 'select',
        label: '（后期适用）现在是在收尾，还是还在加注',
        options: [
          { v: 'wrap', l: '在收尾' },
          { v: 'add', l: '还在加注' },
          { v: 'na', l: '不适用' },
        ],
      },
    ],
    evaluate(inputs) {
      const stage = val(inputs, 'stage');
      const discipline = val(inputs, 'stageDiscipline');
      const late = val(inputs, 'lateBehaviour');
      const sunk = num(inputs, 'sunk');
      if (stage === '') {
        return { level: 'amber', why: '还没标阶段——不标阶段，成本就解读不出来。', action: '先选当前阶段，再往下看「沉没成本与剩余收益」。' };
      }
      if (stage === 'plan' && sunk !== null && sunk > 0) {
        return {
          level: 'red',
          why: '还在计划 / 预估阶段就已经产生了沉没成本——本该零成本的阶段，你已经开始为它找理由。',
          action: '退回计划阶段重新评估方向。已经花掉的算学费，不要算进下一次决策的账。',
        };
      }
      if (stage === 'mid' && discipline === 'no') {
        return {
          level: 'red',
          why: '到了中期还没有任何复核点或退出条件——最危险的位置就是没有 kill criteria 的中期。',
          action: '现在定一个可查证的复核点和一个退出条件，哪怕它只是一个日期。',
        };
      }
      if (stage === 'late' && late === 'add') {
        return {
          level: 'red',
          why: '后期还在加注：沉没成本已经最大，这时候加注通常是在为已花的钱找理由，不是为结果。',
          action: '停加注，只算「剩余还能拿到多少 vs 还要再花多少」。',
        };
      }
      if (stage === 'final' && discipline !== 'yes') {
        return {
          level: 'amber',
          why: '到了最终决策关口，事先定好的退出条件却不是明确的——现在的标准会跟着沉没成本走。',
          action: '用当初定好的标准来判断；如果当初没定，现在先定一条，再决定。',
        };
      }
      if (discipline === 'no' || discipline === 'partial') {
        return {
          level: 'amber',
          why: '这一阶段没有完整的复核点与退出条件。',
          action: '补一个可查证的复核点和一个退出条件。',
        };
      }
      return { level: 'green', why: '阶段清楚，而且这一阶段该有的复核点与退出条件都在。', action: '' };
    },
  },
  {
    id: 'costReturn',
    title: '沉没成本与剩余收益',
    source: '成本维度 · 已经花掉的 vs 还能拿到的',
    question: '已经花掉的，和还能拿到的，是什么关系？',
    fields: [
      {
        key: 'costUnit',
        type: 'text',
        label: '成本单位（下面三个数用同一个单位即可）',
        placeholder: '例：万元 / 人天 / 投入的小时',
      },
      { key: 'sunk', type: 'number', label: '已经投入的成本' },
      { key: 'remainingReturn', type: 'number', label: '剩余还能争取到的收益' },
      { key: 'furtherCost', type: 'number', label: '继续做完还需要投入' },
    ],
    evaluate(inputs) {
      const sunk = num(inputs, 'sunk');
      const remaining = num(inputs, 'remainingReturn');
      const further = num(inputs, 'furtherCost');
      if (sunk === null || remaining === null || further === null) {
        return {
          level: 'amber',
          why: '还没算这笔账：三个数（已投入 / 还能争取 / 还需投入）先估出来。',
          action: '用同一个单位把三个数填上。量级关系比绝对值重要。',
        };
      }
      if (remaining < sunk) {
        return {
          level: 'red',
          why: '还能拿到的已经小于已经花掉的——此时的坚持是在为沉没成本买单，不是在为结果。',
          action: '把「还能拿到多少」和「还要再花多少」并排写出来；数字不利就止损，或把范围砍到还能赚回来的规模。',
        };
      }
      if (further > remaining) {
        return {
          level: 'red',
          why: '继续做完要花的，比能拿到的还多——做完也是亏的。',
          action: '要么缩小范围让「还需投入」降下来，要么就此收手。',
        };
      }
      if (remaining < sunk * 2) {
        return {
          level: 'amber',
          why: '还能争取的不足已投入的两倍，风险敞口仍然偏向已经花掉的那部分。',
          action: '确认「还能争取」是上限估计而不是乐观估计，并把最坏情形写下来。',
        };
      }
      return { level: 'green', why: '投入和回报的量级还匹配，账是算得过来的。', action: '' };
    },
  },
  {
    id: 'lockIn',
    title: '退出成本与锁死',
    source: '成本维度 · 你走得掉吗',
    question: '我走得掉吗？',
    fields: [
      { key: 'exitCost', type: 'number', label: '退出或转向要付出的代价（同一单位）' },
      {
        key: 'directionOk',
        type: 'select',
        label: '方向判断',
        options: [
          { v: 'yes', l: '还成立' },
          { v: 'unsure', l: '已经存疑' },
          { v: 'no', l: '明显不对' },
        ],
      },
    ],
    evaluate(inputs) {
      const exit = num(inputs, 'exitCost');
      const sunk = num(inputs, 'sunk');
      const direction = val(inputs, 'directionOk');
      if (exit === null || sunk === null) {
        return {
          level: 'amber',
          why: '还没估退出代价——「走不掉」是成本里最贵的部分。',
          action: '估一下退出或转向要付出多少：违约金、已排期投入、机会成本都可以算。',
        };
      }
      if (direction === 'no' && exit >= sunk * 0.5) {
        return {
          level: 'red',
          why: '方向明显不对，退出代价却接近已投入——这不叫坚持，这叫被绑架。',
          action: '把退出代价摊到每一天：每天烧多少、还烧几天；再决定砍规模还是止损。',
        };
      }
      if (direction !== 'yes' && exit >= sunk) {
        return {
          level: 'red',
          why: '退出代价不低于已投入，方向存疑也走不掉——你已经被成本锁死了。',
          action: '先解锁再判断：缩小范围、找人接手，或写出一个把损失封顶的退出方案。',
        };
      }
      if (direction === 'no') {
        return {
          level: 'amber',
          why: '方向已经明显不对，但退出代价还不高——现在止损是最便宜的时刻。',
          action: '趁还走得动做减法：砍范围、砍时间、砍功能，保住核心结果。',
        };
      }
      if (direction === 'unsure') {
        return {
          level: 'amber',
          why: '方向存疑，退出代价还不至于锁死你——还有选择余地。',
          action: '用可查证的信号定一个判断日期，别让「存疑」变成默认继续。',
        };
      }
      if (exit < sunk * 0.5) {
        return { level: 'green', why: '说走就能走：成本没有锁住你，所以「继续」是选择，不是惯性。', action: '' };
      }
      return { level: 'green', why: '方向还成立，退出代价也在可承受范围内。', action: '' };
    },
  },
  {
    id: 'pause',
    title: '暂停、降速与休息',
    source: '成本维度 · 停下来歇一歇',
    question: '停下来歇一歇，会不会更好？',
    fields: [
      {
        key: 'pauseOption',
        type: 'select',
        label: '有没有可执行的暂停选项（暂停 / 降速 / 缩小范围 / 延期 / 拆批次）',
        options: [
          { v: 'yes', l: '有' },
          { v: 'hard', l: '勉强有' },
          { v: 'no', l: '没有' },
        ],
      },
      { key: 'pauseCost', type: 'number', label: '暂停的代价（同一单位）' },
      { key: 'continueLoss', type: 'number', label: '按现在的方向继续，预期会额外损失多少' },
      {
        key: 'restValue',
        type: 'select',
        label: '休息能带来什么（判断力 / 新信息 / 新组合）',
        options: [
          { v: 'yes', l: '能' },
          { v: 'unsure', l: '不确定' },
          { v: 'no', l: '不能' },
        ],
      },
    ],
    evaluate(inputs) {
      const option = val(inputs, 'pauseOption');
      const pauseCost = num(inputs, 'pauseCost');
      const loss = num(inputs, 'continueLoss');
      const rest = val(inputs, 'restValue');
      if (option === 'no') {
        return {
          level: 'red',
          why: '现在的处境里「停」不是选项——只有全速继续或全盘放弃，这是最糟的位置。',
          action: '人为造一个暂停点：把范围切小、分批交付，或约定一个复核日期，让「停」变成一个真实选项。',
        };
      }
      if (pauseCost === null || loss === null) {
        return {
          level: 'amber',
          why: '还没算「继续 vs 暂停」这笔账。',
          action: '估两个数：停下来的代价，和继续下去预期会多亏多少。',
        };
      }
      if (loss > pauseCost) {
        return {
          level: 'green',
          why: '继续的预期损失已经大于暂停的代价——歇一歇是更便宜的选择，不是认输。',
          action: '按暂停方案执行——歇一歇不是认输，是更便宜的选择；把停下来的日期写进台账。',
        };
      }
      if (rest === 'yes') {
        return {
          level: 'green',
          why: '停不划算，但休息能换回判断力或带来新组合——留白本身就是收益。',
          action: '安排一段不排期的时间；不要用「高价值课程」把它填满。',
        };
      }
      if (option === 'hard') {
        return {
          level: 'amber',
          why: '暂停选项勉强存在，等于没有——真到要停的时候多半停不下来。',
          action: '把暂停做成一个具体动作：谁做、什么时间、停哪一部分。',
        };
      }
      return {
        level: 'amber',
        why: '休息带不来新东西，继续也不算更亏——那至少别把判断力耗光。',
        action: '留一段不排期的时间，不安排任何有用的事。',
      };
    },
  },
];

/**
 * 阶段 × 成本 × 走向影响：给「阶段定位」和四道成本闸门做参照用的对照表。
 * 它不参与判定，只负责把「走到哪一步」翻译成「这个阶段的成本会怎么推着事情走」。
 */
export const STAGE_COST_MAP = [
  {
    id: 'plan',
    stage: '计划 / 预估',
    cost: '现金成本低，时间与注意力成本高',
    effect: '沉没成本还没形成，是唯一改方向不痛的时候',
    watch: '方向是否还需要重新评估；别在计划阶段就开始花钱',
  },
  {
    id: 'early',
    stage: '执行初期',
    cost: '现金开始发生，切换成本仍然低',
    effect: '越早停越便宜，「再看看」是这个阶段最贵的选择',
    watch: '第一批可查证信号有没有出现',
  },
  {
    id: 'mid',
    stage: '中期',
    cost: '沉没成本开始主导判断，退出代价快速上升',
    effect: '没有复核点的中期最危险：投入变大，判断却开始替投入说话',
    watch: '当初定下的 kill criteria 是否仍然有效',
  },
  {
    id: 'late',
    stage: '后期',
    cost: '沉没成本最大，退出代价最高',
    effect: '后期加注几乎都是在为沉没成本找理由，而不是为结果',
    watch: '剩余还能拿到多少 vs 还要再花多少',
  },
  {
    id: 'final',
    stage: '最终决策阶段',
    cost: '成本几乎全是沉没的，账面只反映「已经花了多少」',
    effect: '现在的判断标准会跟着沉没成本走，除非标准是事先定好的',
    watch: '事先定好的退出条件是否已经触发',
  },
];

export const GATE_BY_ID = Object.fromEntries(GATES.map((g) => [g.id, g]));

/** 统计已作答字段数，用于区分「未开始」和「全部答完但有黄灯」。 */
export function countAnswered(inputs) {
  let n = 0;
  for (const gate of GATES) {
    for (const field of gate.fields) {
      if (filled(inputs, field.key)) n += 1;
    }
  }
  return n;
}

/**
 * 对一组作答做完整判定。
 * @param {Record<string, unknown>} inputs
 */
export function evaluate(inputs) {
  const answered = countAnswered(inputs);
  const ctx = { answered };
  const gates = GATES.map((gate) => {
    const result = gate.evaluate(inputs || {}, ctx);
    return {
      id: gate.id,
      title: gate.title,
      source: gate.source,
      question: gate.question,
      level: result.level,
      why: result.why,
      action: result.action || '',
    };
  });

  const red = gates.filter((g) => g.level === 'red').length;
  const amber = gates.filter((g) => g.level === 'amber').length;
  const green = gates.filter((g) => g.level === 'green').length;

  let verdict = 'green';
  if (answered === 0) verdict = 'incomplete';
  else if (red > 0) verdict = 'red';
  else if (amber > 0) verdict = 'amber';

  const actions = gates
    .filter((g) => g.level === 'red' || g.level === 'amber')
    .sort((a, b) => (a.level === b.level ? 0 : a.level === 'red' ? -1 : 1))
    .map((g) => ({ gateId: g.id, title: g.title, level: g.level, action: g.action }));

  return {
    verdict,
    verdictLabel: VERDICTS[verdict].label,
    headline: VERDICTS[verdict].headline,
    counts: { red, amber, green, answered, total: GATES.length },
    gates,
    actions,
  };
}

/**
 * 事后校准：闸门自己也会被证伪。
 * 对每道闸门，比较「判红之后确实失败」与「判绿却失败」的差值。
 */
export function computeCalibration(decisions) {
  const list = Array.isArray(decisions) ? decisions : [];
  const closed = list.filter(
    (d) => d && d.outcome && (d.outcome.result === 'success' || d.outcome.result === 'partial' || d.outcome.result === 'fail'),
  );
  const isFail = (d) => d.outcome.result === 'fail';

  const perGate = new Map();
  for (const d of closed) {
    const gates = (d.snapshot && Array.isArray(d.snapshot.gates)) ? d.snapshot.gates : [];
    for (const g of gates) {
      if (!g || !g.id) continue;
      if (!perGate.has(g.id)) {
        perGate.set(g.id, {
          id: g.id,
          title: g.title || g.id,
          source: g.source || '',
          red: { n: 0, fail: 0 },
          amber: { n: 0, fail: 0 },
          green: { n: 0, fail: 0 },
        });
      }
      const slot = perGate.get(g.id)[g.level] || perGate.get(g.id).amber;
      slot.n += 1;
      if (isFail(d)) slot.fail += 1;
    }
  }

  const gates = [...perGate.values()].map((s) => {
    const redRate = s.red.n ? s.red.fail / s.red.n : null;
    const greenMissRate = s.green.n ? s.green.fail / s.green.n : null;
    let lift = null;
    if (redRate !== null && greenMissRate !== null) lift = redRate - greenMissRate;
    else if (redRate !== null) lift = redRate;
    return {
      ...s,
      samples: s.red.n + s.amber.n + s.green.n,
      redRate,
      greenMissRate,
      lift,
    };
  });
  gates.sort((a, b) => {
    const av = a.lift === null ? -2 : a.lift;
    const bv = b.lift === null ? -2 : b.lift;
    if (bv !== av) return bv - av;
    return b.samples - a.samples;
  });

  const verdictBuckets = { red: { n: 0, fail: 0 }, amber: { n: 0, fail: 0 }, green: { n: 0, fail: 0 } };
  for (const d of closed) {
    const v = (d.snapshot && d.snapshot.verdict) || 'amber';
    const bucket = verdictBuckets[v] || verdictBuckets.amber;
    bucket.n += 1;
    if (isFail(d)) bucket.fail += 1;
  }

  return {
    n: closed.length,
    pending: list.length - closed.length,
    verdictBuckets,
    gates,
  };
}

/** 导出预判报告（Markdown）。 */
export function buildReport(decision, evaluationResult) {
  const ev = evaluationResult || evaluate(decision.inputs);
  const d = decision || {};
  const lines = [];
  lines.push(`# 预判：${d.title || '未命名决策'}`);
  lines.push('');
  lines.push(`- 类别：${d.category || '未分类'}`);
  lines.push(`- 判定：${ev.verdictLabel}（红灯 ${ev.counts.red} · 黄灯 ${ev.counts.amber} · 绿灯 ${ev.counts.green}）`);
  lines.push(`- 结论：${ev.headline}`);
  lines.push(`- 更新时间：${d.updatedAt || ''}`);
  lines.push('');
  lines.push('## 闸门结果');
  for (const gate of ev.gates) {
    lines.push('');
    lines.push(`### ${gate.title}　[${gate.level === 'red' ? '红灯' : gate.level === 'amber' ? '黄灯' : '绿灯'}]`);
    lines.push(`- 来源：${gate.source}`);
    lines.push(`- 判断：${gate.why}`);
    if (gate.action) lines.push(`- 动作：${gate.action}`);
  }
  lines.push('');
  lines.push('## 现在该做的事');
  if (ev.actions.length === 0) {
    lines.push('- 没有需要修的红灯或黄灯。保持复检节奏即可。');
  } else {
    ev.actions.forEach((a, i) => {
      lines.push(`${i + 1}. **[${a.level === 'red' ? '红灯' : '黄灯'}] ${a.title}**：${a.action}`);
    });
  }
  const f = d.inputs || {};
  if (f.falsifierSentence) {
    lines.push('');
    lines.push('## 证伪句');
    lines.push(`- ${f.falsifierSentence}`);
    if (f.falsifierAction) lines.push(`- 搜索动作：${f.falsifierAction}`);
    if (f.falsifierDeadline) lines.push(`- 截止时间：${f.falsifierDeadline}`);
  }
  if (d.outcome && d.outcome.result) {
    const label = { success: '按预期', partial: '部分达成', fail: '失败', pending: '仍进行中' }[d.outcome.result] || d.outcome.result;
    lines.push('');
    lines.push('## 事后校准');
    lines.push(`- 实际结果：${label}`);
    if (d.outcome.notes) lines.push(`- 备注：${d.outcome.notes}`);
  }
  lines.push('');
  return lines.join('\n');
}

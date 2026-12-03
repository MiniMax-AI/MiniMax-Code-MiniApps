export const TABLE_FIELDS = {
  stores: {
    label: '门店表',
    required: ['name'],
    fields: {
      storeId: { label: '门店 ID', aliases: ['门店id', '门店编号', '门店代码', 'storeid', 'id', '门店标识', '编号'] },
      name: { label: '门店名称', aliases: ['门店名称', '门店名', '店名', 'storename', 'name', '门店'] },
      owner: { label: '归属老板', aliases: ['归属老板', '老板', '门店老板', '负责人', 'owner', 'owneraccount', '归属人'] },
      partners: { label: '合伙人', aliases: ['合伙人', '合伙人列表', '合伙人账号', 'partners', 'partnerids', '合伙账号'] },
      memberCount: { label: '成员数', aliases: ['成员数', '成员人数', '成员数量', '成员总数', 'membercount', '人数', '门店成员数'] },
      status: { label: '归属状态', aliases: ['状态', '归属状态', '归属情况', 'status', '是否归属'] }
    }
  },
  members: {
    label: '成员关系表',
    required: ['storeName', 'account'],
    fields: {
      storeId: { label: '门店 ID', aliases: ['门店id', '门店编号', 'storeid', '门店代码'] },
      storeName: { label: '门店名称', aliases: ['门店名称', '门店名', '店名', 'storename', '门店'] },
      account: { label: '账号', aliases: ['账号', '登录账号', '用户名', '帐号', 'account', 'username', '成员账号', '账号名'] },
      displayName: { label: '姓名', aliases: ['姓名', '成员姓名', '员工姓名', '昵称', 'displayname', 'name'] },
      relation: { label: '关系', aliases: ['关系', '关系类型', '成员关系', '身份', '角色', 'relation', '职务', '门店角色'] },
      isHome: { label: '是否归属', aliases: ['是否归属', '归属', '是否归属门店', '归属门店', 'ishome', '归属标识'] }
    }
  },
  identities: {
    label: '经营身份表',
    required: ['account'],
    fields: {
      account: { label: '账号', aliases: ['账号', '登录账号', '用户名', '帐号', 'account', 'username'] },
      displayName: { label: '姓名', aliases: ['姓名', '昵称', 'displayname', 'name', '员工姓名'] },
      identity: { label: '经营身份', aliases: ['身份', '经营身份', '角色', 'identity', 'role', '职务', '身份类型'] },
      ownedStores: { label: '名下门店', aliases: ['名下门店', '名下店', '名下', 'ownedstores', '所属门店', '管理门店'] },
      partnerStores: { label: '参与门店', aliases: ['参与门店', '参与店', '参与', 'partnerstores', '合作门店', '合伙门店'] },
      homeStore: { label: '归属门店', aliases: ['归属门店', '归属店', '所在门店', 'homesotre', '当前门店', '所属店'] }
    }
  },
  publications: {
    label: '商品发布记录',
    required: ['scope'],
    fields: {
      time: { label: '发布时间', aliases: ['发布时间', '操作时间', '时间', 'time', 'publishedat', '日期'] },
      operator: { label: '操作人', aliases: ['操作人', '发布人', '执行人', 'operator', '发布人账号', '经手人'] },
      scope: { label: '发布范围', aliases: ['发布范围', '发布方式', '下发范围', '范围', 'scope', '下发方式'] },
      target: { label: '发布目标', aliases: ['发布目标', '目标', '对象', 'target', '目标门店', '目标账号', '门店账号', '发布对象'] },
      itemCount: { label: '商品条数', aliases: ['商品条数', '商品数', '模板条数', '条数', 'itemcount', '商品数量', '商品模板条数'] },
      synced: { label: '已同步账号数', aliases: ['已同步账号数', '同步账号数', '命中账号数', '下发账号数', 'syncedaccounts', '同步账号', '实际同步数'] },
      draftCount: { label: '草稿条数', aliases: ['草稿条数', '草稿商品数', 'draftcount', '草稿数量'] },
      publishedCount: { label: '已发布条数', aliases: ['已发布条数', '已发布商品数', 'publishedcount', '发布条数'] },
      status: { label: '状态', aliases: ['状态', '发布状态', 'status', '结果'] }
    }
  }
};

export function normalizeHeader(text) {
  return String(text === null || text === undefined ? '' : text)
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/[()（）\[\]【】:：,，.。\-_/\\|]/g, '')
    .toLowerCase();
}

function scoreHeader(header, aliases) {
  const normalized = normalizeHeader(header);
  if (!normalized) return 0;
  let best = 0;
  for (const alias of aliases) {
    const key = normalizeHeader(alias);
    if (!key) continue;
    if (normalized === key) return 100;
    if (normalized.includes(key) && key.length >= 2) best = Math.max(best, 70 - (normalized.length - key.length));
    else if (key.includes(normalized) && normalized.length >= 2) best = Math.max(best, 55 - (key.length - normalized.length));
  }
  return best;
}

export function detectMapping(table, columns) {
  const spec = TABLE_FIELDS[table];
  const mapping = {};
  const used = new Set();
  const candidates = [];
  for (const [field, meta] of Object.entries(spec.fields)) {
    for (const column of columns) {
      const score = scoreHeader(column, meta.aliases);
      if (score > 0) candidates.push({ field, column, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  for (const candidate of candidates) {
    if (mapping[candidate.field] || used.has(candidate.column)) continue;
    mapping[candidate.field] = candidate.column;
    used.add(candidate.column);
  }
  return mapping;
}

export function splitMulti(value) {
  return String(value === null || value === undefined ? '' : value)
    .split(/[\/;；|,，、\n]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

export function toNumber(value) {
  const text = String(value === null || value === undefined ? '' : value).trim();
  if (!text) return null;
  const cleaned = text.replace(/[,，\s]/g, '');
  const match = cleaned.match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

export function cellValue(row, mapping, field) {
  const column = mapping[field];
  if (!column) return '';
  const index = mapping.__index && mapping.__index[column];
  if (index === undefined || index === null || index < 0) return '';
  const raw = row[index];
  return raw === null || raw === undefined ? '' : String(raw).trim();
}

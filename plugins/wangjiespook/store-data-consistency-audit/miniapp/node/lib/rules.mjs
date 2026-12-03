import { splitMulti, toNumber } from './mapping.mjs';

export const CATEGORIES = {
  duplicate_store: { label: '重复门店', order: 1 },
  zero_member: { label: '有关联却显示零成员', order: 2 },
  role_conflict: { label: '角色冲突', order: 3 },
  filter_empty: { label: '筛选无结果', order: 4 },
  publish_scope: { label: '发布范围不一致', order: 5 }
};

export const SEVERITIES = {
  high: { label: '高', order: 1 },
  medium: { label: '中', order: 2 },
  low: { label: '低', order: 3 }
};

function nfkc(value) {
  return String(value === null || value === undefined ? '' : value).normalize('NFKC').trim();
}

export function storeKey(value) {
  return nfkc(value).replace(/\s+/g, '').toUpperCase();
}

export function looseStoreKey(value) {
  return storeKey(value).replace(/(门店|分店|店)$/, '');
}

export function accountKey(value) {
  return nfkc(value).replace(/\s+/g, '').toLowerCase();
}

export function classifyRelation(value) {
  const text = nfkc(value);
  if (!text) return null;
  if (text.indexOf('管理员') >= 0) return 'admin';
  if (text.indexOf('老板') >= 0) return 'owner';
  if (text.indexOf('合伙') >= 0 || text.indexOf('参与') >= 0) return 'partner';
  if (text.indexOf('店长') >= 0 || text.indexOf('归属') >= 0 || text.indexOf('员工') >= 0) return 'manager';
  return null;
}

export const ROLE_LABEL = {
  owner: '老板（名下门店）',
  partner: '合伙人（参与门店）',
  manager: '店长（归属门店）',
  admin: '管理员'
};

function truthy(value) {
  const text = nfkc(value).toLowerCase();
  if (!text) return null;
  if (['是', 'y', 'yes', 'true', '1', '归属', '归属门店'].indexOf(text) >= 0) return true;
  if (['否', 'n', 'no', 'false', '0', '不归属'].indexOf(text) >= 0) return false;
  return null;
}

function rowText(row, columns) {
  return columns.map(function (column, index) {
    const cell = row[index];
    return nfkc(cell);
  }).join(' | ');
}

function buildModel(tables) {
  const stores = [];
  const members = [];
  const identities = [];
  const publications = [];

  function push(list, table, row, columns) {
    list.push({ index: list.length, table, row, columns, text: rowText(row, columns) });
  }

  const storeTable = tables.stores;
  if (storeTable && storeTable.rows) {
    storeTable.rows.forEach(function (row) {
      const map = storeTable.mapping || {};
      const get = function (field) {
        const column = map[field];
        if (!column) return '';
        const index = storeTable.columns.indexOf(column);
        if (index < 0) return '';
        return nfkc(row[index]);
      };
      const record = {
        index: stores.length,
        row: row,
        columns: storeTable.columns,
        storeId: get('storeId'),
        name: get('name'),
        owner: get('owner'),
        partners: splitMulti(get('partners')),
        memberCount: toNumber(get('memberCount')),
        memberCountRaw: get('memberCount'),
        status: get('status')
      };
      record.text = rowText(row, storeTable.columns);
      stores.push(record);
    });
  }

  const memberTable = tables.members;
  if (memberTable && memberTable.rows) {
    memberTable.rows.forEach(function (row) {
      const map = memberTable.mapping || {};
      const get = function (field) {
        const column = map[field];
        if (!column) return '';
        const index = memberTable.columns.indexOf(column);
        if (index < 0) return '';
        return nfkc(row[index]);
      };
      const record = {
        index: members.length,
        row: row,
        columns: memberTable.columns,
        storeId: get('storeId'),
        storeName: get('storeName'),
        account: get('account'),
        displayName: get('displayName'),
        relation: get('relation'),
        role: classifyRelation(get('relation')),
        isHome: truthy(get('isHome')),
        text: rowText(row, memberTable.columns)
      };
      members.push(record);
    });
  }

  const identityTable = tables.identities;
  if (identityTable && identityTable.rows) {
    identityTable.rows.forEach(function (row) {
      const map = identityTable.mapping || {};
      const get = function (field) {
        const column = map[field];
        if (!column) return '';
        const index = identityTable.columns.indexOf(column);
        if (index < 0) return '';
        return nfkc(row[index]);
      };
      const record = {
        index: identities.length,
        row: row,
        columns: identityTable.columns,
        account: get('account'),
        displayName: get('displayName'),
        identity: get('identity'),
        identityRole: classifyRelation(get('identity')),
        ownedStores: splitMulti(get('ownedStores')),
        partnerStores: splitMulti(get('partnerStores')),
        homeStore: get('homeStore'),
        text: rowText(row, identityTable.columns)
      };
      identities.push(record);
    });
  }

  const publicationTable = tables.publications;
  if (publicationTable && publicationTable.rows) {
    publicationTable.rows.forEach(function (row) {
      const map = publicationTable.mapping || {};
      const get = function (field) {
        const column = map[field];
        if (!column) return '';
        const index = publicationTable.columns.indexOf(column);
        if (index < 0) return '';
        return nfkc(row[index]);
      };
      const record = {
        index: publications.length,
        row: row,
        columns: publicationTable.columns,
        time: get('time'),
        operator: get('operator'),
        scope: get('scope'),
        target: get('target'),
        itemCount: toNumber(get('itemCount')),
        synced: toNumber(get('synced')),
        draftCount: toNumber(get('draftCount')),
        publishedCount: toNumber(get('publishedCount')),
        status: get('status'),
        text: rowText(row, publicationTable.columns)
      };
      publications.push(record);
    });
  }

  return { stores, members, identities, publications };
}

export function diagnose(tables) {
  const model = buildModel(tables);
  const findings = [];
  const counters = { duplicate_store: 0, zero_member: 0, role_conflict: 0, filter_empty: 0, publish_scope: 0 };
  const severityCount = { high: 0, medium: 0, low: 0 };

  function add(category, severity, title, detail, evidence, suggestion, entities) {
    counters[category] += 1;
    severityCount[severity] += 1;
    const prefix = { duplicate_store: 'DUP', zero_member: 'ZERO', role_conflict: 'ROLE', filter_empty: 'FILT', publish_scope: 'PUB' }[category];
    findings.push({
      id: prefix + '-' + String(counters[category]).padStart(3, '0'),
      category,
      categoryLabel: CATEGORIES[category].label,
      severity,
      severityLabel: SEVERITIES[severity].label,
      title,
      detail,
      evidence,
      suggestion,
      entities: entities || {}
    });
  }

  const storeByKey = new Map();
  const storeByLoose = new Map();
  const storeById = new Map();
  for (const store of model.stores) {
    const key = storeKey(store.name);
    const loose = looseStoreKey(store.name);
    if (key && !storeByKey.has(key)) storeByKey.set(key, store);
    if (loose && !storeByLoose.has(loose)) storeByLoose.set(loose, store);
    if (store.storeId && !storeById.has(store.storeId)) storeById.set(store.storeId, store);
  }

  function resolveStore(name, id) {
    if (id) {
      const byId = storeById.get(nfkc(id));
      if (byId) return byId;
    }
    const key = storeKey(name);
    if (key && storeByKey.has(key)) return storeByKey.get(key);
    const loose = looseStoreKey(name);
    if (loose && storeByLoose.has(loose)) return storeByLoose.get(loose);
    return null;
  }

  const accountUniverse = new Map();
  for (const identity of model.identities) {
    if (identity.account) accountUniverse.set(accountKey(identity.account), identity.account);
    if (identity.displayName) accountUniverse.set(accountKey(identity.displayName), identity.account || identity.displayName);
  }
  for (const member of model.members) {
    if (member.account) accountUniverse.set(accountKey(member.account), member.account);
    if (member.displayName && !accountUniverse.has(accountKey(member.displayName))) {
      accountUniverse.set(accountKey(member.displayName), member.account || member.displayName);
    }
  }

  function resolveAccount(value) {
    const key = accountKey(value);
    if (!key) return null;
    return accountUniverse.has(key) ? accountUniverse.get(key) : null;
  }

  const storeRelations = new Map();
  function relationBucket(store) {
    const key = storeKey(store.name);
    if (!storeRelations.has(key)) {
      storeRelations.set(key, { store, accounts: new Map(), memberAccounts: new Set(), orphanRefs: [], unclassifiedRefs: [] });
    }
    return storeRelations.get(key);
  }
  for (const store of model.stores) relationBucket(store);

  function addRelation(store, account, role, source, note, origin) {
    if (!store || !account) return;
    const bucket = relationBucket(store);
    const key = accountKey(account);
    if (!bucket.accounts.has(key)) {
      bucket.accounts.set(key, { account, roles: new Map(), sources: [], notes: [] });
    }
    const entry = bucket.accounts.get(key);
    if (!entry.roles.has(role)) entry.roles.set(role, []);
    entry.roles.get(role).push(source);
    entry.sources.push(source);
    if (note) entry.notes.push(note);
    if (origin === 'relation') bucket.memberAccounts.add(key);
  }

  for (const member of model.members) {
    const store = resolveStore(member.storeName, member.storeId);
    if (!store) {
      const bucket = relationBucket({ name: member.storeName, storeId: member.storeId, index: -1, row: member.row, columns: member.columns, memberCount: null, owner: '', partners: [], status: '' });
      bucket.orphanRefs.push({ table: 'members', text: member.text, account: member.account, relation: member.relation });
      continue;
    }
    const role = member.role;
    if (!role) {
      const bucket = relationBucket(store);
      bucket.unclassifiedRefs.push({ table: 'members', text: member.text, account: member.account, relation: member.relation });
      continue;
    }
    const account = resolveAccount(member.account) || member.account;
    addRelation(store, account, role, '成员关系表第 ' + (member.index + 1) + ' 行', member.relation, 'relation');
  }

  for (const identity of model.identities) {
    const account = resolveAccount(identity.account) || identity.account;
    identity.ownedStores.forEach(function (name) {
      const store = resolveStore(name, '');
      if (!store) {
        const bucket = relationBucket({ name: name, storeId: '', index: -1, row: identity.row, columns: identity.columns, memberCount: null, owner: '', partners: [], status: '' });
        bucket.orphanRefs.push({ table: 'identities', text: identity.text, account: identity.account, relation: '名下门店' });
        return;
      }
      addRelation(store, account, 'owner', '经营身份表第 ' + (identity.index + 1) + ' 行', '名下门店=' + name, 'relation');
    });
    identity.partnerStores.forEach(function (name) {
      const store = resolveStore(name, '');
      if (!store) {
        const bucket = relationBucket({ name: name, storeId: '', index: -1, row: identity.row, columns: identity.columns, memberCount: null, owner: '', partners: [], status: '' });
        bucket.orphanRefs.push({ table: 'identities', text: identity.text, account: identity.account, relation: '参与门店' });
        return;
      }
      addRelation(store, account, 'partner', '经营身份表第 ' + (identity.index + 1) + ' 行', '参与门店=' + name, 'relation');
    });
    if (identity.homeStore) {
      const store = resolveStore(identity.homeStore, '');
      if (!store) {
        const bucket = relationBucket({ name: identity.homeStore, storeId: '', index: -1, row: identity.row, columns: identity.columns, memberCount: null, owner: '', partners: [], status: '' });
        bucket.orphanRefs.push({ table: 'identities', text: identity.text, account: identity.account, relation: '归属门店' });
      } else {
        addRelation(store, account, 'manager', '经营身份表第 ' + (identity.index + 1) + ' 行', '归属门店=' + identity.homeStore, 'relation');
      }
    }
  }

  for (const store of model.stores) {
    const ownerAccount = resolveAccount(store.owner);
    if (store.owner) {
      if (ownerAccount) {
        addRelation(store, ownerAccount, 'owner', '门店表第 ' + (store.index + 1) + ' 行', '归属老板=' + store.owner);
      }
    }
    store.partners.forEach(function (name) {
      const partnerAccount = resolveAccount(name);
      if (partnerAccount) {
        addRelation(store, partnerAccount, 'partner', '门店表第 ' + (store.index + 1) + ' 行', '合伙人=' + name);
      }
    });
  }

  // 规则 1：重复门店
  const dupGroups = new Map();
  model.stores.forEach(function (store) {
    const key = storeKey(store.name);
    if (!key) return;
    if (!dupGroups.has(key)) dupGroups.set(key, []);
    dupGroups.get(key).push(store);
  });
  dupGroups.forEach(function (group, key) {
    if (group.length < 2) return;
    add(
      'duplicate_store',
      'high',
      '门店「' + group[0].name + '」在门店表中出现 ' + group.length + ' 次',
      '完全同名门店有 ' + group.length + ' 条记录，门店 ID 分别为 ' + group.map(function (s) { return s.storeId || '（空）'; }).join('、') + '。同名门店会被当成两家，成员与发布范围可能落在不同门店上。',
      group.map(function (s) { return { table: '门店表', text: '第 ' + (s.index + 1) + ' 行：' + s.text }; }),
      '盘点系统后台 → 门店管理，确认保留哪一条门店记录，把另一条的成员、老板与合伙人迁移到保留项后删除重复项。',
      { storeName: group[0].name }
    );
  });

  const looseGroups = new Map();
  model.stores.forEach(function (store) {
    const loose = looseStoreKey(store.name);
    if (!loose) return;
    if (!looseGroups.has(loose)) looseGroups.set(loose, []);
    looseGroups.get(loose).push(store);
  });
  looseGroups.forEach(function (group, loose) {
    const distinct = new Set(group.map(function (s) { return storeKey(s.name); }));
    if (group.length < 2 || distinct.size < 2) return;
    add(
      'duplicate_store',
      'medium',
      '疑似同一门店的多条写法：' + group.map(function (s) { return s.name; }).join(' / '),
      '忽略「店 / 门店 / 分店」后缀后这几条指向同一家门店，可能因为门店命名口径不统一而重复建档。',
      group.map(function (s) { return { table: '门店表', text: '第 ' + (s.index + 1) + ' 行：' + s.text }; }),
      '确认这几条是否同一家门店。若是，保留一个标准名称并在盘点系统后台 → 门店管理中合并；若是不同门店，改名避免后续筛选混淆。',
      { storeName: group.map(function (s) { return s.name; }).join(' / ') }
    );
  });

  const idGroups = new Map();
  model.stores.forEach(function (store) {
    if (!store.storeId) return;
    if (!idGroups.has(store.storeId)) idGroups.set(store.storeId, []);
    idGroups.get(store.storeId).push(store);
  });
  idGroups.forEach(function (group, id) {
    if (group.length < 2) return;
    const names = new Set(group.map(function (s) { return s.name; }));
    if (names.size < 2) return;
    add(
      'duplicate_store',
      'high',
      '门店 ID ' + id + ' 对应了多个门店名称',
      '同一门店 ID 下出现 ' + names.size + ' 种名称（' + Array.from(names).join('、') + '），说明门店表里存在同 ID 不同名的脏数据。',
      group.map(function (s) { return { table: '门店表', text: '第 ' + (s.index + 1) + ' 行：' + s.text }; }),
      '核对导出来源，确认唯一正确名称后修正门店表，ID 与名称需一一对应。',
      { storeId: id }
    );
  });

  // 规则 2：有关联却显示零成员（同一门店只报一次）
  const reportedStores = new Set();
  model.stores.forEach(function (store) {
    const bucket = relationBucket(store);
    const related = Array.from(bucket.accounts.keys());
    const declared = store.memberCount;
    const dedupeKey = storeKey(store.name) + '#' + (store.storeId || '');
    if (reportedStores.has(dedupeKey)) return;
    reportedStores.add(dedupeKey);
    if (declared === 0 && related.length > 0) {
      const detailRows = [];
      bucket.accounts.forEach(function (entry, key) {
        const roles = Array.from(entry.roles.keys()).map(function (role) { return ROLE_LABEL[role]; });
        detailRows.push({ table: '成员关系', text: entry.account + '（' + roles.join('、') + '）' });
      });
      add(
        'zero_member',
        'high',
        '门店「' + store.name + '」显示 0 名成员，但存在 ' + related.length + ' 条关联',
        '门店表里「成员数」为 0，而成员关系 / 经营身份 / 门店归属字段里能查到 ' + related.length + ' 个相关账号。成员数按「店长 + 老板 + 合伙人」口径统计时不应为 0。',
        detailRows,
        '在盘点系统后台 → 门店管理确认该店成员名单是否正确；若名单正确，请修正导出的「成员数」字段口径（店长 + 老板 + 合伙人去重），不要手工把成员数改成 0。',
        { storeName: store.name, storeId: store.storeId }
      );
    } else if (declared !== null && declared > 0 && related.length === 0) {
      add(
        'zero_member',
        'medium',
        '门店「' + store.name + '」声明 ' + declared + ' 名成员，但关系表里查不到任何关联',
        '门店表声明了成员数，但成员关系表、经营身份表与门店归属字段都没有把任何账号关联到这家店。',
        [{ table: '门店表', text: '第 ' + (store.index + 1) + ' 行：' + store.text }],
        '确认该店成员是否漏导出或漏挂载。若店里确有成员，请补挂关系；若确实无人，请把成员数改为 0。',
        { storeName: store.name, storeId: store.storeId }
      );
    } else if (declared !== null && declared > 0 && related.length > 0 && declared !== related.length) {
      add(
        'zero_member',
        'medium',
        '门店「' + store.name + '」成员数口径不一致：显示 ' + declared + '，实际关联 ' + related.length,
        '按「店长 + 老板 + 合伙人」去重口径能关联到 ' + related.length + ' 个账号，与门店表声明的 ' + declared + ' 不一致。',
        Array.from(bucket.accounts.keys()).map(function (key) {
          return { table: '成员关系', text: bucket.accounts.get(key).account };
        }),
        '核对成员名单与统计口径，确认是否同一人被重复计数或有人被漏计，再统一成员数。',
        { storeName: store.name, storeId: store.storeId }
      );
    }
  });

  // 规则 3：角色冲突
  const managerStores = new Map();
  const allBuckets = Array.from(storeRelations.values()).filter(function (b) { return b.store && b.store.index >= 0; });
  allBuckets.forEach(function (bucket) {
    bucket.accounts.forEach(function (entry, key) {
      if (!entry.roles.has('manager')) return;
      if (!managerStores.has(key)) managerStores.set(key, []);
      managerStores.get(key).push({ store: bucket.store, entry: entry });
    });
  });
  managerStores.forEach(function (list, key) {
    if (list.length < 2) return;
    const account = list[0].entry.account;
    add(
      'role_conflict',
      'high',
      '账号「' + account + '」被设为 ' + list.length + ' 家门店的店长',
      '按已确认规则，店长（归属门店）只能唯一归属一家门店；该账号在 ' + list.map(function (x) { return x.store.name; }).join('、') + ' 都是店长，归属关系无法唯一判定。',
      list.map(function (x) { return { table: '成员关系', text: x.store.name + '：' + x.entry.account + '（' + (x.entry.roles.get('manager') || []).join('、') + '）' }; }),
      '在盘点系统后台 → 账号管理中确认该账号真正归属的门店，其余门店改为合伙人或老板（同名身份不冲突，仅店长归属唯一）。',
      { account: account }
    );
  });

  allBuckets.forEach(function (bucket) {
    bucket.accounts.forEach(function (entry, key) {
      const roles = Array.from(entry.roles.keys());
      const hasManager = roles.indexOf('manager') >= 0;
      const hasOwner = roles.indexOf('owner') >= 0;
      const hasPartner = roles.indexOf('partner') >= 0;
      if (hasManager && (hasOwner || hasPartner)) {
        const conflictRole = hasOwner ? '老板（名下门店）' : '合伙人（参与门店）';
        add(
          'role_conflict',
          'high',
          '账号「' + entry.account + '」在门店「' + bucket.store.name + '」同时是店长与' + conflictRole,
          '同一家门店里同一账号被挂了两个互斥身份，门店名单里身份标注会互相覆盖，看板权限范围也可能算错。',
          entry.sources.map(function (source, i) {
            return { table: '关联来源', text: source + (entry.notes[i] ? '（' + entry.notes[i] + '）' : '') };
          }),
          '在盘点系统后台 → 门店管理里确认该账号在该店到底是哪一种身份：若他只是经营者，应改为合伙人；若确实是店长，则清掉老板/合伙人标记。',
          { account: entry.account, storeName: bucket.store.name }
        );
      } else if (hasOwner && hasPartner) {
        add(
          'role_conflict',
          'medium',
          '账号「' + entry.account + '」在门店「' + bucket.store.name + '」既是老板又是合伙人',
          '同一门店里同时挂着「名下门店」和「参与门店」两种关系，身份重叠，容易在名单里显示重复。',
          entry.sources.map(function (source, i) {
            return { table: '关联来源', text: source + (entry.notes[i] ? '（' + entry.notes[i] + '）' : '') };
          }),
          '保留一种关系即可：实际出资经营保留老板，协作参与保留合伙人，另一项在盘点系统后台 → 账号管理中移除。',
          { account: entry.account, storeName: bucket.store.name }
        );
      }
    });
  });

  model.identities.forEach(function (identity) {
    const role = identity.identityRole;
    const account = resolveAccount(identity.account) || identity.account;
    if (role === 'manager' && !identity.homeStore) {
      add(
        'role_conflict',
        'medium',
        '账号「' + account + '」身份为店长，但未指定归属门店',
        '经营身份表里该账号是店长，归属门店为空；按店长唯一归属规则无法判断他属于哪家店。',
        [{ table: '经营身份表', text: '第 ' + (identity.index + 1) + ' 行：' + identity.text }],
        '在盘点系统后台 → 账号管理中补上该店长的归属门店，或把身份改为合伙人。',
        { account: account }
      );
    }
    if (role === 'owner' && identity.ownedStores.length === 0 && !identity.homeStore) {
      add(
        'role_conflict',
        'medium',
        '账号「' + account + '」身份为老板，但名下门店为空',
        '经营身份表里该账号是老板，却没有任何名下门店，老板权限范围为空。',
        [{ table: '经营身份表', text: '第 ' + (identity.index + 1) + ' 行：' + identity.text }],
        '在盘点系统后台 → 账号管理中给他挂上名下门店，或确认其角色应改为店长。',
        { account: account }
      );
    }
    if (role === 'partner' && identity.partnerStores.length === 0) {
      add(
        'role_conflict',
        'low',
        '账号「' + account + '」身份为合伙人，但未参与任何门店',
        '该账号被标为合伙人，但没有参与门店，在门店名单里不会出现。',
        [{ table: '经营身份表', text: '第 ' + (identity.index + 1) + ' 行：' + identity.text }],
        '确认是否需要参与门店；不需要可在盘点系统后台 → 账号管理中移除该身份。',
        { account: account }
      );
    }
  });

  const unclassified = [];
  Array.from(storeRelations.values()).forEach(function (bucket) {
    bucket.unclassifiedRefs.forEach(function (ref) { unclassified.push(ref); });
  });
  if (unclassified.length > 0) {
    add(
      'role_conflict',
      'medium',
      unclassified.length + ' 条成员关系的「关系」列无法识别',
      '这些行的关系列是空值或不在「老板 / 合伙人 / 店长 / 管理员」范围内，导入后无法判定成员身份，门店名单里也不会显示。',
      unclassified.slice(0, 6).map(function (ref) { return { table: ref.table, text: ref.text }; }),
      '导出时把关系列填成标准值（老板 / 合伙人 / 店长 / 管理员）；若确实是空白账号，请从成员关系里移除。',
      {}
    );
  }

  // 规则 4：筛选无结果
  allBuckets.forEach(function (bucket) {
    const store = bucket.store;
    const hasDeclaredRelation = !!(store.owner || store.partners.length > 0);
    if (bucket.memberAccounts.size === 0 && hasDeclaredRelation) {
      add(
        'filter_empty',
        'medium',
        '按门店筛选「' + store.name + '」查不到任何成员',
        '门店表里这家店登记了归属老板或合伙人，但成员关系表与经营身份表里都没有该店的任何成员行，按门店筛选成员进度会得到空结果。',
        [{ table: '门店表', text: '第 ' + (store.index + 1) + ' 行：' + store.text }],
        '补齐该店的成员关系导出，或把无效的归属老板 / 合伙人字段清空。',
        { storeName: store.name }
      );
    }
  });

  Array.from(storeRelations.values()).forEach(function (bucket) {
    if (bucket.orphanRefs.length === 0) return;
    const names = Array.from(new Set(bucket.orphanRefs.map(function (ref) { return bucket.store.name; })));
    add(
      'filter_empty',
      'high',
      '关系数据指向不存在的门店：' + names.join('、'),
      '有 ' + bucket.orphanRefs.length + ' 条成员关系 / 经营身份记录指向的门店在门店表里查不到，按门店筛选时这些账号会落空。',
      bucket.orphanRefs.slice(0, 6).map(function (ref) {
        return { table: ref.table, text: ref.text };
      }),
      '在门店管理中补建缺失门店（名称需与关系数据完全一致），或修正关系数据里的门店名称。',
      { storeName: names.join('、') }
    );
  });

  const roleFilterStats = { owner: 0, partner: 0, manager: 0 };
  model.identities.forEach(function (identity) {
    const role = identity.identityRole;
    if (role === 'owner' && identity.ownedStores.length === 0 && !identity.homeStore) roleFilterStats.owner += 1;
    if (role === 'partner' && identity.partnerStores.length === 0) roleFilterStats.partner += 1;
    if (role === 'manager' && !identity.homeStore) roleFilterStats.manager += 1;
  });
  Object.keys(roleFilterStats).forEach(function (role) {
    if (roleFilterStats[role] === 0) return;
    add(
      'filter_empty',
      'medium',
      '按' + ROLE_LABEL[role] + '筛选会漏掉 ' + roleFilterStats[role] + ' 个账号',
      '这些账号在该身份下没有可归属的门店，筛选时会被直接排除，人数对不上。',
      [{ table: '经营身份表', text: '共 ' + roleFilterStats[role] + ' 个账号缺少对应门店归属' }],
      '补齐门店归属，或在后台管理中按实际身份修正。',
      { role: role }
    );
  });

  const statusConflicting = model.stores.filter(function (store) {
    const status = nfkc(store.status);
    if (!status) return false;
    const isUnclaimed = status.indexOf('未归属') >= 0 || status.indexOf('无归属') >= 0;
    const isClaimed = !isUnclaimed && status.indexOf('已归属') >= 0;
    if (isUnclaimed && (store.owner || store.partners.length > 0)) return true;
    if (isClaimed && !store.owner && store.partners.length === 0) return true;
    return false;
  });
  statusConflicting.forEach(function (store) {
    add(
      'filter_empty',
      'medium',
      '门店「' + store.name + '」的归属状态与实际归属字段矛盾',
      '状态标记与归属老板 / 合伙人字段不一致，按状态筛选门店时结果会与成员视图对不上。',
      [{ table: '门店表', text: '第 ' + (store.index + 1) + ' 行：' + store.text }],
      '以实际归属为准修正状态字段，或补齐归属字段。',
      { storeName: store.name }
    );
  });

  // 规则 5：发布范围不一致
  const allAccounts = new Set();
  const realAccounts = new Set();
  model.identities.forEach(function (identity) {
    const account = resolveAccount(identity.account) || identity.account;
    if (account) realAccounts.add(accountKey(account));
  });
  model.members.forEach(function (member) {
    const account = resolveAccount(member.account) || member.account;
    if (account) realAccounts.add(accountKey(account));
  });
  realAccounts.forEach(function (key) { allAccounts.add(key); });
  const scopeOf = function (text) {
    const value = nfkc(text);
    if (!value) return null;
    if (value.indexOf('全部') >= 0 || value.indexOf('所有') >= 0 || value.indexOf('全员') >= 0) return 'all';
    if (value.indexOf('门店') >= 0) return 'store';
    if (value.indexOf('账号') >= 0 || value.indexOf('人员') >= 0) return 'account';
    return null;
  };

  model.publications.forEach(function (publication) {
    const scope = scopeOf(publication.scope);
    const target = publication.target;
    if (publication.draftCount !== null && publication.publishedCount !== null && publication.draftCount !== publication.publishedCount) {
      add(
        'publish_scope',
        'medium',
        '「' + (publication.time || '第 ' + (publication.index + 1) + ' 行') + '」草稿 ' + publication.draftCount + ' 条，已发布 ' + publication.publishedCount + ' 条',
        '草稿与已发布条数不一致，说明有改动还停留在草稿里，店长点「载入默认商品模板」拿到的仍是旧版本。',
        [{ table: '商品发布记录', text: publication.text }],
        '盘点系统后台 → 商品模板：确认草稿内容无误后点「发布」，再让店长点一次「载入默认商品模板」。',
        { scope: publication.scope }
      );
    }
    if (!scope) {
      add(
        'publish_scope',
        'low',
        '发布记录「' + (publication.time || ('第 ' + (publication.index + 1) + ' 行')) + '」的发布范围无法识别',
        '范围字段值「' + (publication.scope || '（空）') + '」既不是全部账号、也不是按门店或按账号，无法核对下发是否完整。',
        [{ table: '商品发布记录', text: publication.text }],
        '导出发布记录时保留原始的范围字段（全部账号 / 按门店下发 / 按账号下发）。',
        {}
      );
      return;
    }
    if (scope === 'all') {
      if (publication.synced !== null && publication.synced !== allAccounts.size) {
        add(
          'publish_scope',
          'high',
          '「' + (publication.time || '第 ' + (publication.index + 1) + ' 行') + '」按全部账号发布，实到 ' + publication.synced + ' / 应到 ' + allAccounts.size,
          '记录显示已同步 ' + publication.synced + ' 个账号，而系统内账号共 ' + allAccounts.size + ' 个，差 ' + Math.abs(publication.synced - allAccounts.size) + ' 个账号没拿到新模板。',
          [{ table: '商品发布记录', text: publication.text }],
          '在盘点系统后台 → 商品模板 → 发布时选择「全部账号」重新下发一次；发布前账号的模板条数会与已发布版本对齐。',
          { scope: '全部账号' }
        );
      }
      return;
    }
    if (scope === 'store') {
      const store = resolveStore(target, '');
      if (!store) {
        add(
          'publish_scope',
          'high',
          '按门店发布的目标门店「' + target + '」在门店表中不存在',
          '这条发布记录的目标门店查不到，下发范围实际为空。',
          [{ table: '商品发布记录', text: publication.text }],
          '确认门店名称是否写错或门店已删除；修正后再发布。',
          { target: target }
        );
        return;
      }
      const bucket = relationBucket(store);
      const expected = bucket.accounts.size;
      if (expected === 0) {
        add(
          'publish_scope',
          'high',
          '按门店发布「' + store.name + '」，但这家店没有任何可下发账号',
          '该门店下没有关联到任何账号，按门店下发会命中 0 人，店长拿不到新模板。',
          [{ table: '商品发布记录', text: publication.text }],
          '先补齐该店的成员与归属关系，再重新按门店下发。',
          { storeName: store.name }
        );
      } else if (publication.synced !== null && publication.synced !== expected) {
        add(
          'publish_scope',
          'high',
          '按门店下发「' + store.name + '」实到 ' + publication.synced + ' / 应到 ' + expected,
          '按「店长 + 老板 + 合伙人」关系口径，该店应命中 ' + expected + ' 个账号，发布记录只同步了 ' + publication.synced + ' 个，漏发 ' + Math.max(expected - publication.synced, 0) + ' 人（超发 ' + Math.max(publication.synced - expected, 0) + ' 人）。常见成因：下发只按「归属门店」命中，漏掉了该店老板与合伙人。',
          Array.from(bucket.accounts.keys()).map(function (key) {
            const entry = bucket.accounts.get(key);
            return { table: '应命中账号', text: entry.account + '（' + Array.from(entry.roles.keys()).map(function (r) { return ROLE_LABEL[r]; }).join('、') + '）' };
          }),
          '盘点系统后台 → 商品模板 → 发布 → 选择「按门店下发」并勾选该店，确认命中数等于 ' + expected + '。',
          { storeName: store.name, expected: expected, actual: publication.synced }
        );
      }
      return;
    }
    if (scope === 'account') {
      const targets = splitMulti(target);
      if (targets.length === 0) {
        add(
          'publish_scope',
          'high',
          '按账号发布但没有指定目标账号',
          '发布范围写的是按账号下发，目标列为空，实际没有任何账号收到模板。',
          [{ table: '商品发布记录', text: publication.text }],
          '重新发布时选择具体账号，或改用「按门店下发」覆盖该店全部相关账号。',
          {}
        );
        return;
      }
      const unknown = targets.filter(function (item) { return !resolveAccount(item); });
      if (unknown.length > 0) {
        add(
          'publish_scope',
          'medium',
          '按账号发布的目标里有 ' + unknown.length + ' 个账号查不到',
          '目标账号（' + unknown.join('、') + '）在经营身份表 / 成员关系表里都不存在，下发会落空。',
          [{ table: '商品发布记录', text: publication.text }],
          '核对目标账号拼写，或先在账号管理里补建该账号。',
          { accounts: unknown }
        );
      }
      const ambiguous = [];
      targets.forEach(function (item) {
        const account = resolveAccount(item);
        if (!account) return;
        const key = accountKey(account);
        const bucket = relationBucket({ name: '', storeId: '' });
        void bucket;
        const ownerStores = [];
        const managerStoresFor = [];
        model.identities.forEach(function (identity) {
          if (accountKey(resolveAccount(identity.account) || identity.account) !== key) return;
          identity.ownedStores.forEach(function (name) { ownerStores.push(name); });
          if (identity.homeStore) managerStoresFor.push(identity.homeStore);
        });
        if (ownerStores.length > 1 && managerStoresFor.length === 0) {
          ambiguous.push({ account: account, stores: ownerStores });
        }
      });
      if (ambiguous.length > 0) {
        add(
          'publish_scope',
          'medium',
          '发布组归属不唯一：' + ambiguous.map(function (x) { return x.account + '（名下 ' + x.stores.join('、') + '）'; }).join('；'),
          '这些账号名下有多家门店且没有归属门店，被放进「按账号下发」的发布组时，无法判定这次发布覆盖了哪家店。',
          [{ table: '商品发布记录', text: publication.text }],
          '为发布组内每人指定唯一归属门店（店长），或改用「按门店下发」，让范围与门店关系一一对应。',
          { accounts: ambiguous.map(function (x) { return x.account; }) }
        );
      }
    }
  });

  findings.sort(function (a, b) {
    const cat = CATEGORIES[a.category].order - CATEGORIES[b.category].order;
    if (cat !== 0) return cat;
    return SEVERITIES[a.severity].order - SEVERITIES[b.severity].order;
  });

  const byCategory = {};
  Object.keys(CATEGORIES).forEach(function (key) { byCategory[key] = 0; });
  findings.forEach(function (finding) { byCategory[finding.category] += 1; });

  const summary = {
    findings: findings.length,
    byCategory,
    bySeverity: severityCount,
    stores: model.stores.length,
    members: model.members.length,
    identities: model.identities.length,
    publications: model.publications.length,
    accounts: allAccounts.size
  };

  return { findings, summary };
}

// 《十八岁的梦》短剧剧本打磨工作台 —— 客户端
// 所有业务动作经由本应用的 Node 服务完成；页面不直接读写文件，也不直接调用模型。

const state = {
  project: null,
  shots: [],
  method: null,
  view: 'overview',
  selectedShotId: 's01',
  notes: {},
  checklist: {},
  polish: [],
  notice: null,
  busyShotId: null,
  polling: null
};

const root = document.getElementById('view-root');
const titleEl = document.getElementById('view-title');
const descEl = document.getElementById('view-desc');
const actionsEl = document.getElementById('page-actions');
const toastEl = document.getElementById('toast');

const VIEW_META = {
  overview: { title: '概览', desc: '《十八岁的梦》V6.1 正式拍摄稿：故事、人物弧光与事实边界。' },
  shots: { title: '镜头表', desc: '17 镜逐镜阅读：画面、对白、表演、声音与 AI 逐镜提示词。' },
  bible: { title: '人物与场景', desc: '人物卡、AI 人物锁定、场景道具、声音设计与 AI 制作规范。' },
  method: { title: '打磨方法论', desc: '沿用参考任务的结构性规则，并给出本片的解析结论与待改清单。' },
  versions: { title: '版本对照', desc: 'V6.1 → V6.2 的逐镜映射、本次采纳的改动与边界检查。' },
  workspace: { title: '打磨工作台', desc: '检查清单、逐镜批注与 AI 实时打磨；改动保存在本机。' }
};

function h(tag, props, children) {
  const node = document.createElement(tag);
  const p = props || {};
  for (const key of Object.keys(p)) {
    const value = p[key];
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'html') node.innerHTML = value;
    else if (key.indexOf('on') === 0 && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  const kids = [].concat(children === undefined ? [] : children);
  for (const child of kids) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

function section(title, subtitle, children, extraClass) {
  const node = h('section', { class: 'section ' + (extraClass || '') }, [
    h('h2', { text: title })
  ]);
  if (subtitle) node.appendChild(h('p', { class: 'section-sub', text: subtitle }));
  for (const child of [].concat(children || [])) if (child) node.appendChild(child);
  return node;
}

function showToast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => { toastEl.hidden = true; }, 2600);
}

async function api(path, options) {
  const response = await fetch(path, Object.assign({ headers: { 'content-type': 'application/json' } }, options || {}));
  const text = await response.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!response.ok) {
    const error = new Error(body.error || ('http_' + response.status));
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body;
}

function currentShot() {
  return state.shots.find((shot) => shot.id === state.selectedShotId) || state.shots[0] || null;
}

function shotSceneGroup() {
  const groups = [];
  for (const shot of state.shots) {
    let group = groups.find((item) => item.name === shot.scene);
    if (!group) { group = { name: shot.scene, shots: [] }; groups.push(group); }
    group.shots.push(shot);
  }
  return groups;
}

function buildPrompt(shot) {
  const anchor = state.project.characterAnchors.find((item) => {
    if (shot.no <= 6) return item.id === 'chen-18';
    if (shot.no >= 16) return item.id === 'chen-30';
    return item.id === 'chen-18';
  });
  const lines = [];
  lines.push('画幅：9:16 竖屏｜风格：写实电影质感，克制真实，避免过度磨皮与塑料皮肤。');
  lines.push('人物锁定：' + (anchor ? anchor.anchor : '按剧本角色设定'));
  lines.push('镜头 ' + shot.no + '（' + shot.tc + '）：' + shot.framing + '。' + shot.prompt.camera);
  lines.push('场景与动作：' + shot.action);
  lines.push('光线：' + shot.prompt.light);
  lines.push('画面要点：' + shot.prompt.extra);
  lines.push('禁忌：' + shot.prompt.negative);
  return lines.join('\n');
}

function renderOverview() {
  const p = state.project;
  const nodes = [];

  nodes.push(section('剧本概览', null, h('dl', { class: 'meta-list' }, [
    h('dt', { text: '作品类型' }), h('dd', { text: p.genre }),
    h('dt', { text: '预计时长' }), h('dd', { text: p.duration }),
    h('dt', { text: '画面比例' }), h('dd', { text: p.aspect }),
    h('dt', { text: '整体风格' }), h('dd', { text: p.style }),
    h('dt', { text: '剧本版本' }), h('dd', { text: p.version }),
    h('dt', { text: '结构规模' }), h('dd', { text: state.shots.length + ' 镜 / ' + p.scenes.length + ' 场 / ' + p.characters.length + ' 个人物' })
  ])));

  nodes.push(section('核心主题', null, [
    h('p', { class: 'quote-block', text: p.coreTheme }),
    h('ul', { class: 'paragraph-list' }, p.finalExpression.map((line) => h('li', { text: line })))
  ]));

  nodes.push(section('一句话梗概', null, h('p', { class: 'paragraph-list', text: p.logline })));

  nodes.push(section('故事梗概', null, h('div', { class: 'paragraph-list' }, p.synopsis.map((para) => h('p', { text: para })))));

  const hero = p.characters.find((c) => c.id === 'chen-18');
  nodes.push(section('人物弧光 · 陈默（18岁）', '四阶段递进，用动作与眼神体现变化，不依赖旁白。', h('div', { class: 'step-list' }, hero.stages.map((stage) => h('div', { class: 'step-item' }, [
    h('span', { class: 'step-index', text: String(hero.stages.indexOf(stage) + 1) }),
    h('div', {}, [h('p', { class: 'step-name', text: stage.stage }), h('p', { class: 'step-detail', text: stage.note })])
  ])))));

  nodes.push(section('事实边界与创作原则', '以下为不可越界项：AI 打磨与人工批注都以此为准。', h('ol', { class: 'paragraph-list' }, p.facts.map((fact) => h('li', { text: fact })))));

  nodes.push(section('发布说明', null, h('p', { class: 'paragraph-list', text: p.release })));

  nodes.push(section('片尾字幕', null, h('div', { class: 'quote-block' }, p.endCredits.map((line) => h('p', { text: line })))));

  return nodes;
}

function renderShotList() {
  const list = h('div', { class: 'shot-list' });
  for (const group of shotSceneGroup()) {
    list.appendChild(h('p', { class: 'shot-item-scene', text: group.name, style: 'margin:12px 0 4px 4px' }));
    for (const shot of group.shots) {
      list.appendChild(h('button', {
        type: 'button',
        class: 'shot-item',
        'aria-current': shot.id === state.selectedShotId ? 'true' : 'false',
        onclick: () => { state.selectedShotId = shot.id; render(); }
      }, [
        h('span', { class: 'shot-item-line' }, [
          h('span', { class: 'shot-item-no', text: '镜 ' + shot.no + ' · ' + shot.title }),
          h('span', { class: 'shot-item-tc', text: shot.tc })
        ]),
        h('span', { class: 'shot-item-title', text: shot.framing + '｜' + shot.tag })
      ]));
    }
  }
  return list;
}

function renderShotDetail() {
  const shot = currentShot();
  if (!shot) return h('div', { class: 'empty-state', text: '没有可显示的镜头。' });

  const frame = h('div', { class: 'frame-9x16' }, [
    h('span', { class: 'frame-top', text: shot.tc + ' · 9:16' }),
    h('span', { class: 'frame-mid', text: shot.title + '\n' + shot.framing + '\n' + shot.action.slice(0, 46) + (shot.action.length > 46 ? '…' : '') }),
    h('span', { class: 'frame-bot', text: shot.scene })
  ]);

  const blocks = [];
  blocks.push(h('div', { class: 'detail-block' }, [
    h('p', { class: 'detail-label', text: '画面' }),
    h('p', { class: 'detail-body', text: shot.action })
  ]));

  blocks.push(h('div', { class: 'detail-block' }, [
    h('p', { class: 'detail-label', text: '对白' }),
    shot.dialogue.length
      ? h('div', { class: 'dialogue' }, shot.dialogue.map((line) => h('div', { class: 'dialogue-line' }, [
          h('span', { class: 'dialogue-role', text: line.role }),
          h('span', { class: 'dialogue-text', text: line.text })
        ])))
      : h('p', { class: 'detail-body', text: '（无台词）' })
  ]));

  blocks.push(h('div', { class: 'detail-block' }, [
    h('p', { class: 'detail-label', text: '表演要求' }),
    h('p', { class: 'detail-body', text: shot.performance })
  ]));

  blocks.push(h('div', { class: 'detail-block' }, [
    h('p', { class: 'detail-label', text: '声音设计' }),
    h('p', { class: 'detail-body', text: shot.sound })
  ]));

  blocks.push(h('div', { class: 'detail-block' }, [
    h('p', { class: 'detail-label', text: 'AI 逐镜提示词' }),
    h('div', { class: 'tag-row', style: 'margin-bottom:8px' }, [
      h('span', { class: 'pill pill-accent', text: '功能标签：' + shot.tag }),
      h('span', { class: 'pill', text: shot.framing })
    ]),
    h('details', {}, [
      h('summary', { class: 'inline-note', text: '展开完整提示词' }),
      h('pre', { class: 'prompt-box', text: buildPrompt(shot) })
    ]),
    h('button', { type: 'button', class: 'btn btn-sm', style: 'margin-top:8px', text: '复制提示词', onclick: () => copyText(buildPrompt(shot)) })
  ]));

  const noteArea = h('textarea', {
    rows: '4',
    placeholder: '写下这一镜的批注：哪里不对、要改什么、为什么。',
    'aria-label': '镜头 ' + shot.no + ' 批注',
    oninput: (event) => queueNote(shot.id, event.target.value)
  });
  noteArea.value = state.notes[shot.id] || '';
  blocks.push(h('div', { class: 'detail-block' }, [
    h('p', { class: 'detail-label', text: '我的批注' }),
    noteArea,
    h('p', { class: 'inline-note', style: 'margin-top:4px', text: '批注保存在本机工作台数据中，关闭页面后仍在。' })
  ]));

  return h('section', { class: 'section' }, [h('div', { class: 'shot-detail' }, [frame, h('div', {}, blocks)])]);
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    showToast('提示词已复制到剪贴板');
  } catch {
    showToast('当前环境不允许直接复制，请展开提示词手动选取');
  }
}

let noteTimer = null;
function queueNote(shotId, value) {
  window.clearTimeout(noteTimer);
  noteTimer = window.setTimeout(async () => {
    try {
      await api('/api/notes', { method: 'POST', body: JSON.stringify({ shotId, text: value }) });
    } catch (error) {
      showToast('批注保存失败：' + error.message);
    }
  }, 600);
}
function characterCard(character) {
  const rows = [
    h('h3', { class: 'detail-name', text: character.name + '（' + character.age + '）' }),
    h('p', { class: 'inline-note', text: character.role })
  ];
  if (character.profile) rows.push(h('p', { class: 'detail-body', text: character.profile }));
  if (character.acting) rows.push(h('p', { class: 'detail-body', text: '表演：' + character.acting }));
  if (character.arc) rows.push(h('p', { class: 'detail-body', text: '人物核心：' + character.arc }));
  if (character.note) rows.push(h('p', { class: 'inline-note', text: '注：' + character.note }));
  if (character.stages) {
    rows.push(h('div', { class: 'step-list', style: 'margin-top:8px' }, character.stages.map((stage) => h('div', { class: 'step-item' }, [
      h('span', { class: 'step-index', text: '·' }),
      h('div', {}, [h('p', { class: 'step-name', text: stage.stage }), h('p', { class: 'step-detail', text: stage.note })])
    ]))));
  }
  return h('div', { class: 'finding' }, rows);
}

function tableOf(headers, rows) {
  return h('div', { class: 'table-scroll' }, h('table', { class: 'kv-table' }, [
    h('thead', {}, h('tr', {}, headers.map((head) => h('th', { scope: 'col', text: head })))),
    h('tbody', {}, rows.map((row) => h('tr', {}, row.map((cell, index) => index === 0 ? h('th', { scope: 'row', text: cell }) : h('td', { text: cell })))))
  ]));
}

function renderBible() {
  const p = state.project;
  const nodes = [];
  nodes.push(section('人物角色表', '按剧本人物表原样列出。', h('div', { class: 'grid-2' }, p.characters.map(characterCard))));
  nodes.push(section('AI 人物锁定', '跨镜一致性的基础描述；军装形象只做艺术想象，不含任何真实部队标识。', h('div', { class: 'grid-2' }, p.characterAnchors.map((anchor) => h('div', { class: 'finding' }, [
    h('h3', { class: 'detail-name', text: anchor.label }),
    h('p', { class: 'detail-body', text: anchor.anchor })
  ])))));
  nodes.push(section('场景与道具', '六个场景的时间、氛围与专属道具。', tableOf(['场次', '场景', '时间', '氛围', '道具'], p.scenes.map((scene) => [scene.no + ' ' + scene.title, scene.place, scene.time, scene.mood, scene.props.join('、')]))));
  nodes.push(section('声音设计', p.soundPrinciple, tableOf(['段落', '声音设计', '情绪方向'], p.soundDesign.map((row) => [row.part, row.design, row.mood]))));
  nodes.push(section('AI 视频制作统一规范', null, h('div', { class: 'grid-3' }, [
    h('div', { class: 'finding' }, [h('h3', { class: 'detail-name', text: '人物一致性' }), h('ul', { class: 'paragraph-list' }, p.aiSpec.consistency.map((item) => h('li', { text: item })))]),
    h('div', { class: 'finding' }, [h('h3', { class: 'detail-name', text: '画面规范' }), h('ul', { class: 'paragraph-list' }, p.aiSpec.picture.map((item) => h('li', { text: item })))]),
    h('div', { class: 'finding' }, [h('h3', { class: 'detail-name', text: '军旅画面规范' }), h('ul', { class: 'paragraph-list' }, p.aiSpec.military.map((item) => h('li', { text: item })))])
  ])));
  nodes.push(section('剪辑要求', null, h('ol', { class: 'paragraph-list' }, p.editing.map((item) => h('li', { text: item })))));
  return nodes;
}

function renderMethod() {
  const m = state.method;
  const a = m.analysis;
  const nodes = [];
  nodes.push(section('方法论来源', null, h('p', { class: 'paragraph-list', text: m.provenance })));
  nodes.push(section('核心规则', null, h('dl', { class: 'meta-list' }, Object.keys(m.core).map((key) => [h('dt', { text: key }), h('dd', { text: m.core[key] })]).flat())));
  nodes.push(section('打磨 SOP（9 步）', '规则与阈值原样沿用参考任务，未增删。', h('div', { class: 'step-list' }, m.sop.map((step) => h('div', { class: 'step-item' }, [
    h('span', { class: 'step-index', text: String(step.no) }),
    h('div', {}, [h('p', { class: 'step-name', text: step.name }), h('p', { class: 'step-detail', text: step.detail })])
  ])))));
  nodes.push(section('返工六个 Pass', null, h('div', { class: 'grid-3' }, m.passes.map((pass) => h('div', { class: 'finding' }, [
    h('h3', { class: 'detail-name', text: pass.no + '. ' + pass.name }),
    h('p', { class: 'detail-body', text: pass.detail })
  ])))));
  nodes.push(section('时间测试与验收测试', null, h('div', { class: 'grid-2' }, m.tests.map((test) => h('div', { class: 'finding' }, [
    h('h3', { class: 'detail-name', text: test.name }),
    h('p', { class: 'detail-body', text: test.rule })
  ])))));
  nodes.push(section('对白四层', m.core.dialogueRule, h('div', { class: 'grid-2' }, m.dialogueLayers.map((layer) => h('div', { class: 'finding' }, [
    h('h3', { class: 'detail-name', text: layer.name }),
    h('p', { class: 'detail-body', text: layer.desc }),
    h('p', { class: 'inline-note', text: '自检：' + layer.test })
  ])))));
  nodes.push(section('功能标签（六选一）', m.tagNote, h('div', { class: 'tag-row' }, m.tags.map((tag) => h('span', { class: 'pill', text: tag.name + '：' + tag.desc })))));
  nodes.push(section('剧本走向是怎么形成的', '逆向工程六步：先有母题，再有画面，再有证据链，最后才决定钩子位置。', h('div', { class: 'step-list' }, m.originSteps.map((step) => h('div', { class: 'step-item' }, [
    h('span', { class: 'step-index', text: String(step.no) }),
    h('div', {}, [
      h('p', { class: 'step-name', text: step.name }),
      h('p', { class: 'step-detail', text: step.rule }),
      h('p', { class: 'detail-body', text: step.thisFilm })
    ])
  ])))));
  nodes.push(section('本片解析 · 钩子', null, h('div', {}, [
    h('p', { class: 'detail-body', text: a.hook.body }),
    h('p', { class: 'quote-block', text: a.hook.formula }),
    h('p', { class: 'detail-body', text: a.hook.hookTest }),
    h('p', { class: 'detail-body', text: '风险：' + a.hook.risk })
  ])));
  nodes.push(section('本片解析 · 紧凑连贯性', null, h('div', {}, [
    h('p', { class: 'detail-body', text: a.structure.body }),
    h('p', { class: 'detail-body', text: a.structure.resistance }),
    h('p', { class: 'detail-body', text: a.structure.chainNote })
  ])));
  nodes.push(section('本片解析 · 对白', null, h('div', {}, [
    h('p', { class: 'detail-body', text: a.dialogue.body }),
    h('p', { class: 'detail-body', text: '最强：' + a.dialogue.best }),
    h('p', { class: 'detail-body', text: '最弱：' + a.dialogue.weak })
  ])));
  nodes.push(section('本片解析 · 细节', null, h('div', {}, [
    h('p', { class: 'detail-body', text: a.details.body }),
    h('p', { class: 'detail-body', text: a.details.sound }),
    h('p', { class: 'detail-body', text: a.details.gap })
  ])));
  if (a.recheck) {
    nodes.push(section('全片 AI 复检（' + a.recheck.version + '）', a.recheck.summary, h('div', {}, [
      h('div', { class: 'table-scroll' }, tableOf(['测试', '结论', '说明'], a.recheck.verdict.map((v) => [v.name, v.result, v.note]))),
      h('h3', { class: 'detail-name', style: 'margin-top:16px', text: '上一轮问题逐条核对' }),
      h('div', { class: 'table-scroll' }, tableOf(['#', '上一轮问题', '状态', '剩余动作'], a.recheck.itemCheck.map((i) => [String(i.no), i.item, i.status, i.note || '—']))),
      h('h3', { class: 'detail-name', style: 'margin-top:16px', text: '时间轴重排建议（总量仍 180 秒）' }),
      h('div', { class: 'table-scroll' }, tableOf(['镜', '现行', '建议', '新角标', '依据'], a.recheck.timeTable.map((t) => [t.no, t.now + 's', t.sug + 's', t.tc, t.why]))),
      h('h3', { class: 'detail-name', style: 'margin-top:16px', text: '复检结论的处理（V6.7）' }),
      h('ol', { class: 'paragraph-list' }, (a.recheck.resolved || []).map((p) => h('li', { text: p }))),
      h('h3', { class: 'detail-name', style: 'margin-top:16px', text: '五项决定（V6.6 已拍板）' }),
      h('ol', { class: 'paragraph-list' }, (a.recheck.decisions || a.recheck.pending || []).map((p) => h('li', { text: p })))
    ])));
  }
  if (a.loadBudget) {
    nodes.push(section('时间负荷表', '逐镜台词字数与语速，按实际字数核算（不含标点）。', tableOf(['镜', '角标', '时长', '台词字数', '字/秒'], a.loadBudget.map((x) => [String(x.no), x.tc, x.dur + 's', String(x.chars), x.chars ? String(x.rate) : '—']))));
  }
  nodes.push(section('节奏时间轴', a.timelineVerdict, tableOf(['时间', '节奏点'], a.timeline.map((beat) => [beat.tc, beat.beat]))));
  nodes.push(section('验收结论', null, tableOf(['测试', '结论', '说明'], a.verdict.map((row) => [row.name, row.result, row.note]))));
  nodes.push(section('本片待改清单（' + a.findings.length + ' 条）', '按性价比排序；每条都可在工作台勾选跟进。', h('div', { class: 'grid-2' }, a.findings.map((finding) => h('div', { class: 'finding' }, [
    h('div', { class: 'finding-head' }, [h('span', { class: 'finding-no', text: String(finding.no).padStart(2, '0') }), h('h3', { class: 'finding-title', text: finding.title })]),
    h('p', { class: 'finding-row' }, [h('b', { text: '为什么：' }), h('span', { text: finding.why })]),
    h('p', { class: 'finding-row' }, [h('b', { text: '怎么改：' }), h('span', { text: finding.fix })]),
    h('p', { class: 'finding-row' }, [h('b', { text: '成本：' }), h('span', { text: finding.cost })]),
    finding.status ? h('p', { class: 'finding-row' }, [h('b', { text: '状态：' }), h('span', { text: finding.status })]) : null
  ])))));
  return nodes;
}

function checklistGroups() {
  const m = state.method;
  return [
    { title: '打磨 SOP（9 步）', items: m.sop.map((step) => ({ id: 'sop-' + step.no, name: step.no + '. ' + step.name, detail: step.detail })) },
    { title: '返工六个 Pass', items: m.passes.map((pass) => ({ id: 'pass-' + pass.no, name: pass.no + '. ' + pass.name, detail: pass.detail })) },
    { title: '时间测试与验收测试', items: m.tests.map((test) => ({ id: 'test-' + test.id, name: test.name, detail: test.rule })) },
    { title: '本片待改清单', items: m.analysis.findings.map((finding) => ({ id: 'finding-' + finding.no, name: finding.no + '. ' + finding.title, detail: finding.fix })) }
  ];
}

function checkItem(item) {
  const entry = state.checklist[item.id];
  const done = Boolean(entry && entry.done);
  const box = h('input', {
    type: 'checkbox',
    checked: done ? true : null,
    'aria-label': '标记完成：' + item.name,
    onchange: async (event) => {
      const value = event.target.checked;
      state.checklist[item.id] = { done: value };
      try {
        await api('/api/checklist', { method: 'POST', body: JSON.stringify({ itemId: item.id, done: value }) });
      } catch (error) {
        showToast('清单保存失败：' + error.message);
      }
      const host = event.target.closest('.check-item');
      if (host) host.setAttribute('data-done', String(value));
    }
  });
  return h('label', { class: 'check-item', 'data-done': String(done) }, [
    box,
    h('span', { class: 'check-body' }, [
      h('span', { class: 'check-name', text: item.name }),
      h('span', { class: 'check-detail', text: item.detail })
    ])
  ]);
}

function polishScopeOptions() {
  const options = [h('option', { value: 'film', text: '全片（' + state.shots.length + ' 镜 / 6 场）' })];
  for (const group of shotSceneGroup()) {
    options.push(h('optgroup', { label: group.name }, group.shots.map((shot) => h('option', { value: 'shot|' + shot.id, text: '镜 ' + shot.no + ' · ' + shot.tc + ' · ' + shot.title }))));
  }
  for (const scene of state.project.scenes) {
    options.push(h('option', { value: 'scene|' + scene.no + '|' + scene.title, text: scene.no + ' ' + scene.title + '（整场）' }));
  }
  return options;
}

function renderPolishInto(container) {
  container.innerHTML = '';
  if (!state.polish.length) {
    container.appendChild(h('div', { class: 'empty-state', text: '还没有打磨记录。选择范围后点击“开始打磨”。' }));
    return;
  }
  for (const record of state.polish) container.appendChild(polishCard(record));
}

function inlineNodes(text) {
  const nodes = [];
  const parts = String(text).split(/(\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = part.slice(2, -2);
      nodes.push(strong);
    } else {
      nodes.push(document.createTextNode(part));
    }
  }
  return nodes;
}

function renderRichText(text) {
  const fragment = document.createDocumentFragment();
  let list = null;
  let listType = '';
  const flush = () => { if (list) { fragment.appendChild(list); list = null; listType = ''; } };
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const ordered = /^\d+[.)]\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const node = document.createElement('h' + Math.min(4, heading[1].length + 1));
      node.appendChild.apply(node, inlineNodes(heading[2]));
      fragment.appendChild(node);
    } else if (bullet || ordered) {
      const type = bullet ? 'ul' : 'ol';
      if (!list || listType !== type) { flush(); list = document.createElement(type); listType = type; }
      const item = document.createElement('li');
      item.appendChild.apply(item, inlineNodes((bullet || ordered)[1]));
      list.appendChild(item);
    } else if (!line) {
      flush();
    } else {
      flush();
      const para = document.createElement('p');
      para.appendChild.apply(para, inlineNodes(line));
      fragment.appendChild(para);
    }
  }
  flush();
  return fragment;
}
function polishCard(record) {
  const statusPill = record.status === 'running'
    ? h('span', { class: 'pill pill-warning', text: '打磨中' })
    : record.status === 'error'
      ? h('span', { class: 'pill pill-danger', text: '失败' })
      : h('span', { class: 'pill pill-success', text: record.status === 'aborted' ? '已中止' : '已完成' });

  const body = h('div', {}, []);
  body.appendChild(h('div', { class: 'polish-meta' }, [statusPill, h('span', { class: 'pill', text: record.title })]));
  if (record.error) {
    body.appendChild(h('p', { class: 'notice', role: 'alert', text: (record.error.code || '') + '：' + (record.error.message || '') }));
  }
  if (record.text) { const box = h('div', { class: 'polish-result' }); box.appendChild(renderRichText(record.text)); body.appendChild(box); }
  else if (record.status === 'running') body.appendChild(h('p', { class: 'state-note', text: '模型正在按 SOP 处理这一段…' }));

  for (const approval of record.pendingApprovals || []) {
    body.appendChild(h('div', { class: 'notice' }, [
      h('p', { text: '模型请求使用工具：' + approval.toolName + '。' + (approval.reason || '') }),
      h('div', { class: 'toolbar', style: 'margin-top:8px' }, [
        h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: '允许一次', onclick: () => sendApproval(record.id, approval.requestId, 'allowOnce') }),
        h('button', { type: 'button', class: 'btn btn-sm', text: '拒绝', onclick: () => sendApproval(record.id, approval.requestId, 'deny') })
      ])
    ]));
  }

  if (record.pendingQuestion) body.appendChild(questionnaireForm(record));

  if (record.sessionId && record.status !== 'running') {
    const input = h('input', { type: 'text', placeholder: '继续追问这一轮打磨…', 'aria-label': '追问内容' });
    body.appendChild(h('div', { class: 'toolbar', style: 'margin-top:12px' }, [
      input,
      h('button', { type: 'button', class: 'btn btn-sm', text: '追问', onclick: () => sendFollowup(record.id, input.value) }),
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: '删除记录', onclick: () => removePolish(record.id) })
    ]));
  }

  return h('div', { class: 'finding', style: 'margin-bottom:12px' }, body);
}

function questionnaireForm(record) {
  const request = record.pendingQuestion.request || {};
  const steps = request.steps || [];
  const answers = [];
  const container = h('div', { class: 'notice', style: 'margin-top:12px' }, [h('p', { text: '模型提出了一个问题，需要你确认：' })]);
  for (const step of steps) {
    const selected = new Set();
    const other = h('input', { type: 'text', placeholder: '补充说明（可选）', 'aria-label': '其他回答：' + step.question });
    const wrap = h('div', { class: 'field', style: 'margin-top:8px' }, [h('span', { class: 'field-label', text: step.question })]);
    for (const option of step.options || []) {
      const input = h('input', {
        type: step.selectionMode === 'multiple' ? 'checkbox' : 'radio',
        name: 'q-' + step.id,
        value: option.id,
        'aria-label': option.label,
        onchange: () => {
          if (step.selectionMode === 'multiple') {
            if (input.checked) selected.add(option.id); else selected.delete(option.id);
          } else {
            selected.clear();
            selected.add(option.id);
          }
        }
      });
      wrap.appendChild(h('label', { class: 'check-item', style: 'border:none;padding:4px 0' }, [
        input,
        h('span', { class: 'check-body' }, [h('span', { class: 'check-name', text: option.label }), option.description ? h('span', { class: 'check-detail', text: option.description }) : null])
      ]));
    }
    wrap.appendChild(other);
    wrap.appendChild(h('button', { type: 'button', class: 'btn btn-sm', text: '提交回答', onclick: () => {
      answers.push({ stepId: step.id, selectedOptionIds: Array.from(selected), selectedOther: Boolean(other.value.trim()), otherText: other.value.trim() || undefined });
      sendAnswers(record.id, record.pendingQuestion.requestId, answers);
    } }));
    container.appendChild(wrap);
  }
  return container;
}

async function sendFollowup(id, text) {
  const value = String(text || '').trim();
  if (!value) { showToast('请输入追问内容'); return; }
  try {
    await api('/api/polish/followup', { method: 'POST', body: JSON.stringify({ id, text: value }) });
    showToast('追问已提交');
    pollPolish(id);
  } catch (error) {
    showToast('追问失败：' + error.message);
  }
}

async function sendApproval(id, requestId, decision) {
  try {
    await api('/api/polish/approve', { method: 'POST', body: JSON.stringify({ id, requestId, decision }) });
    pollPolish(id);
  } catch (error) {
    showToast('提交授权决定失败：' + error.message);
  }
}

async function sendAnswers(id, requestId, answers) {
  try {
    await api('/api/polish/answer', { method: 'POST', body: JSON.stringify({ id, requestId, answers }) });
    pollPolish(id);
  } catch (error) {
    showToast('提交回答失败：' + error.message);
  }
}

async function removePolish(id) {
  try {
    await api('/api/polish?id=' + encodeURIComponent(id), { method: 'DELETE' });
    state.polish = state.polish.filter((item) => item.id !== id);
    render();
    showToast('记录已删除');
  } catch (error) {
    showToast('删除失败：' + error.message);
  }
}

async function pollPolish(id) {
  if (state.polling === id) return;
  state.polling = id;
  try {
    for (;;) {
      const record = await api('/api/polish?id=' + encodeURIComponent(id));
      const index = state.polish.findIndex((item) => item.id === id);
      if (index >= 0) state.polish[index] = record; else state.polish.unshift(record);
      const container = document.getElementById('polish-output');
      if (container) renderPolishInto(container);
      if (record.status !== 'running') return;
      await new Promise((resolve) => setTimeout(resolve, 1400));
    }
  } catch (error) {
    showToast('读取打磨进度失败：' + error.message);
  } finally {
    state.polling = null;
  }
}
function renderShots() {
  return [
    h('section', { class: 'section' }, h('div', { class: 'shots-layout' }, [renderShotList(), renderShotDetail()]))
  ];
}

function renderVersions() {
  const diff = state.method.versionDiff;
  if (!diff) return [section('版本对照', null, h('div', { class: 'empty-state', text: '暂无版本对照数据。' }))];
  const base = diff.base || diff;
  const patches = diff.patches || (diff.patch ? [diff.patch] : []);
  const nodes = [];
  nodes.push(section('版本对照', '当前版本与上一版的关系', h('div', {}, [
    h('dl', { class: 'meta-list' }, [
      h('dt', { text: '当前版本' }), h('dd', { text: diff.current }),
      h('dt', { text: '上一版本' }), h('dd', { text: diff.previous })
    ]),
    h('p', { class: 'paragraph-list', style: 'margin-top:12px', text: base.summary }),
    h('p', { class: 'inline-note', style: 'margin-top:6px', text: base.stats })
  ])));
  for (const patch of patches) {
    nodes.push(section(patch.title, patch.why, h('div', {}, [
      h('div', { class: 'grid-2' }, patch.items.map((item) => h('div', { class: 'finding' }, [
        h('h3', { class: 'finding-title', text: item.where }),
        h('p', { class: 'detail-body', text: item.change })
      ]))),
      h('p', { class: 'inline-note', style: 'margin-top:8px', text: '镜数与时长：' + patch.shots }),
      h('p', { class: 'detail-body', style: 'margin-top:8px', text: '边界：' + patch.boundary })
    ])));
  }
  nodes.push(section('逐镜映射（V6.1 → V6.2）', 'V6.2 主修订的镜号对照', tableOf(['V6.1', 'V6.2', '处理'], base.mapping.map((m) => [m.from, m.to, m.note]))));
  nodes.push(section('V6.2 采纳的改动', base.adopted.length + ' 项', h('div', { class: 'grid-2' }, base.adopted.map((a) => h('div', { class: 'finding' }, [
    h('div', { class: 'finding-head' }, [
      h('span', { class: 'finding-no', text: String(a.no).padStart(2, '0') }),
      h('h3', { class: 'finding-title', text: a.title })
    ]),
    h('p', { class: 'finding-row' }, [h('b', { text: '解决：' }), h('span', { text: a.solves })])
  ])))));
  nodes.push(section('未采纳 / 有意保留', null, h('ul', { class: 'paragraph-list' }, base.notAdopted.map((t) => h('li', { text: t })))));
  nodes.push(section('边界检查', 'V6.2 与 V6.3 未触碰的红线。', h('div', {}, [
    h('p', { class: 'paragraph-list', text: base.boundaryCheck }),
    ...patches.map((patch) => h('p', { class: 'paragraph-list', style: 'margin-top:8px', text: patch.version + ' 边界：' + patch.boundary }))
  ])));
  return nodes;
}

function renderWorkspace() {
  const nodes = [];
  const groups = checklistGroups();
  const doneCount = Object.keys(state.checklist).filter((key) => state.checklist[key] && state.checklist[key].done).length;
  const totalCount = groups.reduce((sum, group) => sum + group.items.length, 0);

  nodes.push(section('检查清单', '已完成 ' + doneCount + ' / ' + totalCount + ' 项。勾选结果保存在本机。', h('div', {}, groups.map((group) => h('div', { style: 'margin-bottom:16px' }, [
    h('p', { class: 'detail-label', style: 'margin-bottom:4px', text: group.title }),
    h('div', {}, group.items.map(checkItem))
  ])))));

  const noteEntries = state.shots.filter((shot) => (state.notes[shot.id] || '').trim());
  nodes.push(section('批注汇总', '共 ' + noteEntries.length + ' 条批注。', noteEntries.length
    ? h('div', {}, noteEntries.map((shot) => h('div', { class: 'finding', style: 'margin-bottom:8px' }, [
        h('div', { class: 'finding-head' }, [
          h('span', { class: 'finding-no', text: '镜 ' + shot.no }),
          h('h3', { class: 'finding-title', text: shot.title + '｜' + shot.tc }),
          h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '打开镜头', onclick: () => { state.selectedShotId = shot.id; state.view = 'shots'; render(); } })
        ]),
        h('p', { class: 'detail-body', text: state.notes[shot.id] })
      ])))
    : h('div', { class: 'empty-state', text: '还没有批注。在「镜头表」里为任意一镜写下批注。' })));

  const scopeSelect = h('select', { 'aria-label': '打磨范围' }, polishScopeOptions());
  scopeSelect.value = 'shot|' + (state.selectedShotId || 's01');
  const instruction = h('textarea', { rows: '3', placeholder: '可选：这次想重点解决什么（例如“这句台词太直白”“这里需要一个动作”）。', 'aria-label': '打磨补充要求' });
  const startButton = h('button', { type: 'button', class: 'btn btn-primary', text: '开始打磨' });
  const output = h('div', { id: 'polish-output' });

  startButton.addEventListener('click', async () => {
    const value = scopeSelect.value;
    const parts = value.split('|');
    const body = { scope: parts[0], instruction: instruction.value };
    if (parts[0] === 'shot') body.shotId = parts[1];
    if (parts[0] === 'scene') {
      const scene = state.project.scenes.find((item) => item.no === parts[1]);
      const first = scene ? state.shots.find((shot) => shot.scene.indexOf(scene.no) === 0 && shot.scene.indexOf(scene.title) >= 0) : null;
      body.scene = first ? first.scene : '';
    }
    startButton.disabled = true;
    startButton.textContent = '正在发起…';
    try {
      const record = await api('/api/polish', { method: 'POST', body: JSON.stringify(body) });
      state.polish = [record].concat(state.polish.filter((item) => item.id !== record.id));
      renderPolishInto(output);
      showToast('打磨已开始，可在下方查看进度');
      pollPolish(record.id);
    } catch (error) {
      showToast('发起失败：' + error.message);
    } finally {
      startButton.disabled = false;
      startButton.textContent = '开始打磨';
    }
  });

  nodes.push(section('AI 实时打磨', '按已确认的方法论与创作边界执行；模型只输出分析与改写建议，不改动原始剧本。', h('div', {}, [
    h('div', { class: 'grid-2' }, [
      h('div', { class: 'field' }, [h('label', { class: 'field-label', text: '打磨范围' }), scopeSelect]),
      h('div', { class: 'field' }, [h('label', { class: 'field-label', text: '补充要求' }), instruction])
    ]),
    h('div', { class: 'toolbar', style: 'margin-top:12px' }, [startButton]),
    h('div', { style: 'margin-top:16px' }, output)
  ])));

  renderPolishInto(output);
  return nodes;
}
function render() {
  const meta = VIEW_META[state.view] || VIEW_META.overview;
  titleEl.textContent = meta.title;
  descEl.textContent = meta.desc;
  actionsEl.innerHTML = '';

  let nodes = [];
  if (state.view === 'overview') nodes = renderOverview();
  else if (state.view === 'shots') nodes = renderShots();
  else if (state.view === 'bible') nodes = renderBible();
  else if (state.view === 'method') nodes = renderMethod();
  else if (state.view === 'versions') nodes = renderVersions();
  else if (state.view === 'workspace') nodes = renderWorkspace();

  const fragment = document.createDocumentFragment();
  for (const node of nodes) if (node) fragment.appendChild(node);
  if (state.notice) {
    fragment.insertBefore(h('div', { class: 'notice', role: 'status', text: state.notice }), fragment.firstChild);
  }
  root.innerHTML = '';
  root.appendChild(fragment);

  for (const item of document.querySelectorAll('.nav-item')) {
    if (item.dataset.view === state.view) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
}

function setView(view) {
  if (!VIEW_META[view]) return;
  state.view = view;
  render();
}

async function boot() {
  try {
    const [projectData, stateData] = await Promise.all([api('/api/project'), api('/api/state')]);
    state.project = projectData.project;
    state.shots = projectData.shots || [];
    state.method = projectData.method;
    state.notes = stateData.notes || {};
    state.checklist = stateData.checklist || {};
    state.polish = stateData.polish || [];
    state.notice = stateData.notice || null;
  } catch (error) {
    root.innerHTML = '';
    root.appendChild(h('div', { class: 'empty-state', role: 'alert', text: '数据载入失败：' + error.message }));
    return;
  }

  const foot = document.getElementById('sidebar-foot');
  if (foot) {
    foot.textContent = state.project.title + ' · ' + state.project.version + '｜' + state.shots.length + ' 镜｜' + state.project.scenes.length + ' 场';
  }

  try {
    const savedView = localStorage.getItem('shibaxiaodeng.view');
    if (savedView && VIEW_META[savedView]) state.view = savedView;
    const savedShot = localStorage.getItem('shibaxiaodeng.shot');
    if (savedShot && state.shots.some((shot) => shot.id === savedShot)) state.selectedShotId = savedShot;
  } catch { /* 存储不可用时使用默认值 */ }

  render();
}

for (const item of document.querySelectorAll('.nav-item')) {
  item.addEventListener('click', () => setView(item.dataset.view));
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden') return;
  try {
    localStorage.setItem('shibaxiaodeng.view', state.view);
    localStorage.setItem('shibaxiaodeng.shot', state.selectedShotId);
  } catch { /* 忽略存储失败 */ }
});

const hostApi = window.miniapp?.host;
if (hostApi && hostApi.ui && typeof hostApi.ui.subscribe === 'function') {
  try {
    const subscription = hostApi.ui.subscribe(
      (preferences) => {
        if (preferences && (preferences.theme === 'light' || preferences.theme === 'dark')) {
          document.documentElement.dataset.theme = preferences.theme;
        }
      },
      { onError: () => undefined }
    );
    window.addEventListener('pagehide', () => { if (subscription && subscription.dispose) subscription.dispose(); }, { once: true });
  } catch { /* Host 主题不可用时使用系统偏好 */ }
}

void boot();
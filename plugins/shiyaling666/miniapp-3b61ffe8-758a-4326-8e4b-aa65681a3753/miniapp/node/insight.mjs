export const KNOWLEDGE_COUNT = 8;
export const PITFALL_COUNT = 4;
export const QUIZ_COUNT = 8;
export const ROUTE_STEPS = 5;

export function corpusOf(model) {
  const out = [];
  for (const file of model.files) {
    for (const method of model.methods) {
      if (method.file !== file.rel) continue;
    }
  }
  return out;
}

function searchCorpus(model, regex, options) {
  const opts = options || {};
  const terms = [];
  for (const method of model.methods) {
    const lines = (method.body || '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i];
      if (!text.trim()) continue;
      if (regex.test(text)) {
        terms.push({
          file: method.file,
          line: method.line + i,
          text: text.trim(),
          method: method.name,
          owner: method.ownerName
        });
        if (!opts.all) return terms[0];
      }
    }
  }
  if (!opts.all) return null;
  return terms;
}

function searchNotes(model, regex) {
  const found = [];
  for (const file of model.files) {
    for (const note of file.headerNotes || []) {
      if (regex.test(note)) found.push({ file: file.rel, line: 1, text: note.trim() });
    }
  }
  return found.length ? found[0] : null;
}

const CONCEPTS = [
  {
    id: 'byte-bit',
    title: '字节与位',
    pattern: /\bbyte\b|byte\[\]|List<byte>/,
    body: '1 字节 = 8 位（bit），所以 byte 能装 0~255（2 的 8 次方 = 256 个值）。看到 byte 就要先想到"它一次只搬 8 个比特"。',
    fallback: '本工程目前没有直接使用 byte 类型；但只要出现字节流、文件、网络报文，第一反应就是"一格 8 位"。'
  },
  {
    id: 'hex',
    title: '十六进制与进制',
    pattern: /0x[0-9A-Fa-f]+|\b0b[01]+\b/,
    body: '0x 开头表示十六进制，A 代表 10、b 代表 11、f 代表 15。0xAA = 10×16 + 10 = 170。协议里的帧头、校验值几乎都用十六进制写，因为一个字节刚好用两位十六进制表示。'
  },
  {
    id: 'shift-mask',
    title: '移位与掩码',
    pattern: /<<|>>|&\s*0x|&~\s*0x/,
    body: '左移 8 位（x << 8）等于把低 8 位挪走、腾出低 8 位的位置；与 0xFF 做按位与（x & 0xFF）只保留低 8 位。这两招合起来就是"一个 16 位的数拆成两个字节"。'
  },
  {
    id: 'endian',
    title: '大小端字节序',
    pattern: /<<\s*8|>>\s*8|BitConverter|ToUInt16|ToInt16/,
    body: '同样的两个字节，谁放高位谁放低位，决定了数值差几十倍：大端（高位在前）和小端（低位在前）读出来的数完全不同。协议一旦写死"高字节在前"，代码就必须跟着写死，反过来就差 40 倍 256 倍，而且帧格式看起来完全正常，最难自己发现。'
  },
  {
    id: 'checksum',
    title: '校验和',
    pattern: /checksum|校验|crc|xor/i,
    body: '校验是把一段数据按规则算出一个短值，随报文一起发给对端；对端用同样的规则再算一遍，对不上就说明数据在传输中损坏了。它只能发现"传输错误"，发现不了"逻辑错误"。'
  },
  {
    id: 'int-division',
    title: '整数除法与浮点',
    pattern: /[\w\)\]]\s*\/\s*\d+\s*[;,)\]]/,
    body: '两边都是整数时，除法会直接丢掉小数部分（1234 / 100 = 12）。想要小数，就把其中一边写成小数（1234 / 100.0 = 12.34），或者用专门的转换方法。'
  },
  {
    id: 'static-instance',
    title: 'static 与实例',
    pattern: /\bstatic\b/,
    body: 'static 方法属于"类自己"，不用 new 对象就能调用；不带 static 的方法属于"对象"，必须先 new 一个实例。判断标准很简单：它需不需要记住上一次的状态？不需要就写 static（工具类），需要就写实例（有状态的处理器）。'
  },
  {
    id: 'readonly',
    title: 'readonly/const 与可变集合',
    pattern: /readonly|\bconst\b|List<|IList</,
    body: 'readonly 只保证"变量不会指向另一个对象"，不保证对象里面的内容不能改——List 照样能 Add、Remove。const 才是真正的编译期常量。所有"看起来像常量"的东西都应该抽成常量，避免同一个魔法数字散落在多处。'
  },
  {
    id: 'out-param',
    title: 'out / 引用参数',
    pattern: /\bout\s+[A-Za-z_]|\bref\s+[A-Za-z_]/,
    body: '一个方法只能返回一个值，但常常需要"既要结果又要原因"。这时用 out（Java 是引用参数）再带一个出去。规则：方法返回前必须给 out 参数赋值，否则编译直接报错——这其实是在替你保证"失败时也一定会说明原因"。'
  },
  {
    id: 'break-continue',
    title: 'break 与 continue',
    pattern: /\bcontinue\b|\bbreak\b/,
    body: 'break 是"这一批处理完了，等下次"；continue 是"这一轮作废，重新来"。在"找帧头—校验—切帧"这类循环里，这两个词用错一个，表现就是死循环或者漏掉一整帧。'
  },
  {
    id: 'namespace',
    title: '命名空间与 using',
    pattern: /\bnamespace\b|^\s*using\s+[A-Z]/m,
    body: '命名空间相当于代码的"文件夹"，避免两个同名类打架。using 的作用是"告诉编译器去哪找这个类"。读代码先看命名空间，就知道这个文件属于哪一块。'
  },
  {
    id: 'exception',
    title: '异常与 try/catch',
    pattern: /\btry\b|\bcatch\b|\bthrow\b/,
    body: 'try/catch 用来兜住"不该发生但可能发生"的错误。关键在 catch 里做什么：什么都不做（空 catch）等于把问题藏起来，现场表现就是"设备在发，程序却没反应"。'
  },
  {
    id: 'async',
    title: '线程与异步',
    pattern: /\basync\b|\bawait\b|\bTask\b|\bThread\b|\block\b|线程|并发|回调/,
    body: 'async/await 是"把等待改成不阻塞"；线程是"把活交给别人同时干"。判断标准：这行代码会不会卡住界面？会，就不能放主线程。带回调（事件、delegate）的入口方法，通常由别人（框架、硬件）在自己的线程上触发。'
  },
  {
    id: 'interface',
    title: '接口与多态',
    pattern: /\binterface\b/,
    body: '接口只声明"必须有哪些方法"，不规定怎么做。好处是调用方只依赖接口，不依赖具体实现，换实现不用改调用方——这就是分层能"咬合"的技术前提。'
  },
  {
    id: 'generic',
    title: '泛型',
    pattern: /<[A-Z]\w*>/,
    body: '泛型是"先占个位，用的时候再决定填什么类型"。List<T> 就是任何类型的清单。它避免了大量强制类型转换，也避免了在运行时才发现类型不对。'
  },
  {
    id: 'interpolation',
    title: '字符串插值',
    pattern: /\$\{|f"/,
    body: '字符串插值把变量直接嵌进文字里，不用一串加号拼接，也不用担心忘记转成字符串。它出现在日志和错误提示里最多——这些文字是现场排查时最常看的线索。'
  },
  {
    id: 'delegate',
    title: '委托、事件与回调',
    pattern: /\bdelegate\b|\bAction<|\bFunc<|\bevent\b|回调|DataReceived/,
    body: '委托就是"把方法当参数传"。事件是"谁关心谁订阅"的回调机制。读这类代码的关键是问一句：这个方法是被谁在什么时机调用的？调用线程是谁？'
  },
  {
    id: 'inherit',
    title: '继承与多态',
    pattern: /:\s*[A-Z]\w*|extends|implements/,
    body: '继承表示"我是一种它"。多态表示"同一个调用点，实际跑的是不同的实现"。所以调用方写的是基类，运行时跑的是子类——这也解释了为什么阅读顺序总是先看基类。'
  },
  {
    id: 'collection',
    title: '集合与字典',
    pattern: /Dictionary<|HashMap|Map<|List<|ArrayList/,
    body: '数组长度写死，集合可以随时增删。字典是"键 -> 值"的快速查找表。缓冲区、消息队列这类"长度会变"的东西必须用集合。'
  },
  {
    id: 'magic-number',
    title: '常量与魔法数字',
    pattern: /\bconst\b|\bfinal\b|\bstatic\s+readonly\b/,
    body: '魔法数字是散落在代码里的"神秘数字"，读代码的人根本不知道 4 代表什么。抽成常量后，含义写在名字里，改协议时也只需要改一处。'
  },
  {
    id: 'null',
    title: 'null 与空引用',
    pattern: /null|NullReference/,
    body: 'null 表示"这里什么都没有"。最常见的新手崩溃是：声明了对象但忘了 new 就直接用（NullReferenceException）。所以看到"声明 + new"这一对，要确认它真的被初始化了。'
  },
  {
    id: 'array-bounds',
    title: '数组下标与越界',
    pattern: /\w+\[\s*\w+\s*\]/,
    body: '下标从 0 开始，数组长度是 N 时合法下标只有 0~N-1。循环条件写成 i < N 还是 i <= N，决定了会不会多跑一轮——这是最常见的"最后一帧/最后一个元素被跳过"的原因。'
  }
];

export function buildConcepts(model) {
  const results = [];
  const used = new Set();
  for (const concept of CONCEPTS) {
    const hit = searchCorpus(model, concept.pattern) || searchNotes(model, concept.pattern);
    results.push({
      id: concept.id,
      title: concept.title,
      detected: Boolean(hit),
      body: hit ? concept.body : (concept.fallback || concept.body),
      evidence: hit ? [{ file: hit.file, line: hit.line, text: hit.text }] : []
    });
  }
  const byteConcept = results.find((r) => r.id === 'byte-bit');
  const detected = results.filter((r) => r.detected && r.id !== 'byte-bit');
  const rest = results.filter((r) => !r.detected && r.id !== 'byte-bit');
  const ordered = [];
  if (byteConcept) ordered.push(byteConcept);
  for (const item of detected) { if (ordered.length < KNOWLEDGE_COUNT) ordered.push(item); }
  for (const item of rest) { if (ordered.length < KNOWLEDGE_COUNT) ordered.push(item); }
  return ordered.slice(0, KNOWLEDGE_COUNT);
}
const PITFALL_CATALOG = [
  {
    id: 'int-division',
    title: '整数除法把小数吃掉',
    pattern: /[\w\)\]]\s*\/\s*\d+\s*[;,)\]]/,
    body: '两个整数相除，结果直接丢掉小数部分（1234 / 100 = 12）。协议传的是"放大 100 倍的整数"，还原时必须写成 / 100.0 触发浮点除法，否则数值会整段偏小，而且不报错，最难发现。',
    fix: '把除数写成小数（/ 100.0），或者在类型上就声明成浮点。'
  },
  {
    id: 'endian',
    title: '字节序搞反，数值差几十倍',
    pattern: /<<\s*8|>>\s*8/,
    body: '大端（高字节在前）和小端（低字节在前）读出来的数差 256 倍或更多。帧格式看着完全正常，只有数值离谱——排查时第一件事就是查字节序。',
    fix: '确认协议文档写的是"高字节在前"还是"低字节在前"，然后在代码里写死，并用一组已知数值验证。'
  },
  {
    id: 'drop-block',
    title: '丢数据时整块丢，连带丢掉真数据',
    pattern: /RemoveRange|RemoveAt|\.Remove\(|\.splice|\bdelete\b|\bdel\b/,
    body: '校验失败或者找不到帧头时，正确的做法是只丢最小单位（1 个字节 / 1 个元素），然后从头再找；整块按长度丢，会把后面真正的数据一起扔掉，现场表现是"设备明明在发，程序却一帧都收不到"。',
    fix: '丢弃时只丢 1 个单位，然后继续在剩余数据里重新扫描。'
  },
  {
    id: 'first-item',
    title: '一次拿到多条，却只用了第一条',
    pattern: /List<|\[\]|IEnumerable|ArrayList/,
    body: '返回集合的方法一次可能返回多条（多帧、多条记录、多个结果）。调用方如果只取第一条，剩下的就永远丢了，而且不会报错。',
    fix: '拿到集合后一定要遍历，循环里处理每一条。'
  },
  {
    id: 'null-ref',
    title: '没初始化就拿来用',
    pattern: /null|NullReference/,
    body: '声明了引用类型却没有 new，第一次使用就抛 NullReferenceException。读代码时看到"声明 + 后面直接调用"，要确认初始化在哪。',
    fix: '在声明处就 new 出来，或在构造函数里初始化。'
  },
  {
    id: 'bounds',
    title: '下标越界或多跑一轮',
    pattern: /\w+\[\s*\w+\s*\]/,
    body: '循环条件写 i < N 还是 i <= N，决定了最后一个元素会不会被跳过或者被多处理一次。边界错误往往只在一帧刚好到达时出现。',
    fix: '统一用"先判断长度、再取下标"的写法，并覆盖"刚好一帧""多一字节"两种边界。'
  },
  {
    id: 'swallowed',
    title: '异常被吞掉，问题被藏起来',
    pattern: /catch\s*(\([^)]*\))?\s*\{/,
    body: '空的 catch 块等于"出错了我不管"，程序继续跑，于是现场表现是"莫名其妙什么都不发生"。',
    fix: 'catch 里至少记一条日志，或者把异常继续往上抛。'
  },
  {
    id: 'magic',
    title: '魔法数字散落各处',
    pattern: /\bconst\b|\bfinal\b/,
    body: '同一个数字在多个地方硬编码，协议一改就要满工程找。',
    fix: '抽成常量，名字写清楚含义。'
  }
];

export function buildPitfalls(model) {
  const scored = [];
  for (const item of PITFALL_CATALOG) {
    const hit = searchCorpus(model, item.pattern);
    scored.push({ item: item, hit: hit });
  }
  const detected = scored.filter((s) => s.hit);
  const rest = scored.filter((s) => !s.hit);
  const ordered = [];
  for (const entry of detected) ordered.push(entry);
  for (const entry of rest) ordered.push(entry);
  return ordered.slice(0, PITFALL_COUNT).map((entry) => ({
    id: entry.item.id,
    title: entry.item.title,
    body: entry.item.body,
    fix: entry.item.fix,
    detected: Boolean(entry.hit),
    evidence: entry.hit ? [{ file: entry.hit.file, line: entry.hit.line, text: entry.hit.text }] : []
  }));
}

export function buildThreading(model) {
  const signals = [
    { re: /\basync\b/, label: 'async 异步方法' },
    { re: /\bawait\b/, label: 'await 等待异步结果' },
    { re: /\bTask\b/, label: 'Task 任务' },
    { re: /\bThread\b/, label: 'Thread 线程' },
    { re: /\block\s*\(/, label: 'lock 加锁' },
    { re: /\bMonitor\./, label: 'Monitor 锁' },
    { re: /\bConcurrent\w+/, label: '并发容器' },
    { re: /\bSemaphore\w*/, label: '信号量' },
    { re: /\bTimer\b/, label: '定时器' },
    { re: /\bThreadPool\b/, label: '线程池' },
    { re: /\bParallel\./, label: '并行计算' },
    { re: /\bvolatile\b/, label: 'volatile 易失字段' },
    { re: /\bdelegate\b/, label: '委托回调' },
    { re: /\bevent\b/, label: '事件订阅' },
    { re: /\bDataReceived\b/, label: '设备数据回调' },
    { re: /线程/, label: '注释里提到线程用法' },
    { re: /回调/, label: '注释里提到回调' },
    { re: /并发/, label: '注释里提到并发' }
  ];
  const hits = [];
  for (const method of model.methods) {
    const text = (method.signature || '') + '\n' + (method.body || '') + '\n' + (method.doc || '') + '\n' + (method.notes || []).join('\n');
    const found = [];
    for (const signal of signals) {
      if (signal.re.test(text)) found.push(signal.label);
    }
    if (found.length) hits.push({ method: method, labels: found });
  }
  const labels = [];
  for (const hit of hits) for (const label of hit.labels) if (labels.indexOf(label) < 0) labels.push(label);
  let model_ = '本工程没有发现显式的线程/异步写法：所有方法都是普通同步调用，按调用顺序一行一行往下跑。';
  if (labels.length) {
    model_ = '本工程共发现 ' + labels.length + ' 类并发相关写法：' + labels.join('、') + '。带回调/事件的入口方法通常由框架或硬件在自己的线程上触发，调用它时要注意别在同一个线程里做耗时操作。';
  }
  return { labels: labels, hits: hits, model: model_ };
}

export function buildEvidence(model) {
  const out = [];
  const push = (title, owner, kind) => {
    if (!owner) return;
    const lines = (owner.body || '').split('\n').filter((l) => l.trim());
    out.push({
      title: title,
      file: owner.file,
      line: owner.line,
      kind: kind,
      snippet: lines.slice(0, 18).join('\n'),
      signature: owner.signature || ''
    });
  };
  if (model.entry) push('程序入口：' + model.entry.name + '()', model.entry, 'entry');
  if (model.core) push('核心处理方法：' + model.core.name + '()', model.core, 'core');
  const constType = model.types.find((t) => t.fields.some((f) => f.kind === 'const'));
  if (constType) {
    const field = constType.fields.find((f) => f.kind === 'const');
    out.push({
      title: '关键常量：' + constType.name + '.' + field.name,
      file: constType.file,
      line: field.line,
      kind: 'const',
      snippet: field.name + ' : ' + field.type + ' = (见源文件第 ' + field.line + ' 行)',
      signature: field.type
    });
  }
  const dataType = model.types.find((t) => t.fields.filter((f) => f.kind !== 'property').length >= 2);
  if (dataType) {
    out.push({
      title: '关键数据结构：' + dataType.name,
      file: dataType.file,
      line: dataType.line,
      kind: 'type',
      snippet: dataType.fields.map((f) => f.name + ' : ' + (f.type || '?')).join('\n'),
      signature: dataType.kind + ' ' + dataType.name
    });
  }
  return out;
}
function findLiteralCall(model) {
  let best = null;
  for (const method of model.methods) {
    if (!/入口|演示/.test(method.layer || '')) continue;
    const lines = (method.body || '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i];
      const match = text.match(/([A-Za-z_][\w\.]*)\s*\(([^)]*)\)/);
      if (!match) continue;
      const boolLiteral = match[2].match(/\b(true|false)\b/);
      const numLiteral = match[2].match(/-?\d+/g);
      const literal = boolLiteral ? boolLiteral : (numLiteral ? numLiteral[numLiteral.length - 1] : null);
      if (!literal) continue;
      if (!best) best = { file: method.file, line: method.line + i, text: text.trim(), call: match[1], callText: match[0].trim(), literal: literal[1], owner: method.ownerName };
    }
  }
  return best;
}

export function buildRoute(model, focus) {
  const steps = [];
  const layers = model.layers;
  const bottom = layers.length ? layers[layers.length - 1] : null;
  const bottomType = bottom ? model.types.find((t) => bottom.typeIds.indexOf(t.id) >= 0 && t.fields.length > 0) : null;
  const core = (focus && focus.coreMethod) ? focus.coreMethod : model.core;
  const entry = model.entry;
  const entryType = entry ? model.types.find((t) => t.id === entry.owner) : null;
  const literal = findLiteralCall(model);

  steps.push({
    step: 0,
    title: '先别看代码',
    subtitle: '用一句话说清这个工程在干什么',
    file: entry ? entry.file : '',
    focus: entry ? entry.ownerName + '.' + entry.name + '()' : '',
    goal: '先建立整体印象，不看细节。',
    steps: [
      '只打开入口所在的那一个文件，只看入口方法（' + (entry ? entry.ownerName + '.' + entry.name + '()' : '入口方法') + '）。',
      '把入口方法里按顺序调用的方法名抄成一行：谁 → 谁 → 谁。',
      '用你自己的话说出一句：这个工程把什么变成了什么。'
    ],
    acceptance: '能说出这个工程"谁调用谁"的骨架，并指出入口在哪个文件哪一行。做不到就先别往下走。'
  });

  steps.push({
    step: 1,
    title: '读合同层：' + (bottom ? bottom.name : '数据定义层'),
    subtitle: '先把"数据长什么样"弄清楚',
    file: bottomType ? bottomType.file : (bottom && bottom.files.length ? bottom.files[0] : ''),
    focus: bottomType ? bottomType.name : '',
    goal: '这一层只回答"每个字段/常量是什么意思"，是最容易读、也最该先读的一层。',
    steps: [
      '先看常量与字段：每个名字代表什么，取值范围是多少。',
      '再看它对外提供的那几个方法：吃进去什么，吐出来什么。',
      '把它当成一份"合同"记住，后面所有层都会来遵守它。'
    ],
    acceptance: '能不看代码，复述出关键字段/常量的含义和取值范围。'
  });

  steps.push({
    step: 2,
    title: '读核心处理层（重点）',
    subtitle: core ? core.ownerName + '.' + core.name + '()' : '被调用最多的那个方法',
    file: core ? core.file : '',
    focus: core ? core.ownerName + '.' + core.name + '()' : '',
    goal: '这里是全工程最容易写错、也最值得花时间的一层。',
    steps: [
      'A 找入口：它是被谁调用的？调用发生在什么时机？',
      'B 看输入：参数是什么类型、可能是什么值、有没有可能是空。',
      'C 看分支：if / switch 在判断什么条件，判断完走哪条路。',
      'D 看输出：返回什么？有没有修改传进来的对象或自己的状态？',
      'E 看错误：出错时怎么办——是抛出去、还是记一笔然后继续？'
    ],
    acceptance: '能画出这个方法的数据流：输入 → 判断 → 输出，并说出它为什么必须这么判断。'
  });

  steps.push({
    step: 3,
    title: '读编排层：' + (entryType ? entryType.name : '入口所在类'),
    subtitle: '它通常只是"导演"，不含算法',
    file: entryType ? entryType.file : (entry ? entry.file : ''),
    focus: entryType ? entryType.name : '',
    goal: '这一层负责"按什么顺序、用什么数据"把下面几层串起来。',
    steps: [
      '看它先造了哪些对象（new 出来的都是什么）。',
      '看它按什么顺序调用下一层，每一步喂进去的数据是什么。',
      '看结果是怎么被打印或返回的。'
    ],
    acceptance: '能说出程序从哪开始、按什么顺序走、每一步的数据从哪来。'
  });

  const literalStep = {
    step: 4,
    title: '动手改一个数字验证',
    subtitle: '把"看懂"变成"真的会"',
    file: literal ? literal.file : '',
    focus: literal ? literal.call + '()' : '',
    goal: '改一个最小的地方，观察输出变化，验证你确实读懂了这一行。',
    steps: literal ? [
      '打开 ' + literal.file + ' 第 ' + literal.line + ' 行附近，把 ' + (literal.callText || literal.call + '()') + ' 里的 ' + literal.literal + ' 改成另一个值。',
      '重新运行程序，对比输出有什么变化。',
      '把改动改回去（或者保留你自己的实验版本）。'
    ] : [
      '在入口层里找一个带简单参数的调用，把其中一个常量参数改掉。',
      '重新运行程序，对比输出有什么变化。'
    ],
    acceptance: '能看到输出按预期变化，说明你真的读懂了这一行，而不是只是"看着像懂了"。'
  };
  steps.push(literalStep);
  return steps.slice(0, ROUTE_STEPS);
}

export function buildQuiz(model, concepts, pitfalls, route, threading) {
  const quiz = [];
  const entry = model.entry;
  const layers = model.layers;
  quiz.push({
    q: '这个工程的程序入口在哪个文件、哪个方法？',
    a: entry ? (entry.file + ' 第 ' + entry.line + ' 行，' + entry.ownerName + '.' + entry.name + '()') : '没有找到明显的入口方法。',
    hint: '入口是程序运行时最先执行的方法，通常叫 Main / start / run。'
  });
  quiz.push({
    q: '这个工程分成几层？每层负责什么？',
    a: layers.length ? layers.map((l) => l.name + '（' + (l.purpose || l.files.join('、') || '职责见文件头注释') + '）').join('；') : '没有解析出分层。',
    hint: '层是按"职责"划的，调用方向永远是上层调下层。'
  });
  const coreType = model.types.find((t) => t.methodCount > 0 && t.fields.length > 0) || model.types[0];
  quiz.push({
    q: coreType ? ('类 ' + coreType.name + ' 有哪些关键字段/属性？各自代表什么？') : '核心类型有哪些字段？',
    a: coreType ? coreType.fields.map((f) => f.name + ' : ' + (f.type || '?') + (f.summary ? '（' + f.summary + '）' : '')).join('\n') : '无',
    hint: '字段是"方法之间传数据的载体"，从名字就能猜出含义。'
  });
  quiz.push({
    q: '从入口到核心处理方法，一条完整调用链经过哪几步？',
    a: model.chain.map((m) => m.ownerName + '.' + m.name + '()').join(' → '),
    hint: '调用链就是"谁把活交给谁"，顺着箭头一路走到最底层。'
  });
  quiz.push({
    q: '这个工程最核心的数据结构是什么？它把数据分成哪几部分？',
    a: coreType ? (coreType.name + '：' + coreType.fields.map((f) => f.name).join('、')) : '无',
    hint: '看哪个类"只装数据、不做计算"，那个就是核心数据结构。'
  });
  quiz.push({
    q: '这个工程有没有线程/异步相关写法？入口是被谁调用的？',
    a: threading.model,
    hint: '带回调或事件的入口，通常由框架在它自己的线程上触发。'
  });
  quiz.push({
    q: '第 4 步建议改哪个地方验证自己的理解？',
    a: route.length ? route[route.length - 1].steps[0] : '在入口层改一个带简单参数的调用。',
    hint: '改一个最小的地方，看输出怎么变——这是最快确认"我真的懂了"的方法。'
  });
  const pitfall = pitfalls[0];
  quiz.push({
    q: '你觉得这个工程最容易踩的坑是哪一个？为什么？',
    a: pitfall ? (pitfall.title + ' —— ' + pitfall.body + ' 正确做法：' + pitfall.fix) : '暂无',
    hint: '坑的共同点是"不报错、只是结果不对"，所以只能靠主动验证。'
  });
  return quiz.slice(0, QUIZ_COUNT);
}

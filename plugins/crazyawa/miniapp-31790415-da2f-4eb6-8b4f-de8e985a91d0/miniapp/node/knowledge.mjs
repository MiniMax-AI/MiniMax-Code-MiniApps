/**
 * Built-in explanation library.
 *
 * Each entry keeps the three confirmed sections: 简明解释 / 示例代码 / 易错点.
 * Entries are matched against a pasted entry by keyword, so the common Java topics
 * get an instant offline answer; everything else falls back to the local Agent.
 */

export const KNOWLEDGE_ENTRIES = [
  {
    id: 'anon-inner-class',
    title: '匿名内部类',
    keywords: ['匿名内部类', '匿名类', 'anonymous inner class', 'lambda', '函数式接口'],
    anchors: ['匿名内部类', '匿名类', 'anonymous inner class', 'lambda', '函数式接口'],
    summary:
      '匿名内部类 = 没有名字的内部类，只能写在"创建对象的那一行"里，创建的同时完成"定义 + 实例化"两步。\n\n' +
      '它等价于"先写一个 implements Runnable 的类，再 new 它"，只是把两步合并成一步，用完即弃。\n\n' +
      '三个关键性质：没有构造器（构造器由编译器隐式生成）、天生是 final 不能被继承、属于非 static 内部类，所以在实例方法里可以直接访问外部类的私有成员。\n\n' +
      '捕获外部局部变量时，该变量必须 effectively final（声明后不再被修改），否则编译失败——Java 8 之前必须显式写 final。\n\n' +
      '在匿名类里 this 指向匿名类自己，外部类实例要写成 Outer.this。',
    code:
      'Runnable r = new Runnable() {          // 匿名内部类\n' +
      '    @Override\n' +
      '    public void run() {\n' +
      '        System.out.println("hello");\n' +
      '    }\n' +
      '};\n' +
      'r.run();\n\n' +
      'Runnable same = () -> System.out.println("hello");   // Lambda：等价写法',
    pitfalls: [
      '捕获的局部变量之后又被赋值 → 编译错误「捕获的变量不是 final 变量」；需要继续修改时用单元素数组或自定义类装起来。',
      '匿名类里的 this 指匿名类自己，不是外层类；访问外层实例成员要写 Outer.this。',
      '不能声明构造器，也不能在匿名类里写额外的初始化逻辑——括号里的实参是给父类/接口构造器用的。',
      '只有一个抽象方法（函数式接口）时应该直接写 Lambda；接口有多个抽象方法时才必须写匿名类。',
      '在静态方法中定义的匿名类访问不到外部类的实例成员。',
    ],
  },
  {
    id: 'reference-type-string',
    title: '引用数据类型与 String',
    keywords: ['引用数据类型', '引用类型', 'string', '字符串', '常量池'],
    anchors: ['引用数据类型', '引用类型', 'string', '字符串', '常量池'],
    summary:
      'String 是 java.lang.String，它是一个类，属于引用数据类型；Java 只有 8 种基本类型（byte short int long float double char boolean），不含 String。\n\n' +
      '引用变量里装的是对象的地址：== 比较"是不是同一个对象"，equals 比较"内容一不一样"。\n\n' +
      '字符串字面量进入常量池，同一个字面量全进程共用一个对象；new String("abc") 是堆里另开的新对象，内容相同但 == 为 false。\n\n' +
      'String 不可变：内部的 value 是 final byte[]，所以 s += "x" 不是改 s，而是造一个新对象。\n\n' +
      'String 和 int 之间没有自动装箱/拆箱，必须用 Integer.parseInt / String.valueOf 显式转换。',
    code:
      'String a = "abc";\n' +
      'String b = "abc";\n' +
      'String c = new String("abc");\n\n' +
      'System.out.println(a == b);        // true：同一个常量池对象\n' +
      'System.out.println(a == c);        // false：两个不同的堆对象\n' +
      'System.out.println(a.equals(c));   // true：内容相同\n\n' +
      'int n = Integer.parseInt("42");     // String → int\n' +
      'String s = String.valueOf(n);      // int → String',
    pitfalls: [
      '用 == 比较字符串内容，结果会因为是否走常量池而不同；比较内容一律用 equals 或 Objects.equals。',
      '在循环里用 += 拼字符串，每次都造一个新对象；循环外改用 StringBuilder。',
      '把 final 理解成"复用同一个对象"——final 只保证内容不可变。',
      '以为 String 有对应的基本类型，或者以为 String 与 int 之间能自动装箱/拆箱。',
      '混淆"引用类型"和"按引用传递"：Java 只有值传递，传引用类型时传的是引用的副本。',
    ],
  },
  {
    id: 'interface-vs-dependency',
    title: '接口继承与依赖的区别',
    keywords: ['接口', '继承', '依赖', 'implements', 'extends', 'uml'],
    anchors: ['接口', 'implements', 'extends', 'uml'],
    summary:
      '接口对接口用 extends，这是继承（is-a 子类型），一个接口可以 extends 多个接口；类对接口用 implements，是实现契约。\n\n' +
      'UML 里继承/泛化是实线加空心三角，实现是虚线加空心三角。\n\n' +
      '"依赖"是另一个概念：一个类型在方法签名、参数、返回值或局部变量里用到另一个类型，但两者没有继承/实现关系，UML 用虚线箭头表示，耦合最弱。\n\n' +
      '接口继承下来的成员包括：全部抽象方法（隐式 public abstract）、常量（public static final）、default 方法和 static 方法。',
    code:
      'interface Animal {\n' +
      '    void eat();\n' +
      '    default void sleep() { System.out.println("zzz"); }\n' +
      '}\n' +
      'interface Dog extends Animal {          // 接口继承接口：可以多继承\n' +
      '    void bark();\n' +
      '}\n' +
      'class Shiba implements Dog {             // 类实现接口\n' +
      '    public void eat()  { }\n' +
      '    public void bark() { }\n' +
      '}\n\n' +
      'interface OrderService {\n' +
      '    List<Order> findOrders(User user);  // 依赖（use-a），不是子类型关系\n' +
      '}',
    pitfalls: [
      '把"依赖"当成"继承"：依赖的类型不能直接赋值给子类型，也不产生多态。',
      '子接口的实现类必须实现所有父接口的抽象方法，漏一个就编译不过。',
      '多个父接口有同名 default 方法时，实现类必须显式重写来消歧。',
      'UML 箭头画错：接口继承接口是泛化（实线空心三角），不是实现。',
    ],
  },
  {
    id: 'upcasting-polymorphism',
    title: '向上转型与多态',
    keywords: ['向上转型', '多态', '转型', '重写', '重载', '编译期', '运行期', '动态绑定'],
    anchors: ['向上转型', '多态', '重写', '重载', '动态绑定'],
    summary:
      '向上转型就是把子类对象当作父类或接口类型来引用：编译期看左边声明的类型，运行期看右边实际的对象。\n\n' +
      '编译期决定"能调用哪些方法"——编译器只按声明类型的方法表检查，子类特有的方法（get、trimToSize）编译不过。\n\n' +
      '运行期决定"执行哪一份实现"——JVM 按对象的真实类型沿继承链找实现，这就是动态绑定（多态）。\n\n' +
      '只有被重写（override）的实例方法才有多态；static 方法、private 方法和字段在编译期就绑定，private 方法根本不存在重写。\n\n' +
      '重载（overload）的选择在编译期按声明类型决定：Collection.remove(Object) 和 List.remove(int) 用不同引用调用，结果不同。',
    code:
      'Collection<String> c = new ArrayList<>();\n' +
      'c.add("A");\n' +
      '// c.get(0);            // 编译不过：Collection 没有 get\n' +
      '// c.trimToSize();      // 编译不过：ArrayList 才有\n\n' +
      'if (c instanceof ArrayList<String> al) {   // JDK 16+ 模式匹配\n' +
      '    al.trimToSize();\n' +
      '}',
    pitfalls: [
      '以为向上转型会复制或降级对象：变量里始终装的是那个对象，只是换了个视角。',
      '用父类型引用调用子类特有方法后再抱怨"对象明明是 ArrayList"——需要向下转型并先做 instanceof 检查。',
      '认为 static 方法也会跟着实际类型走：static 方法编译期绑定，private 方法不可重写。',
      '忽略重载按声明类型选择：Collection 引用调用 remove(1) 走的是 remove(Object)，元素删不掉。',
    ],
  },
  {
    id: 'arraylist-growth',
    title: 'ArrayList 扩容',
    keywords: ['arraylist', '扩容', '容量', 'elementdata', '集合', '链表', 'linkedlist'],
    anchors: ['arraylist', 'elementdata', 'linkedlist'],
    summary:
      'ArrayList 底层是数组：初始时 elementData 指向一个共享的空数组，第一次 add 才真正建数组，长度 10。\n\n' +
      '容量满了就扩容：新容量 = max(1.5 × 旧容量, 本次实际需要的容量)。\n\n' +
      '1.5 倍够用走这一支；不够用就以本次实际需要的量为准——这正是 addAll 能一次到位、不做多次扩容的原因。\n\n' +
      '批量添加用 addAll 优于循环 add；知道大概规模就直接给初始容量 new ArrayList<>(1000)。',
    code:
      'private void grow(int minCapacity) {         // JDK 8 ArrayList\n' +
      '    int oldCapacity = elementData.length;\n' +
      '    int newCapacity = oldCapacity + (oldCapacity >> 1);   // 旧容量的 1.5 倍\n' +
      '    if (newCapacity - minCapacity < 0)\n' +
      '        newCapacity = minCapacity;                        // 装不下就以实际为准\n' +
      '    if (newCapacity - MAX_ARRAY_SIZE > 0)\n' +
      '        newCapacity = hugeCapacity(minCapacity);\n' +
      '    elementData = Arrays.copyOf(elementData, newCapacity);\n' +
      '}',
    pitfalls: [
      '以为初始容量是 0，或把"数组长度 10"当成"元素个数"——size 才是实际元素个数。',
      '以为 1.5 倍是固定不变的规则：批量添加时以本次实际需要的量为准。',
      '在循环里反复 new ArrayList<>() 或小批量 addAll，导致不必要的扩容与数组复制。',
      '用 LinkedList 做按下标频繁读取的列表：LinkedList 按下标查询是 O(n)，ArrayList 是 O(1)。',
    ],
  },
  {
    id: 'double-brace-init',
    title: '双大括号初始化',
    keywords: ['双大括号', '初始化块', '实例初始化块', 'dto', '匿名子类'],
    anchors: ['双大括号', '初始化块', '实例初始化块', '匿名子类'],
    summary:
      'new X() {{ ... }} 是一种匿名子类写法：外层大括号是匿名类体，内层大括号是实例初始化块，在构造完成后、正式使用前执行一次。\n\n' +
      '效果上等同于"创建完对象立刻调一次 setter"，但它生成的是一个继承出来的子类，可读性差。\n\n' +
      '它和同值的普通对象是相等的（equals/hashCode 一致），类也只在声明处生成一次，不会每次执行都新建类。\n\n' +
      '真正的毛病是语义和可读性：初始化块在构造期执行，父类构造有副作用时容易出意外；DTO 实现 Serializable 时还会有序列化警告。',
    code:
      '// 反模式：双大括号\n' +
      'UserDTO dto = new UserDTO() {{\n' +
      '    setName(name);\n' +
      '}};\n\n' +
      '// 推荐：普通写法\n' +
      'UserDTO dto = new UserDTO();\n' +
      'dto.setName(name);',
    pitfalls: [
      '双大括号初始化会继承出一个匿名子类，代码里放进 Set/Map 时容易让人误解对象类型。',
      '父类构造里有副作用时，实例初始化块的执行时序可能出乎意料。',
      '依赖双大括号的"顺带赋值"风格，重构和代码审查都容易误读。',
    ],
  },
];

/** Normalise text for keyword matching. */
function normalize(text) {
  return String(text ?? '').toLowerCase().replace(/\s+/g, '');
}

/**
 * Find the best matching library entry for a piece of content.
 *
 * The match is deliberately strict: one common word inside a long body
 * (equals, 集合) must never drag an unrelated explanation onto an entry.
 * A keyword found in the title counts for much more than one buried in the
 * body, and a body-only match needs several distinct keywords before it counts.
 * Returns null when nothing matches, so the caller can fall back to the Agent.
 */
export function findKnowledgeEntry(title, body) {
  const normTitle = normalize(title ?? '');
  const normBody = normalize(body ?? '');
  if (!normTitle && !normBody) return null;

  let best = null;
  let bestScore = 0;
  for (const entry of KNOWLEDGE_ENTRIES) {
    const anchors = entry.anchors ?? entry.keywords;
    const anchored = anchors.some((keyword) => {
      const needle = normalize(keyword);
      if (!needle) return false;
      return normTitle.includes(needle) || normBody.includes(needle);
    });
    if (!anchored) continue;

    let score = 0;
    let titleHits = 0;
    let bodyHits = 0;

    for (const keyword of entry.keywords) {
      const needle = normalize(keyword);
      if (!needle) continue;
      const specific = needle.length >= 4;
      if (normTitle.includes(needle)) {
        score += specific ? 4 : 3;
        titleHits += 1;
      } else if (normBody.includes(needle)) {
        score += specific ? 2 : 1;
        bodyHits += 1;
      }
    }

    const matched = score >= 4 && (titleHits > 0 || bodyHits >= 3);
    if (matched && score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  return best;
}

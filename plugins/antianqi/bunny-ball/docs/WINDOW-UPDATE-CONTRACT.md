<!-- 本文件已脱敏：宿主安装路径、宿主内部模块与资源名、本机绝对路径均已替换或移除。 -->

# MiniApp / 宿主「窗口更新」正式契约（读宿主源码得出）

> 2026-11-30 · 任务 130 · 起因：老板「慢慢拖会有抖动，拖快了反应更明显」
> 宿主实现位置：`<宿主安装目录>\resources\宿主安装包`（宿主安装包体积较大）
> 本文所有结论都给出**出处位置**，不是推断。

## 0. 一句话结论

宿主对 `window.update` **没有任何节流、没有合帧、没有过期丢弃、没有序号**；
它把每条补丁**同步**地在主进程上落地，并且**每条补丁都带上 x/y/width/height 一起下发**。
⇒ **「位置与尺寸分开下发」「缩放放大位移」这两条社区规律在我们这儿都不成立**；
真正打架的是：**我们每帧都重复声明 `alwaysOnTop` / `clickThrough`**，
宿主因此每帧多做两次**整窗级**原生窗口操作（自绘无边框 ⇒ 看得见的重绘），
落地被拖慢 ⇒ 窗口永远落后指针一整轮 ⇒ 老板看到的「抖」。

---

## 1. 正式契约（六条）

### ① 调用路径：一次 `invoke`，主进程**同步**落地

| 环节 | 位置 |
|---|---|
| 客户端 API | `window.miniapp.window.update(patch)` |
| preload 桥 | `dist/main/modules/browser/miniapp-host-preload.js` → `ipcRenderer.invoke` |
| 主进程入口 | `dist/main/ipc/miniApp.ipc.js:222` → `ipcMain.handle(MINIAPP_WINDOW_UPDATE)` |
| 参数校验 | `isRecordWithOnlyKeys(request, ['patch', 'userActivated'])`（同文件 :223） |
| 补丁白名单 | `@mavis/shared/dist/miniapp-surface.js:1391` `parseMiniAppWindowPatch` |
| 落地 | `dist/main/modules/browser/miniapp-window-handle.js:applyToWindow` |

### ② 频率上限：**没有**

宿主没有任何节流/限频/合帧。**我们发多快，宿主就做多快**。
⇒ 拖拽期间每帧发一次就是每帧让宿主做一次原生窗口操作。

### ③ 合帧要求：**没有**（⇒ 合帧是客户端的责任）

宿主不合并补丁，也不会丢弃中间的旧值。
⇒ 「一个动画帧最多一次、只发最新值」必须由客户端保证。

### ④ 顺序保证：**按到达顺序落地，且只在「一次只允许一个在途」时才有意义**

- `ipcMain.handle` 的 handler 内部 `applyToWindow` **同步**执行 ⇒ 同一时刻不会有两条补丁交叉落地。
- 但如果客户端**同时**发多条，宿主就会按到达顺序逐条落地，
  于是**旧补丁可能在新补丁之后落地**（真机上就表现为窗口先变大再突然缩回去）。
- ⇒ 客户端必须「一次只允许一个在途」＋「只发最新值」，
  宿主没有 `seq` 字段可用（见 ⑥）。

### ⑤ 落地做了什么（**一次补丁 = 1~4 次原生窗口操作**）

`applyToWindow`（`miniapp-window-handle.js`）：

1. `window.getContentBounds()` 取当前几何；
2. `hasMinimumVisibleArea(target, currentWorkAreas(), 40)` —— **每次都调 `screen.getAllDisplays()`**
   （`dist/main/modules/window-state/displays.js`）做可见性校验；
3. `window.setContentBounds(target)` —— **一次设齐 x/y/width/height**（**不是**先移后改大小）；
4. `window.setAlwaysOnTop(fields.alwaysOnTop)` —— **只要补丁里带了这一项就调**；
5. `window.setIgnoreMouseEvents(fields.clickThrough, { forward: true })` —— 同上；
6. `window.setSkipTaskbar(fields.skipTaskbar)` —— 同上。

⚠️ 我们是 `frame:false` + `transparent:true` 的**自绘**浮窗
（`miniapp/miniapp.json` 的 `surface.window`）⇒ 第 4/5 步各自都会引发**整窗重绘 + z 序重排**。
**每帧重复带上这两个标志 = 每帧多两次整窗级原生操作。**

### ⑥ 补丁字段是**白名单** ⇒ **加不了序号**

`parseMiniAppWindowPatch`：未知键 ⇒ `invalid_request`；
构造期专属键（`frame`/`transparent`/`minWidth`/`minHeight`）⇒ `not_permitted`。
允许的键只有：`mode,width,height,x,y,visible,resizable,alwaysOnTop,clickThrough,skipTaskbar`。

⇒ **「给更新加单调序号让宿主丢弃过期更新」这条路走不通**（会直接被拒）。
序号只能记在**客户端自己这边**（本轮做法：`winUpdateSeq`，只写进 trace，不进补丁），
「旧值会不会后到」由客户端的「一次只允许一个在途 + 只发最新值」来保证，
再由判据台用这个序号来验。

### ⑦ 坐标与 DPI：**全程 DIP（CSS 像素），不做任何换算**

| 环节 | 单位 |
|---|---|
| 页面 `event.screenX/screenY` | DIP |
| `setContentBounds` / `getContentBounds` | DIP |
| `screen.getAllDisplays().workArea` | DIP |

⇒ 客户端拿 `screenX` 去算窗口位置**不需要乘除 devicePixelRatio**。
本机实测 `GetDpiForSystem() = 96`（**缩放 100%**，DIP == 物理像素），屏幕 2560×1440 / 工作区 2560×1392。

---

## 2. 我们跟契约打架的地方（文件:行）

真源：`miniapp/client/index.html`（下同）。

| # | 位置 | 冲突 | 本轮改法 |
|---|---|---|---|
| C1 | `updateWindow()`（原 :4193 附近） | 每条补丁都带 `alwaysOnTop:true` + `clickThrough:false` ⇒ 宿主每帧多做两次整窗级原生操作 | **标志解耦**：值没变就不带（`BB_PIPE.slimPatch`） |
| C2 | `sizePumpSend()` | ack 回来就立刻补发 ⇒ 同一帧里可能发两次 | **ack 后补发推到下一帧 + 帧闸**（一帧最多一次） |
| C3 | `onDidChangeState` 回调 | 宿主每次 apply 成功都会把状态**推回来**（宿主契约明写）⇒ 页面拿它重推导形态 ⇒ 可能再发一次 ⇒ 自激 | **回声识别**：几何 == 我们刚发的那一档 ⇒ 不回应（`BB_PIPE.isOwnEcho`） |
| C4 | 出站更新无序号 | 宿主不给序号字段（见 ⑥）⇒ 旧值后到只能靠客户端自律 | 客户端单调序号 + 「一次只允许一个在途」 |
| C5 | 拖拽期间 `win.ok` 埋点没有序号/帧号 | 判据台无法证明「没有过期落地」「一帧最多一次」 | `win.ok` 埋点补 `seq/frame/sentAt` |

**不是冲突的地方（已核对，别再改）**：
- 位置与尺寸**一次带齐**（`updateWindow({width,height,x,y,...})`）✔ 社区规律 1 的「分开下发」不成立。
- 宿主也是**一次 `setContentBounds` 设齐四个值** ✔ 不存在「先移后改大小」。
- 本机缩放 **100%**（SystemDpi=96）⇒ 不存在 150% 下的位移放大 ✔。
- 两处 `resize` 监听都**不回发**窗口更新（`whenViewportReady` 只等视口；另一处只记诊断计数）✔ 社区规律 2 不成立。
- `syncThinGeometry` / `setThinForm` 拖拽期间已跳过 ✔。

---

## 3. 抖动的确切机制（真机 trace 实测）

采样：`live-drag-20261130-1414.json`（60s / 2416 事件 / 22 段拖拽 / 513 次 grip.move / 280 帧 win.ok）。

- 宿主落地耗时：p50 **23ms** / p90 **181ms** / p99 **275ms** / max **306ms**。
- 指针侧：513 次 pointermove / 12.1s ≈ **42 次/秒**；出站更新只有 **9.3 次/秒**。
- ⇒ **窗口永远落后指针一整轮**，落后量 = 指针速度 × 落地延迟：
  慢拖约 40px/帧、快拖可到 **200px+ 一帧**（实测有一帧从 763px 宽直接掉到 541px，222px）。
- **「快拖更明显」**：落地延迟是**固定成本**（宿主主线程同步做 1~4 次原生窗口操作），
  指针越快，同样的延迟摊到的位移越大 ⇒ 每次落地跳得越远 ⇒ 越拖越离谱。
- **「慢拖也抖」**：落地是**离散跳变**，不是连续跟随 ⇒ 哪怕每帧只差 20px，
  视觉上也是一格一格 ⇒ 抖动。

⇒ 两条同时成立的根因：**落地延迟被我们自己的重复标志放大**（规律 3 的量化），
以及**更新粒度粗于指针粒度**（每帧最多一次 + 一次只在途）。

---

## 4. 本轮的改法（只动「更新管线」，不动尺寸公式与锚定）

1. **标志解耦**：`BB_PIPE.slimPatch` —— 只有值真的变了才带 `alwaysOnTop`/`clickThrough`。
   ⇒ 稳态下每条补丁只剩 **1 次**原生窗口操作（`setContentBounds`）。
   置顶由 1.2s 的 `ensureTopmost` 看门狗单独续命（它不带几何 ⇒ 不触发 resize）。
2. **一帧最多一次出站**：ack 回来后补发**推到下一帧**，再加一道帧闸（同帧号只准一次）。
   松手时的最终提交 `sizePumpForce` 放行（帧闸不能吃掉最后一档）。
3. **回声抑制**：宿主推回来的几何 == 我们刚发的那一档 ⇒ 认成回声 ⇒ **不拿它重推导形态/几何**。
4. **过期更新**：客户端单调序号（只记客户端，不进补丁）+「一次只允许一个在途」+「只发最新值」。
5. **诊断**：`win.ok` 埋点补 `seq`/`frame`/`sentAt`/`dropped` ⇒ 判据台可验。

---

## 5. 判据（都在 `tools/window-update-pipeline-check.mjs`，真机判定接在 `tools/live-drag-trace-judge.mjs`）

| 判据 | 函数 | 抓什么 |
|---|---|---|
| ④ | `dragUpdateRate` | 出站速率上限 + **一个动画帧最多一次** |
| ⑤ | `noStaleLanding` | **没有过期更新后到**（落地序号单调递增） |
| ⑥ | `noEchoRevert` | **没有 resize 回声/过期导致的尺寸回退** |
| ⑦ | `nativeOpsPerUpdate` | 每条出站补丁的**冗余原生窗口操作数 = 0** |

负向注入（都**真能 fail**，见自检 `[130]`）：
拆掉「一次只允许一个在途」⇒ ⑤ 判不过；
拆掉「一帧最多一次出站」⇒ ④ 判不过；
拆掉「标志解耦」⇒ ⑦ 判不过；
手造「指针要更宽、窗口反而变窄」的记录 ⇒ ⑥ 判不过。

真机采样工具：`tools/live-drag-sampler.mjs`（**只读**轮询 `state.json`，不注入任何输入）。

⚠️⚠️ **判据台入口：认 sidecar 目录，不认 `--state`**（2026-11-30 · 任务 133 实测）：

```powershell
node tools/live-drag-trace-judge.mjs --traces <本机用户目录>\.minimax\v2\plugin-data\liveboards\bunny-ball\traces
```

原因：`state.json` 的 `windowState` **只有一个槽位**，兄弟实例（面板页 / 浮窗页 / 旧实例）
互相覆盖 ⇒ **当前实例一上报就把上一段拖拽冲掉**（实测读出来只剩 6 条 ⇒ 判据台退出码 2）。
服务端现在**按实例各写一份 sidecar**（`<liveboard>/traces/<instanceId>.json`）⇒ 互不覆盖。
（`--state` 现在会自动回退到 sidecar，但**首选入口仍是 `--traces`**。）

⚠️ **任务 132 的三处守卫（`ensureTopmost` / `reclaimTopmost` / `setClickThrough`）是回归护栏，不是本轮解药**：
核对方独立从真机 trace 读到，**修复前拖拽区间的出站补丁就只带 `width/height/x/y`**
（`dropped="alwaysOnTop,clickThrough"`）⇒ **修复前拖拽区间的整窗级原生操作本来就是 0**。
⇒ 老板看到的抖 = **① 几何台阶（可见边＝原生窗边，落地率被宿主限在 41~43 次/秒）**
　　**+ ② 常驻动画/模糊每帧重画（这轮已冻结）**。守卫防的是**回归**（别把标志又塞回拖拽补丁里）。

---

## 6. 任务 132 补完的契约条款（2026-11-30 · 拖拽抖源第二轮）

### ① 落地延迟的**硬上限 ≈ 41 次/秒**

宿主 `宿主应用补丁的函数`（`宿主内部模块`）对每条几何补丁
**同步**做三件事：`getContentBounds()` → `currentWorkAreas()`（`screen.getAllDisplays()`）→ `setContentBounds()`。
真机实测这条链固定 **~23ms**（200×200 空窗口与 528×800 拖拽中都是 23~24ms ⇒ **与内容/尺寸无关**）
⇒ **契约上限 ≈ 1000/23 ≈ 43 次/秒**。

旧管线每循环多等一个 rAF（ack 回来后推到下一帧才补发）⇒ 只跑到 **~29 次/秒**。
任务 132 改成「ack 回来**立刻补发**」⇒ 沙箱实测 **42.2 次/秒**（宿主上限 ~41~43）。

### ② 每条补丁的**原生窗口操作数 = 1 + 标志声明次数**

`applyToWindow` 里：`fields.alwaysOnTop !== undefined` ⇒ `setAlwaysOnTop()`（z 序重排 ⇒ 整窗重绘）；
`fields.clickThrough !== undefined` ⇒ `setIgnoreMouseEvents()`（改扩展样式 ⇒ 又一次整窗重绘）。
⇒ **标志没变就别带**（客户端 `BB_PIPE.slimPatch` 负责）⇒ 每条补丁只剩 1 次 `setContentBounds`。

### ③ 拖拽期间**原生窗口操作数必须 = 0**（几何本身除外）

置顶续期 / 置顶抢回 / 穿透切换，每一种都是一次**整窗级**原生操作（自绘无边框 ⇒ 看得见）。
⇒ 拖拽期间这三类一律不许发起 ⇒ 守卫放在 `ensureTopmost` / `reclaimTopmost` / `setClickThrough` **函数里**
（这样宿主回推路径 `ensureTopmost('state')` 也一起被拦住）。

### ④ 「抢回置顶」会**可见地一沉一弹**

`reclaimTopmost` 老口径是「先撤一次置顶、隔 60ms 再置回来」⇒ 窗口真的离开置顶带 60ms。
⇒ 拖拽结束那条恢复路径改走**单次非 toggle 恢复**（只发一次 `alwaysOnTop:true`），
探针时点从 `[300,1200]` 挪到 `[900,2000]` ⇒ 不再砸在老板松手那一帧。

### ⑤ 坐标/DPI 口径不变

一律 DIP（`setContentBounds` / `getContentBounds` / `screen.getAllDisplays()` 都是 DIP，
页面的 `screenX/screenY` 也是 DIP）⇒ 不做 dpr 换算（本机 SystemDpi=96 ⇒ DIP==物理像素）。

### ⑥ 观测口的合同（任务 132 新增）

- 拖拽埋点缓冲 2000 条，且裁剪时**保住 `grip.down`/`grip.up`/`grip.cancel`**；
- 置顶留痕 400 条，且裁剪时**保住 `reason` 里带 `drag` 的条目**（否则隔几分钟再读就查无此项）；
- 服务端**按实例各写一份 sidecar**（`<liveboard>/traces/<instanceId>.json`）⇒ 兄弟实例不再互相覆盖；
- 判据台按实例隔离（`splitByInstance` + `pickDragInstance`），拖拽段**切到 `grip.up` 为止**
  （切到数组末尾会把老板随后的拖球算成「松手后补跳」⇒ 假红）。

### ⑦ 归因结论（真机实测，2026-11-30 20:22 那次拖拽）

`tools/live-repaint-sampler.ps1`（PrintWindow 抓帧，不抢前台、不改 z 序）+ `tools/live-repaint-judge.mjs`：

| 分类 | 拖拽区间（4s / 26 帧） | 空闲基线 |
|---|---|---|
| ① 矩形跳变（几何台阶） | 16 帧（**64.0%**） | 0 |
| ② 矩形不变但像素剧变（闪） | 9 / 9 帧 = **100.0%** | 611 / 772 = **79.1%** |
| ③ 两者同时变 | 多数帧 | — |

⇒ **老板看到的「抖」= 几何台阶 + 内容重绘两件事叠加**，两者都存在：

- **台阶**：落地 ~7 次/秒，每步 p50 11px / p90 92px / max 150px
  （可见边 = 原生窗边 ⇒ 台阶是这条契约的固有代价，只能靠提高落地率把步长缩小）；
- **重绘**：**矩形没变时像素仍然 100% 在变** ⇒ 常驻动画（`glow-breathe 6.4s` / `bunny-think 3.2s`）
  + `filter: blur(3px)` 每帧重画 ⇒ 任务 132 改成「拖拽期间冻结动画 + 摘掉 blur」。

---

## 7. 任务 133 / 134 的口径修正（2026-11-30 · 核对反馈第二轮）

### ① 判据⑨「拖拽期间不续置顶」：**观测口覆盖才判**

- **记录侧补缺**：`reclaimTopmost` 以前只写通用 `trace`，**不进 `topmostTrace`**
  ⇒ 「抢回置顶」这类整窗级原生操作在观测口里是**隐形**的（视野比实现小 ⇒ 假绿）。
  现在它也写 `topmostTrace`（`kind: 'reclaim'`），且写在**拖拽守卫之后**。
- **判读侧**：`topmostPausedDuringDrag` 的「松手补置顶」这条**只在观测口覆盖了拖拽窗口时才判**：
  - 覆盖 = 留痕里有落在拖拽窗口附近的东西（拖之前就有 / 拖拽窗口里有 / 数到了 `drag-end`）；
  - **只有拖完之后才有的留痕**（老 trace 的典型形态：服务器那时还没收这个字段 ⇒ 客户端一直发、
    服务端一直丢 ⇒ 直到新版本上线才第一次落盘）⇒ 拖拽窗口**压根没被观测到**
    ⇒ 「没观测到」**不是**「没补」⇒ 判「**不可判**」，**不判红**。
- **新增⑮（源码级，不依赖 trace ⇒ 老板还没拖也能判）**：
  `onSizeGripUp` 里必须有 `ensureTopmost('drag-end')`；`ensureTopmost` / `reclaimTopmost`
  必须有 **sizeDrag 守卫**；`reclaimTopmost` 必须写 `topmostTrace`。
  ⚠️ 判的是**真代码**：先**剥注释**再判 —— 客户端那段注释里恰好写着「sizeDrag」，
  不剥注释就会**假绿**（这轮真抓到了）。

### ② 判据⑭「拖拽期间无谓重绘」：**拖拽段 vs 空闲段**

- `classifyRepaint` 现在自动切段：**拖拽段** = 第一次几何跳变 ~ 最后一次几何跳变（前后各留 1 帧）；
  **空闲段** = 窗口里剩下的帧。
- 判读：拖拽段的重绘占比 vs **同一窗口空闲段**（没有就用 `--idle` 文件）的基线。
- **窗口内压根没拖过（几何跳变 0 帧）⇒ 这批数据只能当空闲基线 ⇒ 不判红**
  （旧口径会把空闲基线当成「拖拽期重绘」⇒ 假红 = 判据口径错，不是产品缺陷）。
  实测：20:44–20:54（3858 帧）与 20:50–21:05（5782 帧）两个窗口**都没有拖拽**
  ⇒ 空闲基线 86.2% / 85.3%（对照 79.1%）⇒ 这就是老板说的「不间断地闪」的来源。

### ③ 像素采样器改成**流式落盘**

`tools/live-repaint-sampler.ps1` 现在**每帧 flush 到磁盘**（原来要跑满整个窗口才写一次）
⇒ 老板拖完就能立刻读那一段，不必等窗口结束。

### ④ **一条命令读数**（任务 135）

`tools/live-drag-report.mjs`：老板拖完 → 主对话跑这一条，输出**验收要的三分类**
（矩形跳变占比 / 矩形不变帧重绘占比 vs 同窗口空闲基线 / 落地率与落地延迟分布）+ 台阶 Δw/Δh 分位 + 松手补跳。
它会**确保像素采样器在跑**（流式落盘 ⇒ 看文件 mtime；没在跑就现起一个 90 分钟窗口）。

⚠️ **判据台本轮修了个真 bug**：`classifyRepaint` 原来**先按时间窗过滤、再比较相邻帧**
⇒ 窗口第一帧的几何跳变被吃掉 ⇒ **台阶漏算**。现在**先在全序列上比较、再按窗口取统计**
（回归验证：用 20:22 那次真机数据复现出历史数字 64.0% / 8.2 次/秒 / p50 128ms / Δh p50 11px）。

### ⑤ 拖拽期间服务端**不 spawn PowerShell**（任务 133）

- 客户端拖把手开始/结束各 POST 一次 `/api/window-drag {dragging:0|1, instanceId}`；
- 服务端把标志**只放内存**（不落盘 ⇒ 重启后复位，最多多做一次只读枚举，无害）；
- `/api/float-window/occlusion` 在拖拽期间**提前 return**（不调用 `probeOcclusion` ⇒ 不 spawn）；
- ⚠️ `/api/window-drag` **绝不触发 SSE 广播**（拖拽期间不能因此把消息区重画一遍）。


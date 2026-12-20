# 茶米元旦英语闯关（`charmmy-word-quest-miniapp`）

[English](./README.md) | 简体中文

手绘涂鸦风的元旦主题英语闯关游戏：看底部的英文句子，找到举着正确单词的怪兽，用茶米的大红笔砍倒它。

## 玩法

- 共四关，每关 6 题，满分 12 颗星：
  1. 跨年集市：易混动词（borrow / lend、look / watch / see、say / tell、spend / cost）。
  2. 雪夜公园：长得像、意思近的词（quiet / quite、lose / loose、advice / advise、accept / except）。
  3. 烟花河畔：高频短语（give up、put off、look forward to、set off、count down）。
  4. 零点倒计时：BOSS 战，考时间介词和感叹句，每答对一题撕掉旧日历一页。
- 砍错了，怪兽会翻牌显示它那个词的中文意思，然后变成狂暴怪追你。
- 每关 2 次提示，可翻开所有选项的中文意思。打小怪攒满能量条可放「旋风笔」清场；地上的热茶回血。
- 结算页有正确率、用时和错题本，点一行句子可以再听一遍发音；打败 BOSS 后有证书和新年烟花。
- 老师模式可一次解锁全部关卡。
- 操作：WASD / 方向键移动，J / 空格 / 点鼠标砍（按住连砍），K / Shift 冲刺，L 旋风笔，H 提示，Esc 暂停；触屏设备用屏幕上的摇杆和按钮。
- 英语配音、音效和背景音乐都内嵌在页面里，不需要联网。

## 安装

把这个目录（或它的 ZIP）交给 MiniMax Code 里的 Agent，让它安装这个轻应用。包本身可直接运行，
宿主不安装依赖、不执行构建。

## 打开

让 Agent 打开“茶米元旦英语闯关”，或从轻应用入口打开。

## 网址参数

页面在 `/game` 路由上会读取网址参数：

- `?level=3` 直接开始第 3 关，即使它还没解锁；`?level=3&intro` 先显示这一关的说明。
- `?state=levels` 打开选关页，`?state=ending` 直接到结尾。

## 测试环境

- MiniMax Code 3.1.27，Windows（内部版本 10.0.26300），页面在文件面板里以 725x779 CSS 像素打开。
- 已实测：本地发布与运行时就绪；页面加载无控制台报错，除页面本身和内嵌字体外没有其他请求；
  键盘开始、关卡说明、进入游戏、移动、攻击和暂停（在删除调试入口之前跑的；删除后重新确认了
  加载和开始到关卡说明）。
- 未实测：触屏操作、鼠标点击攻击、第二到第四关和结尾、音频输出，以及进度在轻应用重启后是否保留。
- 已知限制：在被判定为触屏的宿主上，面板高大于宽时页面会画出自己的“把手机横过来”遮罩。

## 数据与访问

- 文件：只读取包内自己的 `miniapp/client/index.html`，不写入任何文件。
- 网络：不访问。字体、音频和配音都内嵌在页面里。
- 进程：除自身的 Node HTTP 服务外不启动其他进程。
- Agent 轮次、会话、工具、Connector、麦克风、摄像头、通知、宿主导航读取、文件后缀处理：都没有。
- 状态：游戏进度（已解锁关卡、星级、老师模式、音效与音乐开关）保存在页面的浏览器本地存储里，
  键名 `chami_newyear_quest_v1`；Node 服务不保存任何数据。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  轻应用声明
miniapp/miniapp.json          载荷范围、Node 入口、页面路由
miniapp/client/index.html     /game 提供的单文件游戏页面
miniapp/node/server.mjs       Node 入口：start(context) -> { dispose }
icon.png                      插件图标
```

游戏源码不在这个包里，页面是打包后的单文件。

## 第三方素材

- `miniapp/client/index.html` 内嵌了四款字体：Patrick Hand、Kalam、小赖字体（Xiaolai）、站酷快乐体（ZCOOL KuaiLe），均以 SIL Open Font License 1.1 发布（https://openfontlicense.org）。

## 许可证

[MIT](./LICENSE)

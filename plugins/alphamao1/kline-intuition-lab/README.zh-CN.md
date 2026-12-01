# K线价格行为实战台 (`kline-intuition-lab`)

面向 A 股交易者的价格行为训练台：用真实日线回放，让你逐根 K 线自己下判断，再和同一套规则下的机器决策对账。

它面向那些想练"读图练不出来"的那一项能力：在不确定中逐根 K 线做决策，事后发现自己判断得准不准。

[English](./README.md) | 简体中文

## 它能做什么

- **闯关模式** — 5 关连续盲判对决。每根 K 线你决定买、卖或空仓；机器在同一套规则下（T+1 锁定、单边 0.075% 手续费、10% 颗粒度调仓）同时决策，并在你亮牌之后才亮自己的牌，保证对决公平。
- **形态练习** — 按 5 大价格行为母题（强趋势回踩、区间震荡、假突破、关键位反转、趋势加速）刻意练习，正反形态对比呈现。
- **PA-LightGBM** — 用 20 维纯价格行为特征训练梯度提升模型，逐日给出 0~100 的多头胜算分，并用 TreeSHAP 输出中文归因，指出是哪几根 K 线驱动了这个分数。
- **赛后复盘** — 一局结束后给出价格行为结构诊断、操作诊断与机器学习对照复盘；错题自动进错题本，也可以把准备好的深度复盘提问交给 Agent。
- **动态出题** — 连接 iFinD 连接器后，可拉取任意 A 股日线历史，为该标的实时生成新关卡。

## 为什么有用

事后看图很容易：趋势走出来之后，每一个形态都显得理所当然。这个应用补的是**不确定性下的决策质量**——去掉后视镜，逼你在每根 K 线上先落子，再留下判断记录并可以量化复盘。5 大母题雷达把"感觉不准"变成下一周可以针对性补练的具体短板。

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 插件目录，命名为 `kline-intuition-lab/`（默认 `~/.minimax/plugins/kline-intuition-lab/`，具体路径见仓库根 README 的 Install 说明）。重启 MiniMax Code 后，让 Agent 执行"打开 K线价格行为实战台，开始一局 5 关连续盲判对决。"

闯关模式、形态练习、PA-LightGBM 打分和赛后复盘**开箱即用，无需联网**。只有**动态出题**需要额外配置，见下文。

### 可选：接入 iFinD 动态出题

动态出题需要两样东西：

1. 在 MiniMax Code 中连接 **iFinD** 插件，应用通过宿主连接器拉取日线历史。
2. 本地 **Python 3** 环境并安装 `numpy`、`pandas`、`lightgbm`——关卡生成与 LightGBM 推理在 Python 侧运行。若 `python` / `python3` 不是你想用的解释器，可用 `MINIAPP_PYTHON` 指定。

两者不齐时，其余模式照常可用；请求动态关卡时应用会明确说明原因。

## 测试环境

- MiniMax Code 3.1.19 / Windows 11。由本目录安装、经 Agent 打开、页面正常渲染；使用内置数据跑通了闯关模式、形态练习与赛后复盘。
- 动态出题在同一台机器上连接 iFinD 账号实测通过。
- 环境中的 Python 3 已安装 `numpy`、`pandas`、`lightgbm`。

## 数据与访问

- **读取文件：** `miniapp/` 下的随包资源（客户端构建产物、内置关卡池 `miniapp/node/data/curated_levels.json`，以及沪深 300 参考历史 `miniapp/node/data/hs300.csv` 与 `miniapp/node/data_v2/000300.SH_hs300.csv`）。
- **写入文件：** 不写入包内。战绩、母题雷达、错题本与自定义关卡写入宿主分配的 `dataDir`，分别为 `pa_matches.json`、`pa_records.json`、`pa_wrongbook.json`、`custom_levels.json`，采用原子写（临时文件 + rename）。
- **网络：** 应用自身不发起网络请求。动态出题通过宿主连接器调用 iFinD 行情工具（`hostConnectorAccess.providers: ["thsifind"]`），凭据始终留在宿主侧。
- **进程：** 动态出题与模型推理会拉起本地 Python 解释器（`python` / `python3`，或 `MINIAPP_PYTHON`）。离线模式不拉起任何子进程。
- **Agent 调用：** 不会主动发起。应用只在你要的时候生成一段复盘提问文本交给 Agent。
- **读取会话：** 不读取，未声明 `agentAccess`。
- **调用工具：** 仅上述 iFinD 行情工具，且只在动态出题时使用。
- **麦克风、摄像头、通知：** 均未使用。
- **宿主导航：** 不读取，未声明 `hostAccess`。
- **状态存放：** 全部持久化状态位于宿主分配的 `dataDir`。

## 文件说明

```text
.minimax-plugin/plugin.json        插件清单
package.json                       Mini App 声明
miniapp/miniapp.json               载荷根目录、Node 入口、页面路由
miniapp/client/index.html          /dashboard 提供的页面
miniapp/client/assets/             客户端构建产物（无外部 CDN）
miniapp/node/server.mjs            Node 入口：提供页面与 API
miniapp/node/engine.mjs            游戏引擎：逐根 K 线规则与裁决
miniapp/node/rules.mjs             母题体系与计分常量
miniapp/node/review.mjs            复盘文本与 Agent 复盘提问
miniapp/node/store.mjs             dataDir 内的持久化状态
miniapp/node/pa_levels.mjs         关卡组装与打分辅助
miniapp/node/custom/ifind.mjs      iFinD 拉取与动态关卡生成
miniapp/node/custom/levels_helper.py  关卡生成调用的 Python 助手
miniapp/node/custom/host-connector-value.mjs  宿主连接器返回值解码
miniapp/node/py/                   价格行为特征、LightGBM 引擎、关卡扫描器
miniapp/node/data/                 内置关卡池与沪深 300 参考历史
icon.png                           插件图标
```

## 许可

[MIT](./LICENSE)

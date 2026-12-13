# 执行模型比较台

[English](README.md) | 简体中文

在同一指导模型下比较多个候选执行模型：录入候选、任务类型、评价维度及其权重，逐项手动打分并填写备注；应用生成对比表、加权排序、每个模型适用的任务，以及从主力切换出去的条件，并把每一轮定稿沉淀成可复用的选择规则。

它只处理你手动输入的内容：不调用模型接口，不读取实时价格，也不导入评测结果。

## 安装

把本目录（含隐藏的 .minimax-plugin 目录）复制到 MiniMax Code 的插件目录，目录名为 miniapp-8f9e6317-7549-466c-886a-c9055decd318（默认在 ~/.minimax/plugins/ 下），重启 MiniMax Code 后让 Agent「打开执行模型比较台」。

## 计分口径

- 每个维度按 0–10 分打分；权重取 0–100，按比例归一，不要求合计正好 100。
- 只有所有候选都打过分的维度才参与排序，页面会显示还有几个维度未计分。
- 加权得分 = sum(分值 × 权重) / sum(权重) × 10，满分 100。
- 接近区间固定为 5 分；某维度与全体均值相差 0.5 分以上才记为优势或短板。
- 切换条件通过维度间的权重搬移计算，给出让第二名反超所需的权重变化或分值。

## 已测试环境

- MiniMax Code 3.1.26，Windows 11（win32 10.0.26300）。从本地工作区发布，并在右侧面板中打开。
- 已验证：初始视图；3 个候选 × 5 个维度的打分；对比表与排序；定稿；规则库与历史；复制与删除轮次；刷新页面后分值仍在。无控制台错误，无失败请求。
- 未验证：约 480 px 窄面板下的排版；复制按钮的剪贴板写入。
- surface.window（弹出独立窗口的声明）需要 MiniMax Code 3.1.2 或更高版本；本包未声明其他更新特性。

## 数据与访问

- 文件：只读取自己的 miniapp/client/index.html；写入 compare-state.json 到 Host 提供的数据目录，采用临时文件加重命名。
- 网络：无。页面只访问 Host 分配的环回地址上自己的 Node 入口。
- 进程：不启动任何子进程。
- Agent 轮次：无，应用不调用 Agent 接口。
- 会话：不读取任何会话。
- 工具与 Connector：未声明、未调用。
- 设备：不使用麦克风、摄像头或通知。
- Host 导航：不读取。
- 状态：全部轮次、当前轮次与草稿分值都保存在 compare-state.json；页面只在 localStorage 记录上次打开的视图。

## 文件

| 路径 | 用途 |
| --- | --- |
| .minimax-plugin/plugin.json | 插件清单 |
| package.json | Mini App 声明 |
| miniapp/miniapp.json | 载荷根、Node 入口、页面路由、弹出窗口 |
| miniapp/client/index.html | /dashboard 提供的页面 |
| miniapp/node/server.mjs | Node 入口：start(context) 返回 dispose |
| icon.png | 插件图标 |

## 许可证

[MIT](./LICENSE)

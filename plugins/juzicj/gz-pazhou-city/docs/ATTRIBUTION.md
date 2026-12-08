# 数据来源与署名

本场景使用 OpenStreetMap 数据，© OpenStreetMap contributors，依据 ODbL 1.0（Open Database License）提供。
来源说明：https://www.openstreetmap.org/copyright
许可证：https://opendatacommons.org/licenses/odbl/1-0/

取数日期为 2026-12-04。协调员通过 `api.openstreetmap.org` 的 `/api/0.6/map` 接口分 18 块获取地图，另通过 `/api/0.6/relation/<id>/full` 获取 10 个 multipolygon 关系的完整成员。转换脚本仅离线读取这些 XML，不联网、不修改原始数据。

范围 bbox 为 `[113.312, 23.097, 113.372, 23.124]`，顺序为西、南、东、北；原点为 `[113.342, 23.1105]`。坐标以米为单位，x 向东、z 向南、y 向上，平面坐标保留到 0.1 米。

广州塔总高 600m 与广州周大福金融中心 530m 采用公开资料近似值覆盖，因为数据里没有可信高度。名称含“广州塔”的对象仍须带有 `man_made=tower` 或 `tower:type` 标签才覆盖高度并设为 `kind=tower`，以免误认广州塔站；名称含“广州周大福金融中心”的对象直接覆盖高度，`kind` 保持按建筑标签映射的结果。广州国际金融中心不覆盖高度，使用 OSM 自带的 `height` 标签（440.2m）。其他建筑高度来自 OSM `height`、`building:levels × 3.3`，缺失时按建筑类型、占地面积及确定性哈希估算，分别记录 `hSrc`。这些估算高度不代表实测值。

只有显式传入 `--infill` 才生成补充建筑。这些建筑不是真实数据，其 `src="infill"`、`hSrc="infill"`，名称为空；默认输出仅含 OSM 建筑。正式 `scene.json` 里 `src="infill"` 的建筑是程序推测生成，不是真实数据；界面会提供开关隐藏它们。

为保持相同离线输入的输出可复现，`meta.generatedAt` 使用输入 OSM 中最新的时间戳。道路分类将 `*_link` 归入主等级，`unclassified`、`living_street` 归入 `residential`，`path` 归入 `footway`，宽度遵循原类别规则。

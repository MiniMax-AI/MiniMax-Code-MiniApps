# MiniApps catalog / MiniApps 目录
The tables in the two root READMEs are generated from each plugin's `catalog.json`. In a plugin PR, edit only your package's entry. Do not regenerate or commit the root tables on your PR branch.

根目录两份 README 的作品表格由各插件的 `catalog.json` 生成。插件 PR 只更新自己目录里的条目，不在 PR 分支生成或提交根表格。

```json
{
  "section": "office",
  "en": {
    "title": "Reading Notes",
    "description": "Keep local notes about the books you read.",
    "credit": "[your-name](https://github.com/your-name)"
  },
  "zh-CN": {
    "title": "读书笔记",
    "description": "在本地记录阅读笔记。",
    "credit": "[your-name](https://github.com/your-name)",
    "readme": "README.zh-CN.md"
  }
}
```

Both languages are required. Put the English name in `en.title` and the Chinese name in `zh-CN.title` without concatenating both into one field; if the app only has a single-language name, repeat that same name in both `en.title` and `zh-CN.title`. Use one line for each field. Set `readme` only to link to a README file in the package; omit it to link to the package directory.

两种语言都要填写。有双语名称的作品请分别在 `en.title` 填英文名、`zh-CN.title` 填中文名，不要把两种语言拼在同一个 `title` 里；只有单一语言名称的作品在两个字段填同一个名称即可。每个字段占一行。`readme` 可省略（链接到插件目录），或填写同一插件目录里的 README 文件名。

The `section` field places the app into one of the six README directory sections (`agents`, `code`, `media`, `office`, `usage`, `life`). Include it in new entries; omitting `section` reports a `REPO_CATALOG_SECTION_MISSING` warning (so in-flight PRs still pass CI) and falls back automatically from `category` in `.minimax-plugin/plugin.json`. Within each section, entries are sorted by title (case-insensitively) and then package path. The optional `featured` rank is maintained by repository maintainers for the top **Official & Featured** showcase; do not add `featured` or the retired migration field `legacyOrder` in contributor PRs.

`section` 字段指定作品在根 README 目录中的分组（`agents`、`code`、`media`、`office`、`usage`、`life`）。新条目请填写；省略时只报 `REPO_CATALOG_SECTION_MISSING` 警告（不阻塞在途 PR 的 CI）并自动根据 `.minimax-plugin/plugin.json` 的 `category` 归组。同一分组内按标题（不区分大小写）和插件路径排序。可选的 `featured` 序号由维护者用于顶部的「官方与精选」展示区；贡献 PR 中请勿添加 `featured` 或已退役的迁移字段 `legacyOrder`。

## Refresh after merge / 合入后刷新

The **Refresh MiniApps catalog** workflow runs after changes land on `main`. It reads the latest `main`, regenerates the catalog, and commits only the two root README files if their tables changed. It does nothing when they are already current. Contributor CI still checks package metadata without requiring generated README changes.

改动合入 `main` 后，**Refresh MiniApps catalog** 自动读取最新的 `main` 并重新生成目录。只有目录变化时才提交两份根 README；没有变化时不会提交。插件 PR 的 CI 仍只检查插件自己的目录元数据，不要求更新根表格。

If the refresh fails, rerun it from the Actions tab on `main`. As a manual fallback, run `npm run catalog` from latest `main` and submit only the generated changes. Use `npm run catalog -- --check` to check freshness without writing. The generator updates both `<!-- miniapps-showcase:start/end -->` (the two-column grouped card showcase, which automatically summarizes long descriptions) and `<!-- miniapps-catalog:start/end -->` (the collapsed single-table full-description index at the end of the file, parsed by installed MiniApp Market clients), leaving surrounding prose alone.

如果刷新失败，可在 Actions 页面选择 `main` 重新运行；也可以从最新的 `main` 手动运行 `npm run catalog`，只提交生成的改动。`npm run catalog -- --check` 只检查、不写文件。生成命令同时更新 `<!-- miniapps-showcase:start/end -->`（双列分组卡片展示区，过长描述自动截取摘要）与 `<!-- miniapps-catalog:start/end -->`（文末折叠的单表完整描述索引，供已安装的 MiniApp 市场客户端解析），保留其余正文不变。

This catalog is only for the repository README files; it does not publish to the marketplace or change any mcode manifest or runtime behavior.

该目录仅用于生成本仓库两份根 README，不会发布到插件市场，也不会改变任何 mcode 清单或运行时行为。

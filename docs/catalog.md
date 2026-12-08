# MiniApps catalog / MiniApps 目录
The tables in the two root READMEs are generated from each plugin's `catalog.json`. In a plugin PR, edit only your package's entry. Do not regenerate or commit the root tables on your PR branch.

根目录两份 README 的作品表格由各插件的 `catalog.json` 生成。插件 PR 只更新自己目录里的条目，不在 PR 分支生成或提交根表格。

```json
{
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

Both languages are required. Use one line for each field. Set `readme` only to link to a README file in the package; omit it to link to the package directory. The optional `legacyOrder` preserves the original catalog order during the migration. Do not add it to new entries. New entries are ordered by package path, not by display name.

两种语言都要填写，每个字段占一行。`readme` 可省略（链接到插件目录），或填写同一插件目录里的 README 文件名。已有条目的 `legacyOrder` 用来保留迁移前的顺序，新条目不填，按插件路径排序。

## Refresh after merge / 合入后刷新

The **Refresh MiniApps catalog** workflow runs after changes land on `main`. It reads the latest `main`, regenerates the catalog, and commits only the two root README files if their tables changed. It does nothing when they are already current. Contributor CI still checks package metadata without requiring generated README changes.

改动合入 `main` 后，**Refresh MiniApps catalog** 自动读取最新的 `main` 并重新生成目录。只有目录变化时才提交两份根 README；没有变化时不会提交。插件 PR 的 CI 仍只检查插件自己的目录元数据，不要求更新根表格。

If the refresh fails, rerun it from the Actions tab on `main`. As a manual fallback, run `npm run catalog` from latest `main` and submit only the generated changes. Use `npm run catalog -- --check` to check freshness without writing. The generator rewrites only the marked catalog sections and leaves curated previews alone.

如果刷新失败，可在 Actions 页面选择 `main` 重新运行；也可以从最新的 `main` 手动运行 `npm run catalog`，只提交生成的改动。`npm run catalog -- --check` 只检查、不写文件。生成命令只更新标记范围，保留手工维护的预览。

During migration, existing contribution PRs can drop their proposed root table rows if they include package-local metadata. This catalog is only for the repository README files; it does not publish to the marketplace or change any mcode manifest or runtime behavior.

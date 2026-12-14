# Cursor 会话迁移

把本机 Cursor 的 Agent 会话迁进 MiniMax Code 的本机 Mini App：先扫描，再勾选，确认后才写入。

- 读取范围：所选扫描目录下的 `*/agent-transcripts/**/*.jsonl`，默认 `~/.cursor/projects`
- 只保留 user 和 assistant 的可见文本；thinking、reasoning、工具参数与工具输出全部丢弃，工具调用最多留一句「（调用了 工具名）」；不复制附件字节；单条可见文字超过 8000 字截断并注明
- 标题：第一条用户问题，去掉 Cursor 的包装标记（`<`timestamp`>`、`<`user_query`>`、`<`image_files`>`、`[Image]` 等），压成一行，最多 80 字；预览里仍是第一条用户原文
- 写入的工作目录：能解析出原工程的会话，写入它原来的工程目录；原目录已不在磁盘上的写入它最深的现存上级目录；工程名里没有路径的按首条提问里的 `@` 引用写入同一个现存目录；都找不到的才写入 `~/.cursor/cursor-history-index` 解析后的真实路径（界面会显示）
- 身份根固定为 `cursor-agent-transcripts`，重复执行得到同一个 `mvs_` 会话；去重同时认已有会话 `extra_data_json.importedFrom`（转录文件的绝对路径）
- 写入只走 `miniapp/python/deepseek_core.py` 的 `plan()` 与 `apply()`，每批 10 条，每批保留撤销日志

## 使用

打开 Mini App → 「扫描本机 Cursor 会话」→ 勾选 → 「将选中的会话迁入 MiniMax Code」→ 确认。
也可以直接说「把 Cursor 会话迁进来」，由 `skills/migrate-cursor-session` 打开界面。

迁完后完全退出并重新打开 MiniMax Code，把工作目录换成界面上显示的真实路径，再到任务列表里打开会话确认能看到原文。

## 扫描目录

插件不写死目录：打开界面时会自动找出本机含转录的 Cursor 目录（默认目录、各用户主目录、各卷宗下的 `.cursor/projects`），同一个目录经不同卷宗路径能到达时只列一次。

- 在「本机找到的 Cursor 目录」里选一个，或在「或者手动填入目录」里填路径后点「用这个目录扫描」；换目录后会重新扫描。
- 手动填入的路径：本身含转录就用它；否则它的 `projects/` 子目录含转录就用它；目录不存在会报错，不会切换。
- 只读取所选目录下的转录，其它目录不会打开。
- 填入的目录不在候选列表里时，它也会出现在下拉框里，并标出工程数与转录数。
- 「重新扫描目录」重新查找一次本机目录（只读）。
- 解析不出原工程的会话写入 `~/.cursor/cursor-history-index` 解析后的真实路径；这个默认目录不存在时，才改用所选扫描目录旁边的 `cursor-history-index`。

## 自动修复已导入会话

界面打开时和每次扫描后，会自动检查并修复已导入会话，不需要点按钮：

- 标题：把旧导入留下的 Cursor 包装标记去掉，只留问题原文。标题取自 `importedFrom` 指向的转录；转录不在了就地清洗已存的标题。已经在任务列表里改过名的会话不动。
- sessionOrigin：取值不是 `local-runtime`、`legacy-opencode`、`unknown` 的，改成 `local-runtime`。
- 只改这两处，不删行，不改消息内容、时间，也不改 `extra_data_json` 的其它字段。
- 修复结果显示在「自动修复已导入会话」下面；改过名（标题里已经没有 Cursor 标记）的会话不会再被改。

新迁入的会话在导入时就写干净的标题，不需要再修。

## 按原工程分组

Cursor 把每个工程的历史放在 `~/.cursor/projects/<工程目录名>/` 下，目录名是原路径把 `/`、`_`、`.`、空格写成 `-`，并且**丢掉所有非 ASCII 字符**的结果（`iOS工作与学习` 变成 `iOS`、`手机银行10.0` 变成 `10-0`、`.obsidian_workflow` 变成 `obsidian-workflow`）。插件按段把这个名字和磁盘上的真实目录名比对，按下面的顺序取第一个能唯一确定的目录：

1. 严格比对：每个段都对应一个真实目录。
2. 容错比对：按 Cursor 的真实写法比对（去掉非 ASCII、去掉首尾分隔符），仍然要求唯一。
3. 最深现存上级：只有前两步都找不到时才用。编码名里匹配不到任何目录的段可以跳过，取跳过段数最少且唯一的那一个——原目录被删掉或改名的会话因此归到它最深的现存上级目录，而不是全部堆进历史索引目录。
4. 首条提问里的 `@` 引用：只有前三步都确定不了时才用。`empty-window`、纯数字名这类工程名里没有任何路径，转录里也不记工作目录，剩下的线索只有用户在提问里附加的 `@/绝对路径`。取第一条用户提问里的引用：路径还在就归到它（是文件就归到它所在的目录），已经不在就归到它所在的目录；一条提问里的引用必须全部落在同一个目录，落在多个目录或都找不到的会话仍然不动。只读到第一条用户消息，引用路径只判断是否存在，不打开任何文件。

被应用续聊过的会话会被应用重写 `extra_data_json`，导入时记下的 `importedFrom` 会丢失，分组就再也看不到它。这种会话如果还留在历史索引目录，并且它的第一条用户消息与某一份「没有任何会话认领」的转录逐字相同、这样的转录又只有一份，就按那份转录重新认回它的工程目录。

- 打开界面时和每次扫描后自动检查并分组，不需要点按钮。
- 只改会话行的 `workspace_dir`、`project_workspace_dir` 与 `record_json.workspaceDir`；`project_id` 和项目计数由数据库触发器重算。不删行，不改消息内容，不动历史文件。
- 真的移动了会话时才保存一份回滚记录，「撤销上次分组」可以把会话放回原来的目录；没有移动的自动检查不会覆盖上一份回滚记录。
- 已经从侧栏移除的项目不会被写入。
- 改完要完全退出并重新打开 MiniMax Code，任务列表才按工程分文件夹。

## 来源与许可

`miniapp/python/deepseek_core.py` 与 `miniapp/python/deepseek_undo.py` 改编自公开仓库
MiniMax-AI/MiniMax-Code-MiniApps 中 `plugins/danielwalnut/deepseek-chat-migration`（MIT 许可，见
`LICENSE-deepseek-chat-migration.txt`）：保留其存储核心、plan → 确认 → apply、分批与撤销日志，
把来源改为 Cursor，并加上 `importedFrom` 去重。`cursor_source.py` 与 `import_cursor.py` 为本插件新增。

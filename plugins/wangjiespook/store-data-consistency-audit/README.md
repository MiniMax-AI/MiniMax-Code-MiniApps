# Store data consistency checker

A **Mini App** that checks store master data for internal contradictions before they reach a
store-inventory or field-operation system. It reads four exported tables — stores, memberships,
business identities, and product-publication records — and reports:

- **duplicate stores** — the same store listed more than once, or one store ID carrying several names;
- **zero-member stores** — a store whose member count reads `0` while relationships still point at it, or a member count that disagrees with the relationships;
- **role conflicts** — one account acting as the store manager of several stores, or one account holding contradictory roles in the same store;
- **empty filters** — store or identity filters that resolve to no rows;
- **publish-scope mismatches** — a publication whose delivered account count does not match the members that should have received it.

Every finding carries the evidence rows it was derived from and a concrete correction proposal.
Findings stay **pending human confirmation**: the app never modifies the source system, and each
proposal has to be accepted or dismissed by a person before it enters the exported report.

![The checker running on the bundled synthetic sample data: 12 findings across all five
categories, each showing the evidence rows it came from and a correction proposal](docs/preview.png)

## How to install and open

1. Install this plugin in MiniMax Code (drag the plugin folder
   `plugins/wangjiespook/store-data-consistency-audit/` into your MiniMax Code installation,
   or copy it into your personal plugin directory).
2. Open it from the Mini App list. It appears as **门店数据一致性体检台 / Store data consistency checker**.
3. Load one table at a time: click the card for a table and pick a `.csv` / `.tsv` / `.xlsx`
   file, or paste the copied table into the text area and press **解析粘贴内容 / Parse pasted content**.
   Column headers are matched automatically; open **调整字段对应关系 / Adjust field mapping** to correct
   a mapping by hand.
4. Press **开始诊断 / Run diagnosis**.
5. Work through the findings: **确认需修正 / Confirm needs fixing** or **无需处理 / No action needed**,
   optionally with a note. Each decision is stored and survives a reload.
6. Export the report as CSV or Markdown.

The four tables are independent — the checker diagnoses whatever is loaded and states in the result
header how many of the four tables were included.

## Table columns

| Table | Required column | Optional columns |
| --- | --- | --- |
| 门店表 / Stores | 门店名称 (store name) | 门店ID, 归属老板, 合伙人, 成员数, 归属状态 |
| 成员关系表 / Memberships | 门店名称, 账号 | 门店ID, 姓名, 关系, 是否归属 |
| 经营身份表 / Identities | 账号 | 姓名, 经营身份, 名下门店, 参与门店, 归属门店 |
| 商品发布记录 / Publications | 发布范围 | 发布时间, 操作人, 发布目标, 商品条数, 已同步账号数, 草稿条数, 已发布条数, 状态 |

Column headers are matched by alias, so common variants (`门店名`, `storeName`, `店名`, …) are
recognised without configuration. A **下载表头模板 / Download header template** button on every card
exports the expected headers for that table.

## Ownership rules applied

The checker uses one ownership model, and states it in the page footer:

- a **店长 (store manager)** belongs to exactly one store;
- a **老板 (owner)** may own several stores, and a **合伙人 (partner)** may take part in several;
- the same account may hold different roles in different stores.

A member count is therefore the de-duplicated count of managers, owners, and partners attached to
that store.

## Tested environment

- MiniMax Code **3.1.21.234** on **macOS 27.2.1** (Apple Silicon).
- Client acceptance exercised in the app's own Browser surface: loading the bundled sample data,
  running a diagnosis (12 findings across all five categories — 1 duplicate store, 5 zero-member
  stores, 1 role conflict, 1 empty filter, 4 publish-scope mismatches), filtering by category / severity /
  confirmation status / keyword, confirming a finding, reloading the page and finding the data and
  the confirmation intact, pasting a table, editing a field mapping, and exporting both report
  formats. Console and network logs were clean, and the page had no horizontal overflow at 788 px.
- The bundled regression script `test/selftest.mjs` runs the whole API surface
  (parsing, diagnosis, decisions, reports, reset) and reports **48 checks, 0 failures**. It also
  builds a real `.xlsx` archive in-process to exercise the spreadsheet reader.

## Data & access

| Aspect | Use |
| --- | --- |
| Files read | Only the table files you select in the browser; they are read in the page and posted to this Mini App's own Node service for parsing. Nothing on your disk is scanned. |
| Files written | None on your machine. The app writes one session file inside the Host-provided data directory. |
| Network hosts | None. The app makes no outbound request; all parsing and diagnosis happens locally. |
| Spawned processes | None. |
| Agent turns | None — this Mini App does not call an Agent. |
| Conversations read | None. |
| Tools called | None. |
| Microphone / camera / notifications | Not used. |
| Host navigation read | Not used. |
| State location | The Host-provided `dataDir`, in `session.json` (imported tables, findings, and your confirmation decisions). Writes are atomic. Removing the plugin's data directory clears it. |

The Mini App never connects to the store-inventory system it is meant to audit. It produces a
report; applying any correction is a manual step in that system.

## License

MIT — see [LICENSE](LICENSE).

# Vendor Due Diligence Assessment (`miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556`)

English | [简体中文](README.zh-CN.md)

A local Mini App for supplier due diligence. Enter a batch of candidate company names and the cooperation scenario (for example, our-side payment procurement or contract signing). For each company the app shows basic business registration information, key operational and judicial risk points, a risk level, and a structured conclusion on whether cooperation is recommended. It compares up to five companies side by side and exports one independent risk report per company. New companies added later are scored with the same fixed rubric, so the app can be reused for repeated assessments.

Risk scoring is a deterministic rule set, not a model judgement. The rubric is fixed at version v1.0 (effective 2026-12-16) and the app offers no way to edit it, so all reports stay comparable.

## Install and open

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory as `miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556/` (`~/.minimax/plugins/` by default). Restart MiniMax Code and ask the Agent to open "Vendor Due Diligence Assessment" (or 打开供应商尽调评估).

The package declares `permissions.connector: ["qichacha"]` and `engines.mcode: ">=3.1.20"`, so MiniMax Code 3.1.20 or later is required. The Qichacha Connector is optional: the app is fully usable with manually entered data, and the first fetch from the Connector asks you to allow the access in MiniMax Code.

## How to use

- **Company list**: batch-enter company names (duplicates are skipped), add one company at a time, search, filter by risk level or scenario, and read the KPI summary.
- **Company detail**: structured cooperation conclusion, data source and completeness, registration information, operation and equity, operational and judicial risk points, public-sentiment points, manually added risks, notes, and the scoring breakdown. From here you can edit company information, fetch Qichacha data (four core dimensions are always requested, six more are optional), add or remove manual risk items, preview and copy the report, export it, or delete the company.
- **Compare**: pick up to five companies for a side-by-side table and a conclusion summary.
- **Rubric & data sources**: the scoring rules, level mapping, and live status of the data channel.

## Risk levels

| Score | Level | Recommendation |
| --- | --- | --- |
| 0–9 | Low | Recommend cooperation |
| 10–19 | Medium-low | Recommend cooperation, limited categories |
| 20–34 | Medium | Conditional cooperation, limited categories + performance guarantee |
| 35–54 | Medium-high | Cautious cooperation, only under strict conditions |
| 55+ | High | Do not recommend cooperation |
| no data | Pending | Pending: add or fetch data |

A red-line item (dishonest judgment debtor, enforced person, consumption restriction, terminated enforcement case, serious violation, abnormal operation, bankruptcy reorganization, deregistration filing, simplified deregistration, liquidation) puts a floor of 35 on the score, so the level is never below medium-high.

## Export formats

Reports are generated per company on the server and downloaded as `<company name>_供应商风险报告.<ext>`:

- Markdown (`.md`, default): full readable report
- JSON (`.json`): structured data plus the scoring breakdown
- CSV (`.csv`, UTF-8 with BOM): flat metric list

The detail page also offers a preview / copy-full-text dialog as a fallback.

## Tested environment

- MiniMax Code 3.1.27 on Windows 11 (x64). Minimum client version: 3.1.20 (`permissions.connector`, `engines.mcode`).
- Published and opened through the Agent; the Client acceptance ran in the in-app Browser and exercised the initial empty state, batch add with duplicate skipping, single add, editing company information, quick-add and form-add manual risk items, notes persisting after a page reload, report preview, comparison of three synthetic companies, search and level filter, the rubric page with Connector status, an export request that returned 200, and deleting the test companies back to the empty state; page console had no errors, no failed requests, and no horizontal overflow.
- Not verified: a live fetch from the Qichacha Connector inside the runtime. In acceptance the first call waited about two minutes for the Host's Connector authorization prompt, which was not answered in the page, and the 120-second client timeout fired. With the Connector connected and access allowed, the fetch path should be retried. Also not confirmed: the final on-disk save location of an exported download (the HTTP response returned 200 and the browser started downloading).

## Data & access

- **Files**: reads its own bundled `miniapp/client/*` and `miniapp/node/*` files. Reads and writes `state.json` inside the Host-provided `context.dataDir` (company records, notes, manual risk items, rubric version; written atomically through a temporary file and rename, a corrupt file is kept and reported). It does not read any other Host file. Reports are built in memory and sent over HTTP; the app writes no export files itself.
- **Network hosts**: none. It makes no outbound requests and serves the page and its JSON API only on the Host-provided `context.listen` address with `node:http`. External company data comes only through the Host Connector proxy.
- **Processes**: none spawned.
- **Agent turns**: none. **Conversations read**: none.
- **Tools and Connectors**: calls the `qichacha` Connector through `context.connector.list` / `context.connector.call`. Tools used: `get_company_by_query` (name anchoring), then the core set `get_company_registration_info`, `get_company_risk_scan`, `get_company_related_risk_scan`, `get_news_sentiment`, and the optional set `get_company_profile`, `get_shareholder_info`, `get_actual_controller`, `get_key_personnel`, `get_qualifications`, `get_taxpayer_qualification`. When a dimension is refused or quota-limited it is shown as "not obtained" instead of "no records".
- **Microphone, camera, notifications**: not used.
- **Host navigation read**: no.
- **File extensions handled**: none declared through `fileHandlers`; reports are offered as `.md`, `.json`, and `.csv` downloads.
- **State**: `state.json` in `context.dataDir`; view preferences (filters, active tab) in the page's own `localStorage` under `vendor-dd-view-v1`.
- **Client assets**: no external scripts, fonts, images, or trackers; only bundled files.

## Files

```text
.minimax-plugin/plugin.json     Plugin manifest
package.json                    Mini App declaration
catalog.json                    Community catalog metadata (en / zh-CN)
icon.png                        Plugin icon
LICENSE                         MIT
miniapp/miniapp.json            Payload roots, Node entry, page route, permissions
miniapp/client/index.html       Page shell
miniapp/client/app.js           Client logic (hash routes, forms, compare, export)
miniapp/client/styles.css       Styles using the host theme variables
miniapp/node/server.mjs         Node entry: start(context) -> { dispose }
miniapp/node/store.mjs          Atomic JSON state store and validation
miniapp/node/scoring.mjs        Deterministic rubric v1.0
miniapp/node/report.mjs         Markdown / JSON / CSV report builders
miniapp/node/qichacha.mjs       Qichacha Connector fetch and normalisation
miniapp/node/host-connector-value.mjs  Connector result decoding helper
miniapp/node/miniapp-api.ts     Runtime context type declarations (not loaded)
```

## License

[MIT](./LICENSE)

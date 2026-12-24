# Sports Science & Nutrition Measurements (`mediciones-deportologia`)

A personal measurement log for sports science and nutrition, with a local Agent that reads the data and writes the report. It records anthropometry (ISAK restricted profile), performance tests and nutrition assessments, computes the derived values, tracks changes over time, and sends a compact JSON summary of the latest records to a MiniMax Code Agent turn for interpretation and recommendations.

Author: [jabrehu](https://github.com/jabrehu) · Version: `1.0.0`

## What it does

- **Inicio** — profile (name, birth date, biological sex, height, activity factor, goal, training days, training volume, notes), KPI cards from the latest records, safety flags, and a summary of the latest measurements.
- **Antropometría** — body mass, height, girths (waist, hip, neck, chest, relaxed and contracted arm, thigh, calf), the 8 ISAK skinfolds plus 2 extra Jackson–Pollock sites (chest, midaxillary) and the humerus and femur breadths. Computes BMI (WHO class), waist-to-height and waist-to-hip ratios, body-fat percentage by Durnin–Womersley 4-site, Jackson–Pollock 3-site (sex-specific sites) and 7-site, and the US Navy method, all converted with Siri; fat mass, lean mass; Heath–Carter somatotype (endomorphy, mesomorphy, ectomorphy); and changes versus the previous record. Every available method is shown and the primary one is marked (JP7 → JP3 → Durnin–Womersley → Navy).
- **Rendimiento** — Cooper 12-minute run, 20 m shuttle (Léger–Ramsbottom), Yo-Yo IR1, laboratory VO2max; estimated 1RM (Epley and Brzycki, average shown) for up to 12 exercises; handgrip; vertical jump with Sayers peak power and W/kg; 10/20/40 m sprints; Illinois agility; sit-and-reach; plank; resting heart rate and observed max heart rate, Tanaka estimate and Karvonen heart-rate zones; changes versus the previous record.
- **Nutrición** — TDEE from Mifflin-St Jeor and Katch-McArdle times the activity factor, calibrated TDEE from average intake and weight change over 2–3 weeks, target kcal for the goal and adjustment %, macronutrients (protein → fat → carbohydrates, in g/day, g/kg and % kcal), fibre, water, energy availability, and safety flags (deficit above 25% of TDEE, target kcal below estimated BMR, protein below 1.6 g/kg, fat below 0.5 g/kg, energy availability below 30 kcal/kg FFM/day, high body fat). A daily tracking log (weight, kcal, protein, carbs, fat, water, adherence) shows averages over the last 14 entries and a suggested calibrated TDEE.
- **Tamizaje** — PAR-Q+ (7 questions, 2024), 10 REDs warning signs (IOC 2023) and current pain (0–10) produce safety flags.
- **Evolución** — SVG chart and table for weight, body-fat %, waist, lean mass, VO2max, vertical jump, TDEE or target kcal.
- **Agente** — **Analizar mis mediciones** sends the latest records (inputs and computed values, changes, flags and history) to an Agent turn and renders the Markdown report; the chat box continues the same session with follow-up questions. The report format, certainty labels and safety rules are included in the prompt, and the Agent is told to answer from the supplied context only without using tools. The Mini App uses the local Agent named `deportologo-nutricionista` when it exists; otherwise the primary Agent answers.

The formulas and their sources are named in the UI (for example ISSN 2017, ACSM/AND/DC 2016, IOC 2023, PAR-Q+ 2024, Sayers 1999, Tanaka 2001, Cooper 1968, Bangsbo 2008, Jackson–Pollock 1980, Durnin–Womersley 1974). Values are estimates, not medical diagnoses.

## Install and open

Copy this whole directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory as `mediciones-deportologia/` (`~/.minimax/plugins/mediciones-deportologia/` by default). Restart MiniMax Code, make sure the plugin is enabled, then open **Mediciones de Deportología y Nutrición** from the plugin or ask the Agent to open it.

- Mini App ID: `mediciones-deportologia`; page route: `/dashboard`.
- The first time you use the Agent tab, the Host asks whether this Mini App may run Agent turns (`agent:run`). Choose **Allow once** or **Always allow**. If you deny it, the measurement screens keep working and the Agent tab shows that the permission can be re-enabled in the plugin details.
- To uninstall, disable or remove the plugin and delete its directory. Its stored data is the `store.json` file described below.

## Tested environment

- MiniMax Code **3.1.29** on **macOS 27.3** (arm64).
- The manifest declares `permissions.agent: ["run"]` and `engines.mcode: ">=3.1.20"`, so it requires MiniMax Code **3.1.20 or later**.
- Client acceptance in the in-app Browser on the Mini App tab: initial view; profile saved; anthropometry, performance, nutrition and daily follow-up records saved through the forms with results rendered; page reload kept the records, restored the selected tab, and kept the profile; screener saved; evolution chart and table rendered for the selected metrics; synthetic low energy availability produced the REDs flag; **Analizar mis mediciones** ran a real Agent turn and rendered the report; a chat follow-up returned a reply in the same session; console messages and network requests showed no errors.
- The test records were synthetic and were deleted through the UI afterwards; no real personal data is included.

## Data & access

- **Files read:** the Node entry reads its own `miniapp/client/index.html`, `miniapp/client/app.js` and `miniapp/client/app.css` to serve them. Nothing else on disk is read.
- **Files written / state:** one file, `store.json`, written atomically (temporary file in the same directory, then rename) under the Host-provided `context.dataDir`. It holds the profile, the screener answers, anthropometry, performance and nutrition records, up to 400 daily follow-up logs, and the last 60 chat messages plus the Agent session id. The page also keeps the selected tab and chart metric in `sessionStorage`.
- **Network:** none. The page calls only the Mini App's own HTTP server on the Host-assigned loopback address; no external hosts are contacted.
- **Processes:** none spawned.
- **Agent turns:** uses `permissions.agent: ["run"]`. The Node entry calls `context.agent.run({ text })` with `agent: "deportologo-nutricionista"` only when `context.agent.list()` lists that agent (otherwise the primary Agent is used), and continues the returned session with `whenBusy: "queue"`. No `onEvent` listener is passed, so the Host denies any tool-approval request and tells the Agent to continue without tools. Turns start only from the two Agent-tab buttons (**Analizar mis mediciones** and **Enviar**).
- **Conversations read:** none; `permissions.session` is not declared. **Tools / Connectors:** none; `permissions.tool` and `permissions.connector` are not declared. **Device:** none (no microphone, camera or notifications). **Host navigation:** not declared or read. **File handlers:** none.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest (name, display name, description, author, icon, example queries)
package.json                  Mini App declaration (mcode.miniApp)
miniapp/miniapp.json          Payload roots, Node entry, page route, surface window, permissions, engines
miniapp/node/server.mjs       Node entry: start(context) → { dispose }; HTTP routes, JSON store, Agent calls
miniapp/node/calc.mjs         Dependency-free calculations (anthropometry, performance, nutrition, screener)
miniapp/client/index.html     Page at /dashboard
miniapp/client/app.js         Page logic (forms, rendering, chart, chat)
miniapp/client/app.css        Styles with --mcode-* theme variables (light and dark)
icon.png                      Plugin icon
catalog.json                  Community catalog entry (English and Chinese)
```

## License

[MIT](./LICENSE)

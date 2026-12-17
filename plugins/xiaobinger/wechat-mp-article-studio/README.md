# 公众号图文工作台 (WeChat Official Account Article Studio)

English | [简体中文](README.zh-CN.md)

Turns an article topic, body text, cover and illustration requirements, and a visual style into a
cover/illustration plan, a duplication check against your previous article, a versioned draft list,
and a paste-ready WeChat Official Account (公众号) body.

## What it does

- **Plan** — enter a topic, the body, a cover requirement, an illustration requirement, and pick one
  of the built-in visual styles or create your own. The app derives a cover slot (2.35:1 or 1:1) and
  one illustration slot per `##` section, each with its ratio, pixel target, generation prompt, and a
  short checklist.
- **Render** — every slot can be rendered as a real image through the `matrix` Connector
  (`connector__matrix__generate_image`). Each slot is a separate call at 1K, so one slow image
  cannot cancel the rest.
- **Duplication check** — the draft is compared with the previous draft and with the previous
  published article (title, body, and key-point overlap) and reports a percentage plus a verdict.
- **Versions and states** — editing the body creates a new version of the same article and keeps the
  older ones. A version is `草稿`, `待发布`, `已发布（接口）`, or `已发布（手动）`.
- **Cleanup** — select several versions and delete them together. A published record is protected
  unless you confirm the deletion.
- **Publish gate** — before anything is published the app checks account authorisation, material
  access scope, and an available publish interface. It reports only what it actually detects: with no
  WeChat interface connected it keeps everything as a draft and never claims to have published.
  A tool only counts when its *identity* says so — see [How the publish gate decides](#how-the-publish-gate-decides).
- **Publish-ready content** — the body becomes inline-styled HTML that 公众号 accepts (no class
  selectors, no `<style>` block), with the images embedded as data URIs. Preview it, copy it, or
  download it as a standalone HTML file. 「复制正文」 copies the plain body instead, with every
  image named by its local path on a line of its own, which is what an interface that uploads
  images expects.
- **Re-render one image** — the cover and each illustration can be re-rendered on its own, with the
  requirements that are current for this version. The prompt of every slot is shown before it is
  generated.
- **Write the prompt yourself** — the prompt of every slot is an editable box, not a read-only
  preview. The automatic prompt is derived from the topic, the body and the style, so it carries
  whatever the article is about; when the image service refuses that, or the picture keeps coming
  out wrong, you can rewrite the prompt for that one slot and render again. 「保存提示词」 keeps it
  on this version of the draft, 「恢复自动」 puts the derived prompt back, and an edit you typed but
  did not save is saved before a render starts, so the render always uses what you see, and an
  edit or an unsaved suggestion in one slot survives saving or resetting another; clearing the
  box of a hand-written prompt and pressing Render puts the automatic prompt back first. A
  hand-written prompt belongs to the version it was saved on: a new version starts from a copy of
  it, and editing or resetting a prompt on the new version leaves the older version as it was. The aspect
  ratio is still the slot's own. It also belongs to the slot it was written for: after
  a body edit moves a section, that slot goes back to the automatic prompt and says so instead of
  carrying the old text into a different picture. The reason a slot last failed is shown on the
  slot itself and survives a reload.
- **Ask the Agent to rewrite a prompt** — 「让 Agent 重写提示词」 on any slot runs one Agent turn that
  is given the current prompt, the slot's ratio and use, and the reason the last render failed. It
  answers with a rewritten prompt, which is put into that slot's editor and left unsaved: nothing is
  written to the draft and nothing is rendered until you press 「保存提示词」 or render. An answer
  that cannot be used as a prompt — empty, or over the 2,000-character limit — is refused instead of
  offered.
- **Agent polish (optional)** — hand the body to the Agent for rewriting. The result is saved as a
  new version and the original version is kept. A turn that asks a question is answered and then
  saved exactly like a turn that did not, and the page says so only when a version was really saved.
- **A damaged state file** — if `state.json` cannot be read it is never overwritten. Its bytes are
  kept under `state.corrupt-<stamp>.json`, the page shows a notice that names the copy, and the
  workbench starts empty.

## Screenshots

The article below is synthetic sample content.

![The cover and illustration plan, with a rendered cover and its ratio, pixel target and checklist](docs/preview-cover.png)

![The publish gate: account, material and interface all report as not connected, so both publish buttons stay disabled](docs/preview-publish-gate.png)

## Install and open

1. Copy this directory into `plugins/<your-github-username>/<plugin-id>/` of your MiniMax Code
   MiniApps clone, or install the plugin directory directly as a MiniMax Code plugin.
2. Restart MiniMax Code, then open the plugin from the plugin list. The app opens in the side
   panel at `/dashboard`; you can also pop it out into its own window.

The app has no build step and no runtime dependencies. Node.js 22 or later is only needed to run the
repository's own `npm run check` and this package's own tests:

```sh
node --test "tests/**/*.test.mjs"
```

## How the publish gate decides

The gate never trusts a tool's prose and never trusts a cached answer.

- **Identity only.** A tool is matched on `provider`, `server` and `tool` — the runtime name an
  Agent sees. Its `description` is never read, because a description that happens to mention
  "WeChat official account draft" says nothing about what the tool does.
- **Whole words.** Every keyword is matched on whole tokens, so `immediate` is not `media` and
  `publisher` is not `publish`. Camel case is split first, so `freePublish` is `free` + `publish`.
- **The role comes from the operation.** A tool must be named 公众号 — in its namespace
  (`wechat`, `weixin`, `gzh`, `mp_weixin`, `公众号`) or in its own name — *and* its operation name
  must carry the role (`publish`, `freepublish`, `发布`, `群发` for the publish gate;
  `material`, `thumb`, `media` for the asset gate). A draft interface (`draft_add`, `add_news`) is
  not a publish interface, so it can never open the gate. A generic `submit` operation does not
  name a publish role either, so it is not treated as one.
- **The live list is re-read.** When you press 「通过接口发布」 the inventory is listed and classified
  again, and the tool is picked from that fresh result — never from the label shown earlier. An
  interface that is no longer in the fresh list publishes nothing.
- **You name the interface.** When more than one publish interface is detected, the page lists them
  and you pick the one to publish through; until that pick is made nothing is published, and the
  publish button stays disabled. The confirmation dialog names the chosen interface, and only that
  interface is called — it is never quietly swapped for another one.
- **Only declared fields are sent.** The arguments are built from the target tool's own
  `inputSchema`. A tool that declares no field for the article body is not called at all, so the
  article is never handed to a tool that cannot receive it.
- **The arguments follow the detected interface.** Each part of the article has a role — the title,
  the digest, the body, the cover, the images, the kind of message, what to do with it — and every
  role is known by a list of names. The first name *that interface itself declares* is the one that
  is filled, so an interface that calls its cover `cover_image` is served exactly like one that
  calls it `thumb_media_id`, and one that calls its body `article_content` like one that calls it
  `content`. The value follows the schema too: the kind is the enum value that means an article,
  the action is the enum value that means publish, and the body is the styled HTML unless the
  interface takes the images separately or the HTML does not fit its declared limit — then it is
  the plain body with the images named inside it.
- **A list argument is built item by item.** An interface may carry the article as a list of one
  item instead of a top-level body. Each item is filled only from the names the item schema
  declares (`title`, `article_content`, `thumb_media_id` …), and the item's body goes through the
  same rule as a top-level one — its own `maxLength`, and plain text when the interface takes the
  images separately. When an interface declares both a top-level body and a list, both get the same
  chosen body. A list whose items name no field for the body is left unsent rather than filled with
  a name the tool never declared, and an item that must carry a field this app cannot name stops
  the publish.
- **A missing argument stops the publish.** An interface that asks for something this draft cannot
  provide — a draft id that only the console knows, for instance — is not called at all, and the
  page says which argument was missing.
- **The answer decides.** Success is read from what the interface returned, not from the absence of
  a transport error: an MCP result is a failure when `isError` is set or when its
  `structuredContent` or content blocks carry an error code, and a Connector result is a failure
  when its payload carries a non-zero `errcode` / `code`, `success: false`, or a non-empty
  `failed_items`. A zero result code wins over the status string next to it — 公众号 answers a
  successful publish with `{errcode: 0, errmsg: "ok"}`, and that is a success. Only then is the
  version written as `已发布（接口）`.

## Tested environment

- MiniMax Code 3.1.19 on Windows 11 (x64)
- Minimum client version: **MiniMax Code 3.1.6** — the manifest declares `toolAccess`, which older
  clients reject. `agentAccess` and `surface.window` need 3.1.2.
- Client acceptance exercised in the app's own Browser tab: created a draft, rendered a cover
  (11.9 s, `200 image/jpeg` served from the app), inspected the cover/illustration plan, ran the
  publish check against the live tool inventory, previewed the exported HTML (cover embedded as a
  base64 JPEG, inline styles only), and deleted drafts both singly and in bulk. The console showed
  no errors and the network log no failed request.
- The publish gate was re-run against the live inventory of this machine twice. With no 公众号
  interface connected (203 tools) all three checks report 「未接入」 and both publish buttons stay
  disabled, with no console error. With a 公众号 interface connected, all three are confirmed by
  detection, the page lists the two publish interfaces it found and lets you pick one, and the
  publish button stays disabled until you do.
- The interface picker was exercised in the app's own Browser tab against a draft whose check record
  listed two publish interfaces: the picker is rendered, the publish button stays disabled until an
  interface is picked, the pick is sent to the server, and the confirmation dialog names the picked
  interface.
- The arguments were built against the live schema of a connected 公众号 interface that publishes a
  article from a title, a cover file and a body: the payload carries the title, the digest, the
  cover as a local path, the plain body (1,137 characters, inside the 20,000 the interface
  declares), the kind, the action and the confirmation — with no required argument missing and
  nothing over a declared limit. The interface that can only publish an existing draft id is
  refused instead of called.
- 「复制正文」 was exercised in the app's own Browser tab: the clipboard holds the plain body with
  the four illustrations named by their local paths, and 「预览」 still shows the styled HTML.
- The damaged-state path was exercised on a throwaway data directory: the damaged file keeps its
  exact bytes under `state.corrupt-<stamp>.json`, the page shows the notice that names the copy,
  and a later write leaves that copy untouched.
- The hand-written prompt path was exercised in the app's own Browser tab: the cover prompt of the
  v3 draft was rewritten and saved, then put back to the automatic one, and both times the result was
  read back from the server. No image was generated by this check.
- 「让 Agent 重写提示词」 was exercised in the app's own Browser tab on the cover slot of the v3
  draft, whose last render had failed with 「生成服务未返回任何图片」: the turn came back with a prompt
  that names no person and no film, it was put into the slot's editor unsaved, and the server still
  reported `promptOverrides: {}`, `promptSource: auto` and version 3. No image was generated by this
  check.
- This package's own tests: `node --test "tests/**/*.test.mjs"` — 135 checks covering the publish
  gate's matching, the interface answer, the durable state, the questionnaire flow, the download
  allowlist, the plain body, the asset-path containment, the list arguments, the hand-written
  prompts, the Agent prompt rewrite, version isolation, the routes, and the page.
- Not verified: the publish call itself was never made, so no article was published from this app
  and no result code was read back from a real publish. It is not shown that a rewritten prompt
  renders where the derived one did not. The Agent polish turn was triggered once in the app's own
  Browser tab and its result was saved as a new version; the branch where the Agent asks a question
  was not exercised, because neither that turn nor the prompt rewrite asked one.

## Data & access

- **Files read and written** — reads and writes only inside `context.dataDir`: `state.json` (drafts,
  custom styles, publish checks, and with them each draft's hand-written prompts and the reason a
  slot last failed), `state.backup.json` (the previous good state), `assets/<id>.jpg`
  (rendered images), and `state.corrupt-<stamp>.json` (a state file that could not be read).
  `state.json` is replaced atomically with a temporary file plus rename, and the previous state is
  kept as `state.backup.json`. A state file that cannot be read is moved aside under its own name
  instead of being overwritten, and the page is told about it. No Host or user files are read or
  written.
- **Asset paths are contained** — a path handed to a publish interface is built only from an asset
  record's id and extension, both checked: the id must be a plain name the renderer writes
  (`randomUUID()`, no separator), the extension must be one of `.jpg`, `.jpeg`, `.png`, `.webp`, and
  the resolved file must lie inside `dataDir/assets`. A record that names anything else — an id of
  `../secret` or `../../outside` in a hand-edited state file, say — yields no path, and the publish
  is refused with 「没有指向本应用的素材目录」 instead of being sent. An image reference that is
  already inside the draft body (a pasted `![](file:///C:/…)` or `<img src=…>` line) is kept only
  when it resolves inside `dataDir/assets` and dropped otherwise; `https:`, `data:` and relative
  references are never turned into a path. So no path outside this plugin's own `dataDir` is ever
  named to an interface, whatever the state file or the body contains.
- **Network hosts** — the app makes no request of its own. It calls the Connector tools listed below
  and fetches the short-lived signed URL that `connector__matrix__get_asset_url` returns. That URL
  must be HTTPS and its host must be the pinned bucket
  (`matrix-internal-cn.oss-<region>.aliyuncs.com`, in practice
  `matrix-internal-cn.oss-cn-shanghai.aliyuncs.com`); a literal address, a loopback or link-local
  host, and any other host — including another bucket on the same domain — are refused. Redirects are
  followed by hand: every hop is checked against the same rule *and* against the host the first URL
  named, so a 302 cannot move the request to another bucket or another region.
- **Spawned processes** — none. No CLI, no shell, no child process.
- **Agent turns** — declares `agentAccess: ["session.run"]` and runs one Agent turn in two places.
  「交给 Agent 润色」 asks it to rewrite only the article body and to return nothing else; the result
  is saved as a new draft version. 「让 Agent 重写提示词」 on an image slot asks it to rewrite only
  that slot's prompt, with the reason the last render failed; the answer is put into that slot's
  editor and is neither saved nor rendered until you do it. If a turn asks a question, the
  questionnaire is answered by its `requestId` and the continuation is handled the same way. If the
  Agent asks for a tool permission, the app shows the request in the page and answers it only after
  you choose Allow once or Deny.
- **Conversations read** — none. The app does not declare `session.read` and never reads your other
  conversations.
- **Tools called** — `connector__matrix__generate_image` to render a cover or illustration, and
  `connector__matrix__get_asset_url` to turn the resulting node id into a download URL. The asset-URL
  tool is looked up in the live inventory by provider `matrix` and its argument key is read from the
  tool's own schema, so a renamed argument does not break the app. The app also calls
  `context.tool.list()` to read the inventory for the publish check, and calls the detected WeChat
  publish tool only when the publish gate confirms one exists and that tool declares a field for the
  article body. That call carries the rendered cover and the rendered illustrations as file paths
  inside this plugin's own `dataDir`, and the body as text — no file outside the plugin's own
  directory is ever named. Every call is judged by your own permission rules; if the tool list
  contains a WeChat account, material, or publish interface, the publish check reports it as
  detected evidence.
- **Microphone, camera, notifications** — not used.
- **Host navigation read** — not used. The page only follows the Host's light/dark theme, which
  needs no permission.
- **Where state is stored** — in the Host-owned `context.dataDir` for this plugin. Nothing is sent
  anywhere except the Connector calls listed above. Drafts stay on your machine.

## Notes

- The app is designed for Chinese WeChat Official Account articles. The body parser understands a
  small Markdown subset: `##` and `###` headings, `>` quotes, `-` lists, and `**bold**`.
- The duplication check is a deterministic text-overlap heuristic, not a semantic comparison. Treat
  the percentage as a prompt to look, not as a verdict.
- The publish gate is checked against the tool inventory of the running client. On a machine with no
  WeChat Connector or MCP server connected, all three checks report 「未接入」 and the two publish
  buttons stay disabled.
- Two known limits of the path containment, carried over from the review of 1.1.0 and left as they
  are: an image *reference* in the body is filtered, but ordinary sentence text can still mention a
  path; and the check compares resolved path segments, so it does not follow a symlink placed inside
  `assets/`.

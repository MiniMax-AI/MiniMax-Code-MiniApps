# Docx Studio

I believe MiniMax Code can grow into the AgentOS of the future.

So I built a local Word (.docx) editor that runs inside MiniMax Code: read and edit documents with a Word-style ribbon, let an AI assistant change the document through chat or on a text selection, and roll back to any earlier version.

## Why this project

Most "AI writes your document" tools take the file away from you: the AI produces a new file, and you either accept all of it or start over. Word and WPS do give you full control over a document, but why install such a heavy program for something an LLM is so good at? Docx Studio tries to sit in between, on three principles:

- **The .docx file is the only source of truth.** Documents are edited as DOCX, never converted to HTML or JSON and rebuilt, so the formatting you see is the formatting Word and WPS will open.
- **AI changes are always reviewable and reversible.** Every AI write is saved as a version snapshot first, so you can roll back; switch on "先确认再写入" and AI changes are recorded as Word tracked changes that you accept or reject one by one.
- **The AI works beside the document, not in another window.** Select text and ask for a change, or just chat and let the AI find the paragraph; the AI shows what it is doing and what it intends to change before anything is written.

## What it does

- **Open, read, edit, save** .docx files. Pages, headers and footers, tables, images, lists and tracked changes are rendered and written back to the DOCX package without an HTML round trip.
- **Human editing** with a Chinese-localized ribbon: font, size, bold, italic, underline, color, highlight, alignment, heading styles, bullet and numbered lists, tables, pictures, find and replace, undo and redo.
- **AI assistant** (a floating robot button, draggable): chat without a selection and the AI locates the paragraph, shows a preview and writes after you confirm; select text first and the AI only changes the selection. Simple commands such as "加粗" or "字号调大" run instantly without an AI turn. The assistant also answers questions about the document, keeps the conversation across follow-up requests, edits table cells and inserts or deletes rows and columns, sets header and footer text, and applies a whole-document rule ("全文加粗", "把全文的甲方改成客户") to every paragraph and table cell in one pass with a single version snapshot.
- **Revisions or direct writes**: by default AI changes are written directly and a version snapshot is saved first; switch on "先确认再写入" to record them as Word tracked changes and accept or reject them one by one.
- **Version history** as a timeline: hover a node to see a word-level diff of what changed (text, formatting, tables, images) and restore that version.
- **Outline navigation**, **format check** (mixed fonts, skipped heading levels, numbering gaps with one-click fixes), **chapter summaries**, and **open with the system default app** (WPS or Word).

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory as `docx-studio/` (`~/.minimax/plugins/docx-studio/` by default). Restart MiniMax Code and ask the Agent to "Open Docx Studio", or open a .docx file with MiniMax Code.

## Tested environment

- MiniMax Code 3.1.20 or later on macOS 15 (Apple Silicon). Installed from this directory, opened through the Agent, page rendered.
- Verified: open three sample documents (complex tables, multi-level headings, headers and footers, images, tracked changes); typing, bold, italic, underline, font size, alignment, lists, heading styles, table cell editing, inserting a table and a picture; find; AI edits in chat mode and selection mode (replace, insert paragraph, bold, font size, heading style, list, move and merge paragraphs, table cell edits, row and column insert and delete, header and footer text, whole-document replace and formatting over paragraphs and table cells, questions and answers, multi-turn follow-ups); accept and reject revisions; version timeline and restore; save and save as; open with the system app; outline; format check and fixes; chapter summary.
- Not verified: opening saved files in WPS or Microsoft Word (files were checked structurally and opened in LibreOffice only); very large documents (hundreds of pages).

## Data & access

- Files: reads .docx files you open and writes documents you save. Writes go to the folder you choose in "保存位置" or to the app's own data directory; nothing else is written.
- Network: none. The editor (Docxodus) runs locally in the page as WebAssembly.
- Processes: starts the system default application for a saved file when you click "在 WPS 中打开".
- State: saved documents, version snapshots (up to 20), chat history and the chosen save folder are kept in the app's data directory on this machine.
- Agent: runs Agent turns from the page when you send a request to the AI assistant or generate a summary. The request contains the selected text or the document's paragraph list, and the document name. No conversations are read.
- Permissions declared: `agent: ["run"]`. No microphone, camera, notifications or Connectors.
- File handlers: .docx files opened with MiniMax Code.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, permissions
miniapp/client/index.html     The page served at /dashboard
miniapp/client/samples/      Three sample .docx files
miniapp/client/vendor/       Docxodus editor (MIT), bundled with its license
miniapp/node/server.mjs       Node entry: files, versions, AI prompt building and validation
icon.png                      Plugin icon
```

## Third-party software

- [Docxodus](https://github.com/JSv4/Docxodus) (MIT License), bundled under `miniapp/client/vendor/docxodus/` with its license file.

## License

[MIT](./LICENSE)

# CleanShare 1.1.0

[简体中文](README.zh-CN.md)

Before sharing an error log or screenshot, use CleanShare to hide sensitive details locally. It saves a separate copy and leaves the original untouched.

## Install and open

Copy the entire `cleanshare/` folder, including the hidden `.minimax-plugin/`, to `~/.minimax/plugins/cleanshare/` (the default location). Restart MiniMax Code (mcode). No configuration is needed. The interface is in Chinese.

In mcode chat, send only `打开 CleanShare`. **Keep logs and screenshots out of the chat.** Wait for CleanShare to open, then paste them directly into the Mini App.

## Add and organize files

Paste a log or screenshot, drop files onto the page, or use **添加文件** (Add files) to select several at once. On narrow screens, tap **队列** (Queue) to open the list. Use **…** (更多, More) beside an item to **重命名** (Rename), **置顶** (Pin) or **删除** (Delete). Names apply only to the current queue. Switching or pinning items preserves your edits.

## Redact a log

- Compare **原文** (Original) and **脱敏预览** (Redacted preview) side by side on wide screens, or switch between the tabs on narrow screens. Rules look for email addresses, IPv4 addresses, mainland Chinese mobile numbers, absolute paths, passwords, keys and tokens that wrap across lines. Under **替换为** (Replace with), choose asterisks `***` (default) or **类型标签** (Type labels) such as `[邮箱]` for an email address.
- Select text within one line of **原文** and click **选词遮挡** (Mask selection). This adds it to **自定义词** (Custom terms) for the entire queue. You can also add terms directly. Literal, case-sensitive matches are replaced in all text items. Matches in recognized screenshots appear as suggestions for you to accept.

## Redact a screenshot

1. Queued images automatically go through offline OCR in Simplified Chinese and English. The same rules and custom terms produce dashed suggestions. On low-resolution screenshots, CleanShare also uses line widths, spacing and alignment to spot long strings that wrap across lines. Both OCR and this geometric fallback can flag harmless text or miss sensitive details.
2. Click a dashed box to accept it, or choose **按行遮挡** (Mask by line) and click a whole line. **全部采纳** (Accept all) applies only to suggestions for sensitive content. If OCR fails, times out or misses something, use **重新识别** (Retry OCR) or **手动画框** (Draw manually) to drag a rectangle.
3. The default **马赛克** (Mosaic) uses opaque grayscale tiles generated without sampling the original pixels. Switching to **纯黑** (Solid black) or **纯白** (Solid white) affects only boxes you draw or accept next. **撤销** (Undo) reverses the last action, including a whole batch of accepted suggestions.
4. Open **预览** (Preview) to check the exported image. **Dashed boxes alone hide nothing. Anything you leave unmasked stays visible.**

## Confirm and download

Check each preview, then click **确认预览** (Confirm preview). If any text was replaced or a mask was added, confirmation automatically saves that copy to local history. Items without redactions skip history. After an edit or undo changes the result, preview and confirm it again.

Use **下载** (Download) for the current confirmed copy or **批量导出** (Batch export) to save all confirmed copies in `cleanshare.zip`. Both use anonymous names such as `clean-01.txt` and `clean-02.png`.

## Review and clear history

**History is stored unencrypted on this device. Copies may contain sensitive details you missed.** CleanShare keeps up to the 30 most recent confirmed redacted copies, up to 256 MiB in total. It removes the oldest copies first when either limit is exceeded. Each TXT copy is limited to 4 MiB and each PNG to 50 MiB. If a copy exceeds its limit or saving fails, download it directly.

- Open **历史** (History) at the top of the page and select a copy to view or **下载** (Download) it again. Saved copies are read-only. Later edits in the queue leave them unchanged.
- To delete one copy, open it and choose **删除** → **确认删除** (Confirm deletion). To delete all copies, return to the **历史** list and choose **清空历史** (Clear history) → **确认清空** (Confirm). Deletion is permanent. Files you downloaded remain on disk.
- Reloading the page or choosing **清空** (Clear) → **确认清空** in the top bar permanently discards the current queue, edits and custom terms. **Clearing the queue leaves history intact.**

## Screenshots from the MiniMax Code desktop app

- [Where to paste text or images](docs/start.png)
- [A token replaced with asterisks in the text preview](docs/logs.png)
- [A name masked with a mosaic after accepting the suggested redaction](docs/ocr.png)
- [Download button enabled after confirming the preview](docs/mosaic.png)

CleanShare applied the asterisks and mosaic. For public display, we separately added solid gray bars and redacted personal watermarks on the screenshots.

## Formats and limits

- Up to 20 items per queue and 30 custom terms of up to 80 characters each.
- UTF-8 `.txt`, `.log`, `.json`, `.md` and `.csv` up to 1 MiB each export as UTF-8 plain text (`.txt`).
- `.png`, `.jpg`, `.jpeg` and `.webp` up to 12 MiB and 12 MP each, 8192 pixels per side and 24 MP across the queue. Images export at full resolution as flat, static PNGs without source metadata or animation. Transparent areas become white.
- Unsupported or oversized files are skipped. Split long logs, crop large screenshots or work in smaller batches. OCR scales down images over 8 MP, so check small print manually. If the copies exceed 160 MiB in total, download them individually.

## Tested environment

- The manifest requires MiniMax Code 3.1.20 or later. Screenshots of CleanShare 1.1.0 in the MiniMax Code desktop app (mcode) show image and text previews and an enabled Download button after preview confirmation. We checked downloaded file contents only in standalone Chromium. We have not verified downloads in mcode or tested CleanShare on macOS or Windows.
- Tests used synthetic text and images on Linux with Node.js 22.23.3. The standalone page was checked in Chromium 153 at widths of 260, 320, 390, 620, 759, 760, 960, 1280 and 1440 px.

## Data & access

- The page processes only text and images you paste, drop or select in the formats above. The queue, edits and custom terms stay in page memory. Downloads go to your configured download folder or the location you choose.
- The Host starts Node on demand. It listens only on the Host's loopback address (`127.0.0.1`) to serve bundled assets and manage history. To save a copy, the page sends only the confirmed redacted PNG or TXT to local Node over same-origin loopback HTTP. Node reads, writes and deletes copies and anonymous metadata in `context.dataDir/cleanshare-history-v1`.
- History requests and storage exclude separate copies of the originals, full OCR text, custom term lists, source filenames and temporary queue names. CleanShare makes no external network requests and spawns no child processes.
- OCR runs in a local Web Worker with the bundled Tesseract WebAssembly (WASM) engine and English and Simplified Chinese models. It times out after 60 seconds and uses no remote LLM.
- CleanShare requests no Host bridge permissions, registers no file handlers, starts no Agent turns, reads no conversations or Host navigation, and calls no tools or Connectors. It uses no microphone, camera or notifications.

## License

CleanShare uses the [MIT license](LICENSE). See [THIRD-PARTY.md](THIRD-PARTY.md) for OCR engine and language model licenses.

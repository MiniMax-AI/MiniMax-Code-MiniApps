# Microscopy Scale Bar Studio (`microscopy-scale-bar-studio`)

Batch-add a **white, text-free scale bar** to a folder of microscopy images, export the processed
copies, and assemble a PowerPoint deck ordered by file name.

The app reads each image's calibration metadata (OME-XML `PhysicalSizeX`, `NominalMagnification`,
`LensNA`, `WorkingDistance`, and the Olympus SIS tag), lets you nominate one image as the **metadata
sample**, computes the scale-bar length for every image from that sample's pixel size, and flags any
image whose own metadata disagrees with the sample. Originals are never modified.

![The metadata sample panel](docs/screenshot-sample-panel.png)

![The image table with the computed scale bar per image, and a preview with the bar drawn](docs/screenshot-image-table.png)

*The screenshots use synthetic demo images (`demo_field_01..03.tif`), not real microscopy data.*

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory
as `microscopy-scale-bar-studio/` (`~/.minimax/plugins/microscopy-scale-bar-studio/` by default; the
root README's Install section explains where that directory is). Restart MiniMax Code and ask the
Agent to "Open 显微图比例尺工作台".

### Runtime requirement: a local Python 3

Image decoding, calibration parsing, scale-bar rendering, and PPTX assembly run in a local Python 3
process. The app reports the interpreter and library versions in its header and shows a clear error
when Python is missing.

```bash
pip install pillow tifffile numpy python-pptx
```

- Python 3.8 or newer.
- `pillow` decodes and re-encodes the images, `tifffile` reads Olympus TIFF pages, `numpy` backs the
  pixel work, and `python-pptx` writes the deck. Without `python-pptx` the app still exports the
  processed images and reports that the deck was skipped.

The Windows folder picker additionally uses the built-in `Browse Folder` dialog, so it only appears
on Windows; the folder path can always be typed instead.

## Use

1. **Choose the image folder** — type the absolute path or use the system folder picker.
2. **Grant access** — confirm the three items separately: read local image metadata, write the export
   folder, create a presentation. Each one gates the matching action, in the page and in the service.
3. **Nominate the metadata sample** — pick the image whose parameters are correct. The panel shows
   how many different pixel sizes were found in the folder, so the right group is easy to identify.
4. **Set the scale bar** — length in µm (or 1-2-5 rounding per image), corner, thickness, margin,
   output format, and the policy for images that carry no metadata (inherit the sample, or require a
   manual confirmation).
5. **Review the table** — every image with its own µm/px, the value in use, the resulting bar length
   in µm and pixels, and a status (`与样本一致`, `与样本不一致`, `继承样本`, `待人工确认`). Click a file
   name for a preview with the bar drawn on it.
6. **Export** — the processed copies and the deck are written to the export folder.

## Tested environment

- MiniMax Code 3.1.21 on Windows 11 (10.0.26200). The package declares `surface.window`, so it
  needs MiniMax Code 3.1.2 or later.
- Python 3.8.10 with Pillow 10.4.0, tifffile 2023.2.28, numpy 1.24.4 and python-pptx 1.0.2.
- Client acceptance in that session covered: the initial empty state, a scan of a folder of 12
  Olympus TIFFs, the sample-selection flow, a preview with the bar drawn, an export of 12 images
  plus a 13-page deck, the refusal path when access is not granted, the persistence of the folder,
  the granted access and the per-image decisions across a page reload, and a page reload after a
  service restart. The console reported no errors and the network log no failed requests.
- The generated deck was opened with desktop PowerPoint: 13 slides at 16:9, one image per slide in
  file-name order, a 28 pt bold centred title, and a page number in the bottom right.

## Data & access

- **Files read:** the image folder the user selects — image pixels and metadata for the images in it
  (`.tif`, `.tiff`, `.png`, `.jpg`, `.jpeg`, `.bmp`). The Node service reads only the images it
  listed itself during the current scan. It also reads its own package files and the state file
  below. No file outside the selected folder is read, and no original file is modified.
- **Files written:** only the export folder the user chooses. The app writes new copies (one image
  per input, plus `pptx_jpeg/` when the deck embeds JPEG copies) and the `.pptx` deck. Every file is
  written to a temporary name in the same directory and renamed into place, so an interrupted run
  never leaves a half-written file. A file that already exists with the same name in the export
  folder is replaced by the new export; files outside the export folder are never touched.
- **Network:** none. The app makes no outbound request.
- **Processes:** `python` runs the bundled helper `miniapp/node/scalebar_helper.py` (arguments such
  as folder and image paths travel in a JSON file, never on a command line); `powershell` runs the
  bundled `miniapp/node/pick_folder.ps1` to show the Windows folder picker; `explorer.exe` opens the
  export folder when the user asks for it. All three are started without a shell.
- **Agent turns:** none.
- **Conversations read:** none.
- **Tools called:** none.
- **Microphone, camera, notifications:** none.
- **Host navigation read:** none.
- **State:** `context.dataDir/state.json` — the selected folder, the granted access, the scan
  result, the chosen sample, the per-image decisions, the export settings, and the last export
  location. It is rewritten atomically (temporary file, then rename). The page keeps the same view
  state in browser storage so a reload restores the table.

## Files

```text
.minimax-plugin/plugin.json    Plugin manifest
package.json                   Mini App declaration
miniapp/miniapp.json           Payload roots, Node entry, page route
miniapp/client/index.html      The page: scan, sample, settings, image table, export
miniapp/client/app.js          Page logic: state, computation, requests
miniapp/client/styles.css      Page styles (light and dark)
miniapp/node/server.mjs        Node entry: start(context) -> { dispose }, routes, state
miniapp/node/scalebar_helper.py  Metadata parsing, scale-bar rendering, deck assembly
miniapp/node/pick_folder.ps1   Windows folder picker
miniapp/node/miniapp-api.ts    Type declarations for the runtime context
icon.png                       Plugin icon
```

## License

[MIT](./LICENSE)

# DesignCraft Books (`designcraft-books`)

Manage DesignCraft books from MiniMax Code and export a whole book to a single PDF through the
DesignCraft CLI, without leaving MiniMax Code. The page is in Spanish.

## What it does

- Registers books (`.dcbook` files) by path or lists the books found in a folder, and creates new
  empty books in a folder.
- Shows the book's documents in export order with their page counts, total pages, the chapter used
  as the style source, and the saved chapter numbering of each document.
- Edits the book's structure without touching the chapter files: adds native `.designcraft`
  documents (single or in bulk; bulk additions recalculate page counts once when the operation
  ends), removes documents from the book (the file is never deleted), reorders them, relinks an
  entry to another file, and opens a document in the DesignCraft desktop app.
- Chapter numbering: reads and saves each document's chapter-numbering settings (automatic, same
  as previous, or a custom start number, with the styles the installed CLI accepts).
- Book numbering: shows which documents would be renumbered, applies **Actualizar numeración**
  (`book.paginate`, which rewrites the chapter documents) after confirmation, and can discard the
  pending changes by restoring the book and documents as they were before the batch. Every
  mutation writes a backup first.
- Exports the whole book to one PDF. «Libro completo (un solo paso)» uses the book's own settings through
  `book.exportPdf`; when the book is larger than the CLI exports in a single call (~170 MiB of
  PDF per its error message), the package exports each chapter with `book.exportPdf` and its page
  range and merges the parts with Ghostscript. Presets (Impresión de oficina, Impresión comercial,
  Pantalla y correo, PDF/X-1a:2003, PDF/X-4, PDF/A-2b) and «Personalizado» export each chapter
  with `file.exportPdf` using those options (page range, spreads, document bleed, cut and bleed
  marks, tagged PDF, standard, transparency flattener) and merge the PDFs with Ghostscript.
- Optional image compression of the final PDF (Ghostscript): separate settings for colour, grey
  and monochrome images (downsample resolution and threshold, JPEG quality, ZIP, CCITT G4 or
  RunLength). It is applied on the preset or whole-book export final PDF.
- Shows the running export with its phase, chapter progress, pages so far, elapsed time and a
  Cancel button; asks before overwriting an existing PDF; keeps a history of exports with page
  count and file size.
- Removing a book from the list never deletes a file.

## Requirements

- Windows with the DesignCraft desktop application installed, including its CLI
  (`designcraft-cli.exe`) and, for the desktop «Abrir» button, `designcraft.exe`. Default
  locations: `C:\Program Files\ArtCraft\DesignCraft\designcraft-cli.exe` and
  `C:\Program Files\ArtCraft\DesignCraft\designcraft.exe`. Set `DESIGNCRAFT_CLI` or
  `DESIGNCRAFT_APP` to another path before starting MiniMax Code.
- DesignCraft CLI 0.23.0 (tested) with `book.new`, `book.open`, `book.list`, `book.add`,
  `book.remove`, `book.styleSource`, `book.paginate`, `book.exportPdf` and `file.exportPdf`,
  `file.open`, `file.save`, `file.close`, `layout.chapterNumbering`.
- Ghostscript for presets, custom options, image compression and the large-book fallback. It is
  located in `C:\Program Files\gs\<version>\bin\gswin64c.exe` or `C:\Program Files (x86)\gs\...`;
  set `GHOSTSCRIPT_BIN` to another path. A missing Ghostscript disables those exports with a
  message in the page.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `designcraft-books/` (`~/.minimax/plugins/designcraft-books/` by default; the root
README's Install section explains where that directory is). Restart MiniMax Code and ask the Agent
to "Open DesignCraft Books", or open the Mini App tab from the plugin.

## Use

1. Choose **Añadir libro** to register a `.dcbook` file, or **Nuevo libro** to create an empty one
   in a folder.
2. Select the book to see its summary, export panel and document table.
3. Manage the documents from the table: add, remove, reorder, relink or open them; edit chapter
   numbering with the numbering dialog; apply or discard book numbering with **Actualizar
   numeración** (it rewrites the chapter documents, so it asks for confirmation and keeps a copy
   of all of them in `context.dataDir/backups`).
4. Choose the output PDF path, a preset (or «Libro completo (un solo paso)» for the book's own settings) and
   whether to compress images, then choose **Exportar PDF**. Keep the tab open until the export
   finishes: the Host may stop the service while its page is not visible, which interrupts the
   export.

Only one export runs at a time. Mutations are blocked while an export is running.

## Tested environment

- MiniMax Code 3.1.27 on Windows 11 (build 26300), DesignCraft CLI 0.23.0, Ghostscript 10.07.0.
- Whole-book export («Libro completo (un solo paso)», no image compression) of a 29-chapter, 334-page book whose
  uncompressed PDF exceeds the CLI one-call limit: the CLI refused `book.exportPdf` with
  "the book's chapters are more than 170 MiB of PDF: export them in parts", the package exported
  the 29 chapters with page ranges, merged them with Ghostscript and produced a 334-page PDF of
  433,610,574 bytes in about 6 minutes (370 s); the resulting page count was checked with
  Ghostscript. The export was also started and followed from the Mini App page (overwrite
  confirmation included).
- Earlier iterations of the package exercised the chapter table, presets, image compression,
  chapter numbering, document add/remove/reorder and book numbering in the Mini App page.
- Not re-verified in this update: cancelling a running export, PDF/X presets and image
  compression on this 334-page book, and the desktop «Abrir» action.

## Data & access

- Files read: the `.dcbook` file through the DesignCraft CLI (`book.open`, `book.list`, …) and,
  for numbering views, its JSON text and the chapter `.designcraft` ZIP metadata
  (`document.json`, page sections); the Mini App's own `miniapp/client/index.html`. Chapter PDFs
  and links are read by the CLI; the package never parses them itself.
- Files written:
  - the PDF at the output path chosen by the user (by default next to the book, same name with
    `.pdf`), plus temporary chapter PDFs in `context.dataDir/tmp`, removed when the job ends;
  - the book `.dcbook` (create, add, remove, move, relink, style source) and chapter
    `.designcraft` files (chapter numbering with `file.save`, and `book.paginate` with **Actualizar
    numeración**), always through the CLI after creating a backup;
  - backups in `context.dataDir/backups/<bookId>/` (`estructura`, `capitulo`, `numeracion`,
    `pendiente`, `descarte`), with old copies pruned per kind; a `pendiente` snapshot is the copy
    of the book and its documents before the first pending-numbering change and is used by
    **Descartar renumeración**;
  - `books.json` and `jobs.json` in `context.dataDir`, written atomically.
- Network: none. The page calls only this Mini App's own Node service on the Host-assigned
  loopback port.
- Processes: spawns `designcraft-cli.exe` as a child process with the fixed argument array
  `["script", "-"]` and a script on stdin built from JSON parameters (no shell; user text never
  reaches the command line); opens documents in the desktop app with `designcraft.exe <path>`
  detached; runs `gswin64c.exe` (Ghostscript) with fixed arguments to merge and/or compress PDFs.
  Read timeouts are 120 s, mutations 5 min, book numbering 30 min, chapter exports 30 min,
  whole-book exports 90 min and Ghostscript 60 min; child output is capped (4 MiB stdout, 64 KiB
  stderr). Child processes are killed on `dispose()`; export jobs can be cancelled.
- Agent turns: none. Conversations read: none. Tools and Connectors called: none.
- Microphone, camera, notifications: none. Host navigation read: none. File extensions handled:
  none declared to the Host; paths typed by the user are handled for `.dcbook`, `.designcraft`
  and `.pdf`.
- State: `context.dataDir` holds the book list, the export history, temporary export files and
  backups; the page keeps only view preferences (selected book, export form) in `localStorage`.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog entry for the root README tables
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /books
miniapp/node/server.mjs       Node entry: start(context) → { dispose }, HTTP routes
miniapp/node/books.mjs        Book registry, structure, numbering, exports, backups, state in dataDir
miniapp/node/cli.mjs          DesignCraft CLI, desktop app and Ghostscript runners
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)

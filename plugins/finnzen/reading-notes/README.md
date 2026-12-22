# Reading Notes

A local reading-notes Mini App for MiniMax Code. Record the title of a book or article, the passage you
quoted, and your own thoughts, then find them again by topic tag or keyword. Everything stays on this
machine.

## What it does

- **Add a note** — one dialog captures the type (book / article / other), the title, the quoted excerpt,
  your own thoughts, and comma-separated topic tags.
- **Browse notes** — each note shows its title, type, excerpt, thoughts, tags, and last update time.
- **Filter by topic** — every tag in your library becomes a chip with a count; click chips to filter.
  Select more than one tag to switch between "contains all" and "contains any".
- **Search** — one keyword box matches the title, excerpt, thoughts, and tags at the same time. Multiple
  words are combined, so `决策 直觉` finds notes containing both.
- **Sort** — by last update, by creation date, or by title.
- **Edit and delete** — edit any note in place; deleting asks for confirmation first.

## Install and open

1. Install the package in MiniMax Code (Plugins → install from a local directory or a downloaded
   archive).
2. Open **阅读摘记** from the app list, or ask the Agent to open it by name.

The app needs no configuration, no account, and no network access. It works offline.

## Where your notes live

Notes are stored as JSON in the MiniMax Code data directory that the Host assigns to this plugin
(`context.dataDir`, in `notes.json`). The Host owns and isolates that location; the app only reads and
writes that one file, and never touches anything else on disk. Writes are atomic (temporary file plus
rename), so a forced shutdown cannot leave a half-written file, and the notes are reloaded on the next
start.

The search keyword, the active tag filter, and the sort order are view preferences only. They are kept
in the page's `localStorage` and are not part of your note data.

## Tested environment

- MiniMax Code 3.1.24 on macOS 27.0.1 (Apple Silicon).
- Client acceptance exercised on the published app: the empty state and the initial view, adding a
  note through the dialog, keyword search over title/excerpt/thoughts/tag, the no-match state, tag
  filtering with a count badge, editing an existing note, the delete confirmation dialog, and a page
  reload to confirm that a note survives and is reloaded from disk.
- Light and dark themes were both rendered and checked for readable text and visible controls.
- The page console was checked for errors and the network log for failed requests after the
  interactions above; none were reported.
- The Node service was exercised directly against a temporary data directory, covering create, read,
  update, delete, search, tag filtering in both "all" and "any" mode, sorting, reload from disk, and
  the validation rejections (empty title, over-long title, too many tags, malformed JSON body).

## Data & access

| Item | Value |
| --- | --- |
| Files read | Only its own `notes.json` in `context.dataDir`; the Client page HTML from the package's own `miniapp/client/` directory |
| Files written | Only `notes.json` in `context.dataDir` (atomic write) |
| Network hosts | None. The page talks only to the plugin's own loopback service for its own data |
| Spawned processes | None |
| Agent turns | None. The app never runs an Agent turn |
| Conversations read | None. The app never reads your conversations |
| Tools and Connectors called | None |
| Microphone, camera, notifications | Not used |
| Host navigation read | Not used |
| File extensions handled | None |
| Permissions declared | None. `miniapp/miniapp.json` declares no `permissions`, because the code calls no Agent, session, tool, Connector, device, or Host-navigation API |
| Where state is stored | `context.dataDir/notes.json` for notes; `localStorage` in the page for the search keyword, tag filter, and sort order |

## Third-party code

None. The package has no runtime dependencies and vendors no third-party code.

## Icon

`icon.png` is a 1024×1024 PNG drawn for this package: an open book in white line art on an indigo
background, with an amber bookmark, an amber bar marking a quoted passage, and a mint tag chip. It is
specific to the app and is not the repository's example scaffold graphic.

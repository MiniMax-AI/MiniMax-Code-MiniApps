# 临创VR全景平台

![The 临创装饰 company logo](docs/logo.png)

A Mini App for building and sharing **720° equirectangular panorama tours**, branded for
临创装饰 (LinChuang decoration).

![The 720° panorama viewer showing a city rooftop panorama, a hotspot marker and the scene strip](docs/preview.png)

Import panorama images, organise them into albums with multiple scenes, wire scenes
together with hotspots, and share a deep link that opens straight into a scene.

## What it does

- **720° panorama viewer** — a WebGL ray-cast renderer over an equirectangular texture.
  Drag to look around with inertia, scroll or pinch to zoom, toggle auto-rotation, and
  switch to a device-orientation (gyroscope) view on mobile.
- **Albums of scenes** — group panoramas into an album, browse them as a thumbnail grid,
  and jump between them from the viewer's scene strip.
- **Three ways to reorder** — the scene cards of an album can be dragged into another order, and
  the order is stored on the server. Every card shows the **position number** of its scene;
  clicking that number turns it into an input field, so typing a new number moves the scene to
  that place. Cards also carry **↑** and **↓** buttons, so the order can be changed on a touch
  screen without dragging.
- **Hotspots** — place a labelled marker anywhere in a panorama and link it to another
  scene. Clicking the marker navigates to the target scene.
- **Two import paths** — upload local image files (drag and drop or file picker) or
  import from a direct image URL.
- **Automatic normalisation** — every source image is normalised to a 2:1
  equirectangular frame with a power-of-two width (1024 or 2048 px) in the
  browser, so the viewer never has to guess the projection.
- **Deep links** — `/dashboard/album/<album-id>` and `/dashboard/scene/<scene-id>`
  open a specific album or scene, and every album and scene has a share action that
  copies a read-only link (sharing an album copies a link to its first scene).
- **A worked example** — a demo album with two procedurally generated panoramas is
  created on first launch so the viewer can be explored immediately.

## Read-only shared links

A shared link is **browse-and-share only**. The recipient sees the album library, the
album page and the 720° viewer with the scene strip, the hotspots and the share action,
but no create, edit, rename, delete, import or hotspot-placement entry.

Two independent layers keep it that way:

- **Interface** — the shared link carries `?mode=view`. The client hides every
  management entry and keeps `?mode=view` when it navigates inside the app, so a link
  copied from the address bar is still read-only.
- **Server** — the runtime refuses every write (`POST`, `PATCH`, `PUT`, `DELETE`)
  unless the request carries the deployment owner key in the `x-panorama-key` header.
  Without it the server answers `403 { "error": "read_only" }`, so stripping the query
  parameter from the URL does not unlock anything.

The owner key is optional. It is read from the `PANORAMA_OWNER_KEY` environment
variable; when the variable is not set the runtime runs unlocked, which is the normal
case for a local install. When it is set, `GET /api/session` reports
`{ "canWrite": false, "locked": true }` and the browser shows a **管理解锁** button;
the key entered there is kept in `localStorage` and sent with every write request.

The share action points at the page that is currently open — the library or the scene —
and appends `?mode=view`. An album is the one exception: sharing it hands out a link to
its first scene, so the recipient lands straight in the 720° panorama instead of a
thumbnail grid, while an album that has no scene yet is shared as the album page. The
read-only scene view has no **back** entry, so the recipient can move sideways between
scenes but never climb back to the album or the library.

The address a shared link starts with is chosen in this order: the **分享地址** (share
address) setting in the browser, then the `shareBase` value that `GET /api/session`
reports, then the address the app itself is served from. The setting is kept in
`localStorage`; the reported value comes from the optional `PANORAMA_SHARE_BASE`
environment variable. A deployment served from an address the recipients cannot open can
therefore point every shared link at one that works for them, and a deployment that is
reachable on an intranet can hand out links that open without a proxy.

## How to install and open it

1. Install the Mini App from the MiniMax Code community repository.
2. Open MiniMax Code and start the **临创VR全景平台** Mini App.
3. The demo album opens automatically. Create your own album, then import panoramas
   into it from the **Import scenes** page.

Nothing else is required: the Mini App has no account, no API key, and no external
service dependency.

### Supported source images

| Format | Notes |
| --- | --- |
| JPEG | Recommended. |
| PNG | Supported; the browser re-encodes to JPEG on import. |
| WebP | Supported. |

Source images up to 40 MB are accepted. Non 2:1 images are letter-boxed into the
centre of the 2:1 frame, so nothing is cropped. For the best result, start from a
2:1 equirectangular panorama of at least 4096×2048; the stored frame is 2048×1024
JPEG, which keeps a large case library small.

## Tested environment

- MiniMax Code desktop on Windows (Windows 10, build 19045), x64.
- Node.js 25.2.1 was used for the package's local runtime checks.
- Client acceptance exercised: the album library page, the album page, the import
  page, and the viewer; light and dark themes; local file upload end to end
  (1024×2048 source normalised to 1024×512); panorama panning by drag with inertia;
  the scene strip; hotspot marker placement and navigation; the share dialog and its
  copy action; album and scene creation, editing and deletion; the empty states; and
  a page reload confirming that imported data persists.
- The scene order was accepted in the browser as well: dragging a scene card into
  another place, typing a new number into the position number of a card and the ↑/↓
  buttons of a card all store the new order on the server, the album keeps that order
  after a reload, and a shared read-only link shows the position numbers as plain
  labels with no drag handle and no order buttons.
- The Node runtime was verified separately with an automated check covering the
  library API, media serving, deep-link routing, request validation, private-address
  blocking, and persistence across a runtime restart.
- Not verified on a physical mobile device, so the gyroscope path was exercised only
  through its permission and feature-detection branches.

## Data & access

- **Files read:** user-selected image files supplied through the file picker or a
  drop target. No other local file is read.
- **Files written:** `dataDir/library.json` (album and scene metadata) and
  `dataDir/media/*` (normalised panoramas and thumbnails). `dataDir` is the
  Host-owned runtime data directory assigned to the Mini App.
- **Network hosts:** the Mini App's own loopback origin only. When a user imports an
  image URL, the server makes a single outbound `GET` to that URL. Only `http` and
  `https` are accepted, only ports 80, 443, 8080 and 8443 are allowed, and loopback,
  private, link-local and other reserved addresses are rejected, so the import route
  cannot be used to probe the local network.
- **Spawned processes:** none.
- **Agent turns:** none. The Mini App does not declare `agentAccess`.
- **Conversations read:** none.
- **Tools called:** none. The Mini App does not declare `toolAccess`.
- **Microphone, camera, notifications:** none. The Mini App does not declare
  `deviceAccess`.
- **Host navigation read:** not declared.
- **Connectors:** none. The Mini App does not declare `hostConnectorAccess`.
- **State:** all durable state lives in the Host-owned `dataDir` described above.
  The browser storage only keeps the optional owner key and the share-link base
  address; no album or scene data is stored there.

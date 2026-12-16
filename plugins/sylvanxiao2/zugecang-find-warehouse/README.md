# Zugecang Warehouse Finder · 租个仓 · 找仓

A read-only Mini App for finding warehouses for rent: browse 20 cities, filter by intended use,
floor area, daily rent and certification, sort the matches, and read each listing's technical
parameters — with a self-drawn engineering plan that plots every hit.

[简体中文](README.zh-CN.md)

## What it does

- **City rail** — 20 cities with live listing counts, plus a "near me" entry.
- **Filters** — intended use (cross-border e-commerce, cold chain, transit sorting, FMCG,
  manufacturing, hazardous chemicals), floor-area band, daily rent cap, certified only, vacant only.
- **Sort** — recommendation, distance, price, area, newest.
- **Near me** — place a reference point, pick a 5 / 10 / 30 / 100 km radius, and results are ordered
  by true great-circle (Haversine) distance.
- **Warehouse plan** — an engineering-drawing style map drawn programmatically with an
  equirectangular projection: street grid, warehouse blocks scaled by floor area, a scale bar and a
  title block. Blocks are clickable and keyboard-activatable; selecting one highlights the matching
  card.
- **Listing detail** — a drawer with ten technical parameters (area, ceiling height, storeys, floor
  load, fire rating, loading docks, power capacity, availability, publish date), use-case tags and a
  certification panel.

## Install and open

1. Put this directory into your MiniMax Code workspace as `miniapps/zugecang-find-warehouse`, or
   install the plugin directory directly.
2. Reload MiniMax Code, open the plugin list and launch **租个仓 · 找仓**.
3. The app opens at `/find`. It needs no configuration, no API key and no network access.

To work on it in place: `miniapp.init` → edit → `miniapp.publish`.

## Tested environment

- MiniMax Code **3.1.27**, Windows 10 x64 (build 26300).
- Client acceptance exercised: initial render and semantic structure, city rail counts, every filter
  group, all five sort orders, keyword search, near-me mode with radius switch and reference-point
  move, the detail drawer (open, focus placement, Escape to close), the empty state, reset, view
  state restore after a reload, and both light and dark themes (body contrast 14.18 / 15.26).
  No console errors and no failed network requests.
- The Node service was probed directly as well: catalog (20 cities / 33 listings), city filtering,
  near-me radius filtering with ascending distance order, combined filters, keyword search,
  single-listing lookup, 404 for an unknown id, and rejection of a path-traversal asset request.

## Data & access

| Item | Value |
| --- | --- |
| Files read | `miniapp/node/data/listings.json` (bundled sample data), `miniapp/client/index.html`, `miniapp/client/assets/*` |
| Files written | none — the app is read-only |
| Network hosts | none; the Node service answers only on the Host-assigned loopback port |
| Spawned processes | none |
| Agent turns | none — `permissions.agent` is not declared |
| Conversations read | none — `permissions.session` is not declared |
| Tools / Connectors | none — `permissions.tool` and `permissions.connector` are not declared |
| Microphone / camera / notifications | not used |
| Host navigation read | not used |
| File extensions handled | none |
| State storage | view preferences only (city, mode, filters, sort, radius, reference point) in the page's `localStorage` under `zugecang:light:view:v1`; `context.dataDir` is not used because the app keeps no durable domain data |

Geolocation note: Mini App pages cannot call the browser geolocation API, so near-me mode uses a
manually placed reference point — the selected city centre by default — instead of device
positioning. The UI states this explicitly.

## Sample data

All 33 listings are fictional demo records: warehouse names, addresses, prices, technical parameters
and certification numbers are invented and describe no real rentable warehouse, owner or contract.
Street-level addresses were replaced with a district-level demo label in this public copy. The
"certified" badge is a demo label, not a verification of identity or title.

## Attribution and license

This Mini App is an adaptation of the **租个仓 (Zugecang)** warehouse-rental platform: the sample
dataset, the great-circle distance model and the engineering-drawing design language come from that
project. The Node service and the client rendering layer were written for this adaptation.

- Upstream project: 租个仓 (Zugecang) — https://github.com/sylvanxiao2/zugecang
- Upstream license: Apache License, Version 2.0

This package is licensed under the Apache License, Version 2.0 — see [LICENSE](LICENSE) and
[NOTICE](NOTICE).

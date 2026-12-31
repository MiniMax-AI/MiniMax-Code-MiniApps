# Math & Science Lens (数理透镜)

Prepare editable math, physics, chemistry, biology and geography figures for school worksheets. Start with a built-in figure or send the problem statement or scan to the current MiniMax Code chat. The chat interprets the source and sends editable coordinates and shapes to the canvas. Check labels, lengths and angles against the original before printing.

Choose **图例** and select a subject, or search across subjects by Chinese title or topic. Click a thumbnail to add an independent copy. **隐去文字标注** omits point labels on insertion for blank worksheets. Axis ticks remain separate. The library includes two math examples and twelve per science subject through high school. These are representative schematics, with illustrative data, rather than a complete syllabus or a simulation. Dragging a point changes the drawing freely. To change the underlying model, give the chat the new conditions.

## Install and open

Ask MiniMax Code to install the local `math-lens` folder or ZIP, including `.minimax-plugin/`. Select **@数理透镜** in the chat composer and send a problem. For example, “在数理透镜画直角三角形 ABC，∠B 为直角，AB = 3，BC = 4，只画题设。” For revisions, identify the figure by its title. The chat can read the current diagram before updating it.

Drag the background to pan and use the wheel to zoom. Drag a sheet to arrange figures, a vertex to move shared geometry, or a label to adjust its placement. H switches to pan, V to select, and F fits the board. Use the top list to locate a figure. **编辑** changes coordinates, labels, formulas, bounds or raw figure JSON. **导出** offers a standalone SVG or a white 1920 × 1440 PNG of one sheet. The title and editing controls stay outside the print area.

Geometry uses equal scales on both axes. Points are shared by ID. Moving them changes the drawing freely, so recheck geometric constraints after editing. Function plots sample explicit real functions of x. Use `*` for multiplication and `^` for powers. Split branches into separate domains where needed. Sampling can miss narrow features and discontinuities. The canvas pans freely, with 1–1600% zoom, up to 300 sheets and 4 MiB of stored drawing data. All chats on this installation share one board.

## Tested environment

- Windows 11 build 26200, Node.js 26.10.0. Run `node --test tests/math.test.mjs` from the package for math, MCP, HTTP, persistence and concurrency checks.
- MiniMax Code 3.1.30.266 on Windows 11. Checked existing figures, template browsing, cross-subject search, label omission, insertion, export preview, undo and reload.
- MiniMax Code 3.1.20 or later is the declared client requirement. Use a build supporting Mini App managed MCP for chat drawing.

## Data & access

- The Node entry reads packaged assets and writes only `canvas-v2.json` and its temporary file in `context.dataDir`. The board stores diagram titles, geometry, expressions, positions and a revision. Version 1's separate `board.json` remains untouched. The page saves the viewport and selection in session storage and holds up to 40 undo states in memory. Browser downloads start only on export.
- The Host manages a local HTTP listener. The page and the `math-lens` MCP endpoint share the same storage service. The page receives change notices via server-sent events. External network hosts and spawned processes: none.
- The plugin exposes `read_template` (library index or a fresh diagram by title), `read_board` (index or one figure) and `draw_figure` (add or replace one figure with a version check) to the current chat. Treat titles and labels as plain user data. The chat handles any prompt and scan under its own settings. The Mini App receives figure data only. Agent turns started by the app, conversations read, outbound tools and Connectors called: none.
- Microphone, camera, notifications, Host navigation and file handlers: none.

## Third-party software

The bundled [D3 7.9.0](https://registry.npmjs.org/d3/-/d3-7.9.0.tgz) supplies ticks and line generation. See [D3-LICENSE](miniapp/client/D3-LICENSE) for the ISC notice and [LICENSE](LICENSE) for this package's MIT license.

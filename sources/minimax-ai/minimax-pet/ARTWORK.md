# MiniMax Pet artwork

The bundled `minimax-original` and `minimax-tako` pets and `icon.png` are distributed under the plugin's [MIT License](LICENSE). Copyright (c) 2026 MiniMax.

## Default pet atlas

The default mint robot is original geometric artwork. Its editable source is `scripts/generate-pet-art.mjs` in `sources/minimax-ai/minimax-pet`. It draws the character and encodes the atlas using Node built-ins, without loading external images, fonts, or models. To regenerate the atlas:

```sh
npm run generate:art
```

The generated atlas is 1536 × 2288 pixels: eight 192 × 208 cells per row, nine animation rows and two rows of look directions. It is compatible with the existing player, including idle, running, waving, jumping, failure, waiting, work and review poses. Tests compare decoded atlas pixels with a fresh deterministic generation, so PNG compression differences between Node releases do not change the atlas contract. This command preserves the separately authored `icon.png`.

## MiniMax Code octopus girl (`minimax-tako`)

The second bundled pet, shown as “MiniMax Code 章鱼娘”, is an original chibi octopus girl: pink hair, round glasses, a red sound-wave hair clip, a white blouse with a wine-red bow, and wine-red tentacles with pink suckers. It was made on 2026-11-08 with MiniMax image generation, using user-provided character images as visual references for proportions and colors. The reference images are not included in the package.

The model generated a character sheet, frame grids for each animation and nine gaze poses on a flat chroma-key background. A local script removed the background, sliced the frames, scaled them to a shared standing height and foot baseline, and assembled the exact 1536 × 2288 v2 atlas. The left-running row and the left half of the look directions are mirrored from their right-side counterparts. A small head offset strengthens each look direction. Model generation is not deterministic, so this atlas has no regeneration command; the PNG itself is the source.

Tests run the packaged Skill validator on the shipped atlas (decoded PNG, exact size, all 73 cells non-empty with transparent backgrounds, no warnings), and the HTTP smoke test checks that all three bundled pets are listed and served. Character consistency, motion and gaze direction were reviewed visually; the validator cannot judge them. Its id sorts after `minimax-original`, so the mint robot stays the default pet for a fresh profile.

## Plugin icon

The icon shows a purple octopus emerging through a mint desktop window, resting its tentacles over the front sill and waving. This ties the character to the desktop-companion concept. It was generated with OpenAI imagegen on 2026-10-26, using a user-provided octopus character image as a visual reference, then exported as a 512 × 512 transparent PNG for small plugin-icon surfaces. It is a separate asset, not a frame from the default robot atlas. The reference image is not included in the package, and the geometric atlas generator does not reproduce or overwrite this icon.

The icon was reviewed on light and dark backgrounds and at small display sizes. Tests decode the actual PNG and check its square canvas, visible content and transparency; they do not claim deterministic model reproduction. The source/distribution package check compares every shipped file byte.

## Maiyatang (麦芽糖)

The optional bundled `octopus-girl-v2` pet is a coral-pink, full-body chibi octopus girl named Maiyatang. It is a MiniMax-inspired fan character contributed by [Fectivnfy112357](https://github.com/Fectivnfy112357), not an official MiniMax character or an additional plugin. Copyright (c) 2026 Fectivnfy112357; distributed under the [MIT License](LICENSE).

The artwork was created on 2026-11-08 through the MiniMax Octopus Studio character-design workflow, using OpenAI imagegen and a user-supplied character reference. Individual action and gaze sheets were generated, then their frames were cropped, fitted proportionally, padded with transparency and assembled with Pillow. Deterministic color calibration with Pillow and NumPy matches the pink and lavender palette across animation and look rows to the lighter look-pose palette, preserving the atlas alpha channel byte for byte. The image generator is not deterministic. The final atlas is committed directly; the geometric robot generator does not reproduce or overwrite it. No third-party pet spritesheet was copied, and the reference images are not shipped.

The static, non-interlaced 8-bit RGBA PNG is 1536 × 2288 pixels, with 57 animation cells and 16 look poses. It follows the existing v2 layout and player timing, including the six-frame, 6600 ms idle cycle; it does not add FPS fields, change the player or claim 30 fps playback. Light/dark composites, full-body silhouettes and the four cardinal gaze poses were visually inspected. The packaged artwork validator decodes the actual PNG and checks every valid cell and the transparent unused cells; this does not prove artistic quality or smooth motion. The exact atlas was imported and selected through the local plugin UI on Linux; this is not acceptance of a bundled installation on macOS, Windows or the desktop window.

## MMX octopus girl (`mmx-octopus`)

The optional bundled `mmx-octopus` pet is an original chibi octopus girl: orange hair, a white vest, a brown plaid skirt and eight tentacles. It is a fan character contributed by [antianqi](https://github.com/antianqi), not an official MiniMax character or an additional plugin. Copyright (c) 2026 antianqi; distributed under the [MIT License](LICENSE).

The character sheets and the action clips were produced in 2026-11 with a locally hosted open-weight image and video diffusion model driven from ComfyUI. A local pipeline cut the subject out of every rendered frame with a local segmentation model, and a per-row frame selection then chose the window that actually performs the requested action. All frames share one standing height; the foot baseline of a row is the lowest foot among that row's selected frames, so grounded frames sit on one baseline while airborne frames keep their relative lift.

The nine rows map to the player states as follows.

| Row | State | Source clip | Frames | Pose |
| --- | --- | --- | --- | --- |
| 0 | `idle` | `idle-01` | 6 | Standing, breathing and blinking |
| 1 | `running-right` | `move-03` | 8 | Right-facing profile run cycle |
| 2 | `running-left` | `move-03` | 8 | Left-facing profile run cycle |
| 3 | `waving` | `click-01` | 4 | Greeting with both hands raised |
| 4 | `jumping` | `drag-01` | 5 | Arms up, takeoff, apex, landing |
| 5 | `failed` | `click-03` | 8 | Head down, arms crossed, sulking |
| 6 | `waiting` | `think-01` | 6 | Standing, hand at the chin, attentive |
| 7 | `running` | `work-01` | 6 | Standing, hands clasped, focused on the task |
| 8 | `review` | `cele-01` | 6 | Hands clasped, pleased with the result |

Both running rows come from one continuous 360-degree run clip: the right-facing and the left-facing profile halves of that turn. The waiting, running and review rows are near-still poses, like the bundled default pet's rows, which carry the meaning in the pose rather than in large movement. The `failed` row is a sulking reaction; the source footage contains no literal failure gesture. The working row keeps a full-body standing pose: the footage that types on a keyboard also contains the keyboard, and the footage that bends over the desk is a close-up that breaks the shared scale. The frame counts follow the official layout (6/8/8/4/5/8/6/6/6) and the unused trailing cells of the shorter rows stay fully transparent.

This pet ships the v1 layout, so it has the nine animation rows and no look directions; the player treats it accordingly, and the mouse-follow feature stays unavailable for it. The static, non-interlaced 8-bit RGBA PNG is 1536 × 1872 pixels with 57 valid cells. The packaged artwork validator decodes the actual PNG and checks every valid cell, the transparent background and the cell edges; this does not prove artistic quality or smooth motion. Model generation is not deterministic, so this atlas has no regeneration command; the PNG itself is the source. No third-party pet spritesheet was copied, and the source videos are not shipped.

## Chao Yin (潮音 · MiniMax 老师)

Chao Yin (octopus-chao-yin) is an optional chibi pet with black-framed glasses, waveform headphones and four tentacles beneath her skirt. This MiniMax-inspired fan character was contributed by [hhw247485038](https://github.com/hhw247485038). Copyright (c) 2026 hhw247485038. The atlas is distributed under the [MIT License](LICENSE).

The art was made in November 2026 using the contributor’s three-view character sheet as a reference for OpenAI ImageGen. The generated poses were cut out, scaled to a shared character height and aligned at the feet. The right-facing run has eight gait phases, mirrored for the left-facing run. Jump frames retain their vertical lift. The layout combines 57 animation frames and 16 look directions in a static, transparent 1536 × 2288 RGBA PNG. The reference sheet and intermediate renders are omitted from the package.

The artwork validator checks all 73 cells, and the service smoke test checks that the pet appears in the bundled catalog and its atlas is served. The same atlas was imported, selected and displayed in MiniMax Pet’s detached desktop window using MiniMax Code 3.1.19.232 on Windows.

## Chao Yin activity sheet

`miniapp/client/pets/chao-yin-activity.png` extends the Chao Yin artwork contributed by hhw247485038. The regular atlas still supplies her base actions and gaze poses. The transparent activity sheet is 2304 × 2288 pixels with twelve 192 × 208 cells per row. From the top, the rows are thinking, glancing at the screen, typing, drinking coffee, dozing off, adjusting her glasses on completion, dangling when picked up, breathing asleep, stretching, listening to her headphones, and waking with a start.

OpenAI ImageGen used a standing frame of the current Chao Yin as its reference. The prompt called for the same front-facing character and proportions, a shared open rose-colored laptop in the first three actions, then lifting and lowering a coffee mug and dozing before waking. Frames were separated from the transparent sheet and aligned to the existing character's scale and foot baseline.

The completion row was generated with ImageGen from a neutral frame in the doze row. The four frames use the same silhouette and camera angle and show Chao Yin lifting one hand, nudging her glasses with a small smile, and returning to rest.

ImageGen supplied the dangling pose for the held row, with loose arms and bent legs. Twelve frames carry the sway through a full cycle around a fixed point at the center of her belt. The head and legs lean in opposite directions around the waist, and the feet lift slightly near the ends of the sway.

The sleeping row applies a small breathing motion to the original closed-eye pose. The stretch, headphones, and startled wake rows use ImageGen key poses referenced to the existing standing and sleeping frames. The key poses share the existing foot baseline and character scale, with interpolated frames between them.

The coffee row adds two puffs of breath over the mug before the original sip. The stretch row adds a longer overhead reach, a yawn and the release. The headphones action loops its nod frames between the raise and lower gestures.

## MiniMax娘 · 甶丶 (`octopus-minimax-fuzhu`)

MiniMax娘 · 甶丶 (`octopus-minimax-fuzhu`) is an optional chibi fantasy diva octopus girl with strawberry-pink to coral-orange twin buns, charcoal-black ribbons, a five-peak waveform hair clip, a black-and-white corset dress with a sunset-starry gold-trimmed capelet, and six coral-pink tentacles. This MiniMax-inspired fan character was contributed by [fuzhu-ai-chan](https://github.com/fuzhu-ai-chan) (`@甶丶`), not an official MiniMax character or an additional plugin. Copyright (c) 2026 甶丶 (fuzhu-ai-chan). This pet spritesheet atlas is distributed under the [MIT License](LICENSE) (separately from the contributor's broader fan character art library).

The artwork was created in December 2026 using the contributor's original fantasy MiniMax-chan character art as a visual reference with OpenAI ImageGen to generate a standalone base sprite and per-track pose and gaze grids on transparent backgrounds. A local Python/Pillow/NumPy script cleaned low-alpha background haze, sliced every frame, scaled sprites to a shared standing height, aligned feet to a consistent baseline (retaining jump squash-and-stretch lift and running bounce), mirrored the right-facing run into the left-facing run, and assembled the static, non-interlaced 8-bit RGBA 1536 × 2288 PNG (57 animation frames and 16 look directions). Model generation is not deterministic, so the committed PNG is the distributable source of truth; reference character portraits and intermediate renders are omitted from the package.

The packaged artwork validator checks all 73 cells (0 warnings), and the service smoke test checks that the pet is listed in the bundled catalog and served with its exact bytes. The same atlas was imported, selected and exercised in MiniMax Pet's detached desktop window using MiniMax Code 3.1.22 on Windows 11 (macOS and Linux desktop windows were not tested).

No externally sourced pet spritesheet is included. User-imported artwork is not part of this distribution and keeps its own license.

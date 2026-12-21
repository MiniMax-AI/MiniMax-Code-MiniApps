# Charmmy's New Year English Quest (`charmmy-word-quest-miniapp`)

English | [简体中文](./README.zh-CN.md)

A hand-drawn doodle-style English game with a New Year theme. Read the sentence at the bottom,
find the monster holding the word that fits the blank, and hit it with Charmmy's big red pen.

## Game

- Four levels, six questions each, twelve stars in total:
  1. New Year's Eve Market: confusable verbs (borrow / lend, look / watch / see, say / tell, spend / cost).
  2. Snowy Night Park: words that look or sound alike (quiet / quite, lose / loose, advice / advise, accept / except).
  3. Fireworks by the River: high-frequency phrases (give up, put off, look forward to, set off, count down).
  4. Midnight Countdown: a boss fight on time prepositions and exclamations; each correct answer tears off a page of the old calendar.
- A wrong hit flips the monster's sign to show what its word means, then turns it into a berserk monster.
- Two hints per level reveal the Chinese meaning of every option. Defeating small monsters fills an energy bar for a screen-clearing spin attack; hot tea on the ground restores health.
- Results screen with accuracy, time and a mistake list; tap a sentence to hear it again. Finishing the boss shows a certificate and New Year fireworks.
- Teacher mode unlocks every level at once.
- Controls: WASD / arrow keys to move, J / Space / mouse click to hit (hold to keep hitting), K / Shift to dash, L for the spin attack, H for a hint, Esc to pause. On touch screens: on-screen stick and buttons.
- English voice-over, sound effects and background music are embedded in the page; no network access is needed.

## Install

Give this directory (or a ZIP of it) to the Agent in MiniMax Code and ask it to install the Mini
App. The package is complete and runnable as it is: the Host installs no dependencies and runs no
build.

## Open

Ask the Agent to open "茶米元旦英语闯关", or open it from the Mini App entry.

## Deep links

The page reads URL parameters on the `/game` route:

- `?level=3` starts level 3 at once, even if it is still locked; `?level=3&intro` shows that level's intro first.
- `?state=levels` opens the level select, `?state=ending` jumps to the ending.

## Tested environment

- MiniMax Code 3.1.27 on Windows (build 10.0.26300), page opened in the File Panel at 725x779 CSS px.
- Exercised: local publish and runtime readiness; page load with no console errors and no requests
  other than the page and its embedded fonts; keyboard start, level intro, play, movement, attack
  and pause (run before the debug hooks were removed; after removal, load and start to level intro
  were checked again).
- Not exercised: touch controls, mouse-click attack, levels 2 to 4 and the ending, audio output, and
  whether progress survives a restart of the Mini App.
- Known limitation: on a host that reports touch support, a panel taller than it is wide makes the
  page draw its own "rotate your phone" overlay over the game.

## Data & access

- Files: reads only its own `miniapp/client/index.html`. Writes nothing.
- Network: none. Fonts, audio and voice-over are embedded in the page.
- Processes: none beyond its own Node HTTP server.
- Agent turns, conversations, tools, Connectors, microphone, camera, notifications, Host navigation
  read, file extensions handled: none.
- State: game progress (unlocked levels, stars, teacher mode, sound and music switches) is kept in
  the page's browser localStorage under the key `chami_newyear_quest_v1`; the Node service stores
  nothing.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The single-file game page served at /game
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }
icon.png                      Plugin icon
```

The game source is not part of this package; the page is the built single file.

## Third-party assets

- Fonts embedded in `miniapp/client/index.html`: Patrick Hand, Kalam, Xiaolai (小赖字体) and ZCOOL KuaiLe (站酷快乐体), each distributed under the SIL Open Font License 1.1 (https://openfontlicense.org).

## License

[MIT](./LICENSE)

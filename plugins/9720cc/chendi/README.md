# Chendi (沉底) for MiniMax Code

[简体中文](README.zh-CN.md) · **English**

Two engines for the two moments when your own words will not come.

- **Clarify** — your head is full of mush. Say the messy version out loud. Chendi asks one
  question at a time, up to four rounds, and every candidate answer is grown from words you
  actually said. It ends in one sentence you can repeat to someone else.
- **Rehearse** — you are about to walk into a conversation and freeze. Describe the scene.
  Chendi writes three openings in different tones, then lets the other person push back
  (skeptical, cold, agreeable) so you can practise your way through it. It ends with three
  lines to say out loud, the traps to avoid, and a short pre-flight checklist.

![The clarify view of the Mini App](./screenshot.png)

Voice in, text out: hold the mic button and talk; everything after that is text you can edit.

Mini App `1.0.0` for MiniMax Code desktop `>=3.1.20`.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `chendi/` (`~/.minimax/plugins/chendi/` by default). Restart MiniMax Code and ask
the Agent to "Open 沉底".

## Using it

### Clarify a thought

1. Open the Mini App from a local chat: **Add tab → Mini Apps → My Mini Apps → 沉底 → Use**.
2. Say or type the messiest version of the thought. Do not tidy it up.
3. Answer the questions, one at a time. Each round offers a few candidate answers taken from
   your own words; pick one or type your own. Say "enough" to skip to the conclusion early.
4. Read the one-sentence proposition. Edit it until you could say it out loud in front of the
   person you have in mind.
5. Save it to the library. A saved card keeps the card, the next step, the first line and the
   answer to a counter-question.

### Rehearse a conversation

1. Describe the scene: who, where, how long, and what you want out of it.
2. Pick one of three openings. They differ in tone: plain, warm, and one with a hook.
3. Choose the reaction most likely to happen. Chendi answers it and names the trap in that
   exchange. Up to three rounds, or stop whenever the opening feels right.
4. Take the three closing lines, the list of traps and the pre-flight checklist with you.

### The library

Everything you save lands in the library: clarify results and rehearsals side by side, each
with its date and its key lines. Deleting a card asks once more before it goes.

## How it behaves

- **The Agent does the coaching.** Each question or reply is one Agent turn in this Mini App's
  own session. If the Agent permission is switched off, Chendi falls back to a built-in rule
  engine and says so in the page, so the app stays usable.
- **Your own words are the material.** The prompt asks the model never to invent experiences,
  people or numbers you did not mention, and the candidate answers are built out of your
  original sentence.
- **Nothing leaves your machine.** The page talks only to its own Mini App server, the server
  talks only to the Host's Agent, and the only file written is your library inside the Mini
  App's private state directory.
- **The page keeps your place.** An unfinished session is stored server-side and restored when
  you reopen the app; the view you were on is restored after a page reload.

## Tested environment

- MiniMax Code 3.1.30 on macOS 27.2.1 (Apple silicon). Installed from this directory, opened
  through the Agent, page rendered.
- Exercised end to end: clarify (input, four answered rounds, conclusion reached without
  skipping, proposition edited, saved), rehearse (scene, three openings, one chosen, two
  exchanges with pitfall notes, closing three lines, saved), library listing and delete,
  unfinished-session restore after a page reload, and the light and the dark theme. No console
  errors and no failed requests.
- Not verified: Windows; a live spoken utterance through the microphone (the capture path and
  `speech.transcribe` were exercised, but a full human voice was not transcribed end to end);
  the built-in rule fallback driven from the client (the fallback itself was exercised in
  separate local tests with the Agent grant withheld).

## Data & access

- **Files read**: `miniapp/client/index.html` from the package root, to serve the page.
- **Files written**: one file, `library.json`, in the Mini App's private state directory
  (`context.dataDir`). It holds the saved cards and any unfinished session.
- **Network hosts**: none. The page talks to its own loopback server only; no external host is
  contacted.
- **Processes spawned**: none.
- **Agent turns**: yes — `context.agent.run`, one turn per clarify question, per conclusion,
  per set of openings, per reply and per closing, all inside this Mini App's own sessions.
- **Conversations read**: none. `permissions.session` is not declared and the Mini App never
  lists or reads your chats.
- **Tools and Connectors called**: none.
- **Microphone**: yes — `getUserMedia({ audio })` to capture and
  `window.miniapp.speech.transcribe` to turn the audio into text. Switch it off in the plugin
  details and the app tells you to type instead.
- **Camera**: not used. **Notifications**: not used.
- **Host navigation read**: no.
- **File extensions handled**: none.
- **Where state is stored**: `library.json` inside the Mini App's private state directory,
  which the Host owns and opaque to the app. Uninstalling the plugin removes it.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, declared permissions
miniapp/client/index.html     The page served at /dashboard
miniapp/client/client-api.ts  Type declarations for the page APIs (window.miniapp); not loaded at runtime
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
miniapp/node/coach.mjs        Prompts, response normalizers and the built-in rule engine
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
catalog.json                  Entry in the repository catalog
screenshot.png                Screenshot of the page
```

## License

[MIT](./LICENSE)

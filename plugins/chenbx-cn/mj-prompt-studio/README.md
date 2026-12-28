# MJ Universe Prompt Studio (`mj-prompt-studio`)

A prompt builder for the **MJ Universe Campus** style of AI short drama — Marvel characters dropped
into a Chinese high school, rendered in a deliberately low-budget AI look with TTS voiceover.

Pick a character, a campus scene, a shot size and an action, and the app assembles a complete,
copy-ready image prompt with the **locked style suffix and negative prompt already attached**, so a
consistent look never depends on remembering to paste them. It also emits an image-to-video motion
prompt and a Seed TTS 3.0 voice suggestion for the same shot.

Everything ships inside the page: no network calls, no external service, no API key.

## What it does

- **12 character cards** (Thanos, Rocket, Iron Man, Doctor Strange, ancient one, Captain America,
  Hulk, Thor, Xiaomin, JARVIS, Ant-Man, Thanos' father), each with a reusable subject description,
  the **anchor words** that keep the character from changing face between shots, and a voice profile.
- **8 campus scenes** (classroom, evening study classroom, dormitory, canteen, corridor, sports
  ground, school gate, snowy day) and **4 shot sizes**.
- **Outputs**: image prompt (Chinese), image prompt (English, for Midjourney / SD / Flux), negative
  prompt, image-to-video motion prompt, and a Seed TTS 3.0 voice card.
- **Snippet library**: save the combinations you reuse. They persist in the Host-owned runtime
  directory, so they survive a reload and a restart of the Mini App.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `mj-prompt-studio/` (`~/.minimax/plugins/mj-prompt-studio/` by default; the root
README's Install section explains where that directory is). Restart MiniMax Code and ask the Agent
to **"Open MJ宇宙校园 提示词工坊"**.

## Using it

1. Click a character. The anchor words under **角色锚点词 / Character anchor words** show what must
   appear in every shot of that character.
2. Choose a scene, a shot size, a body action and a camera move. Add anything else in
   **额外描述 / Extra description**.
3. Copy the Chinese or the English prompt into your image tool. The style suffix and the negative
   prompt are already part of the text.
4. Copy the motion prompt into your image-to-video tool. Keep the action small — the prompt says so
   on purpose, because large motions are what breaks generated video.
5. Copy the voice card into Seed TTS 3.0: the first line is the voice description to use in voice
   design, the second is a tagged example line.
6. Save the combination to the snippet library if you will use it again.

## Tested environment

- MiniMax Code 3.1.30 on Windows 11 (x64, build 26200). Installed from this directory, opened
  through the Agent, page rendered.
- Client acceptance exercised in that session: initial view and structure, light and dark themes,
  character switching (the prompt, anchor words, motion prompt and voice block all update together),
  snippet save → page reload → still present → delete → empty placeholder, and a console/network
  check with no errors.
- Not verified in that session: the actual image and video output of third-party generators, which
  depend on the user's own accounts and quotas.

## Data & access

- **Files**: reads only its own `miniapp/client/index.html`. Writes nothing outside its own runtime
  directory.
- **Network**: none. The page never contacts an external host.
- **Processes**: none.
- **Agent turns**: none. The app does not run Agent or session calls.
- **Conversations read**: none.
- **Tools and Connectors called**: none.
- **Microphone, camera, notifications**: not used.
- **Host navigation read**: not used.
- **File extensions handled**: none.
- **State**: saved snippets are written to the Host-owned runtime directory (`context.dataDir`) as
  `snippets.json`. The last selection on the page is kept in the browser's local storage as view
  state only.
- **Clipboard**: the copy buttons write the generated text to the system clipboard from the page.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog entry for the repository README tables
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /dashboard (character cards and prompts are inline)
miniapp/client/client-api.ts  Type declarations for the page APIs (window.miniapp); not loaded at runtime
miniapp/node/server.mjs       Node entry: start(context) → { dispose }, plus the snippet routes
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
```

## Notes

- **MJ** here is a community label for this fan-fiction genre, not Midjourney. The app does not call
  any image generator; it only produces prompt text for the tool of your choice.
- The character and scene descriptions are adapted from the community **MJ Universe setting wiki**
  (CC BY-SA 4.0, <https://github.com/merlinyan05/mj-universe-wiki>), a fan-made collection of this
  genre's settings, names and running gags. Those settings are fan fiction and are not part of any
  official Marvel property. The prompt wording in this app is original text written for it; the
  underlying details come from that wiki and from the original short films.
- Marvel characters are trademarks of their respective owners. This is a fan tool and is not
  affiliated with or endorsed by Marvel, Disney, or Bilibili.
- When you publish anything you generate with this app, follow the AI-content labelling rules that
  apply to your platform.

## License

[MIT](./LICENSE)

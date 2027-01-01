# MOSS-Image Studio

English | [简体中文](README.zh-CN.md)

A local text-to-image Mini App for **MOSS-Image** (OpenMOSS 13.5B) running on a ComfyUI instance on your own machine. Type a prompt on the left, pick an aspect ratio and size, and the Node service submits the official MOSS-Image text-to-image workflow to the local ComfyUI service and shows the result on the right. Every result, its parameters and the form draft stay on this computer.

## What it does

- **Prompt and negative prompt** — up to 2000 characters for the prompt and 600 for the negative prompt (defaults to `nsfw, worst quality, bad anatomy, watermark, jpeg artifact`).
- **Aspect ratio and size** — eight aspect ratios from 1:1 to 21:9, and 0.5 / 1.0 / 1.5 megapixels.
- **Prompt expansion** — on by default: the local Qwen 3.5 text encoder first rewrites the prompt into a detailed English caption (about 20–30 seconds extra). Turn it off to feed the prompt to the model directly.
- **Steps and seed** — 4–50 sampling steps (default 25) and an optional seed; leave the seed empty for a random one.
- **One task at a time** — while a job is queued or running (or ComfyUI is busy with another task) the generate button is disabled and a progress line shows the elapsed time.
- **Result and history** — the latest results are listed under “最近生成” (Recent), click one to view it again, and “沿用这组参数” (Reuse parameters) copies that result’s settings back into the form.
- **Connection status** — the header shows whether the local ComfyUI service is connected; a “重新检测” (Recheck) button probes it again. When it is not connected the generate button is disabled and the page explains that ComfyUI must be started first.

## Requirements

This Mini App does not install any model or service. It needs a running **ComfyUI** with the **MOSS-Image** files on the same computer:

- ComfyUI reachable at `http://127.0.0.1:8188` (the default ComfyUI port). The address is fixed in the Node service; there is no in-app setting to change it.
- Model files from `Comfy-Org/MOSS-Image` on ModelScope, placed in ComfyUI’s model folders:
  - `models/diffusion_models/moss_image_sft_int8_convrot.safetensors`
  - `models/text_encoders/qwen3.5_9b_w4a8_gptq.safetensors`
  - `models/vae/flux2-vae_small.safetensors`

The workflow template is the API-format prompt of ComfyUI’s official “MOSS-Image: Text to Image” template. If you use another ComfyUI installation, start it on port 8188 with these files in place.

## Install and open

Copy this whole directory, including the hidden `.minimax-plugin` directory, into the `plugins` folder inside your MiniMax Code data directory (by default `~/.minimax/plugins/`):

| System | Target path |
| --- | --- |
| Windows | `C:\Users\<username>\.minimax\plugins\moss-image-studio` |
| macOS | `/Users/<username>/.minimax/plugins/moss-image-studio` |
| Linux | `/home/<username>/.minimax/plugins/moss-image-studio` |

Restart MiniMax Code or enable the plugin, then open the Mini App **MOSS-Image 轻应用** from the plugin list. Start ComfyUI first (for example from Kano, where the ComfyUI bundle used for testing was installed), then click **重新检测** if the header still shows a disconnected state.

## Tested environment

- **MiniMax Code**: 3.1.31 on Windows 11 (x64, 10.0.26300).
- **Service**: Kano-managed ComfyUI 0.50.0 on `http://127.0.0.1:8188` (Python 3.13.5, PyTorch 2.14.1 CUDA 13.0) with an NVIDIA GeForce RTX 5070 12 GB; model files listed above (int8 / w4a8 variants).
- **Exercised in the real Mini App page**: end-to-end text-to-image generation with prompt expansion on (25.5 seconds, 1024×1024, 25 steps); while generating, the generate button was disabled and the elapsed-time line was shown; after reloading the page the result, history entry and form draft were still present (also after the app runtime restarted); empty prompt submission showed the inline validation message and submitted nothing; “Reuse parameters” refilled the form; light and dark themes were both checked for readability; the browser console showed no errors and no failed network requests.
- **Not verified**: the disconnected-service state was not exercised live (it requires stopping ComfyUI); a narrow viewport (below 860 px, where the layout switches to one column) was not screenshotted separately.
- No Agent turns, session reads, tool calls, connectors or device permissions are used.

## Data & access

- **State stored**: durable job records (`jobs.json`) and the active-job marker (`active.json`) are written atomically to the Host-provided plugin data directory. The browser keeps only view preferences in `localStorage`: the form draft and the selected result id.
- **Files read**: the generated images are fetched from ComfyUI’s `/api/view` through the Node service and shown in the page. The app writes no user files.
- **Network hosts**: the Node service talks only to the local ComfyUI service at `http://127.0.0.1:8188` (`/api/system_stats`, `/api/queue`, `/api/prompt`, `/api/history/<id>`, `/api/view`). The page talks only to its own Node service through same-origin relative URLs. No other hosts are contacted.
- **Spawned processes**: none.
- **Agent turns / conversations read / tools called**: none.
- **Microphone, camera, notifications**: not used.
- **Host navigation read**: not used.
- **File extensions handled**: none.
- **Permissions declared in `miniapp/miniapp.json`**: none.

## Known limitations

- Only text-to-image with the fixed MOSS-Image template is supported (no image-to-image, LoRA selection, batch queue or history deletion).
- The app expects ComfyUI on port 8188 on the same computer; it does not manage or start ComfyUI.
- Images are saved by ComfyUI in its own output folder; the Mini App only lists and displays them.

## License

MIT, see [LICENSE](LICENSE).

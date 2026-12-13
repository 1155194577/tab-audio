# Campus Short Video Director (Track 12)

Open `/campus` on the Tab Audio Worker. Paste a knowledge point, lesson plan, or textbook paragraph (up to 1,200 characters). Choose Traditional or Simplified Chinese, a presenter design, and a Mandarin voice. Try `等值分數`, `分数`, or `閱讀提問` for passages covered by the starter index.

CSV is UTF-8, with an `input` column and optional `kind` and `language` columns. A batch can contain up to 20 lessons, processed in order in the current browser tab:

```csv
input,kind,language
等值分數,knowledge,zh-Hant
统编语文,knowledge,zh-Hans
"记录你观察到的现象。
写下一个问题。",lesson,zh-Hans
```

Review the claim-level audit before publication. A verified claim matches a vetted excerpt or a curated Chinese rendering from the starter index. A broad topic hit does not verify an arbitrary assertion about that topic. Uncovered claims remain **unverified**; saving script edits reruns the audit. The checked-in source index covers selected passages, not the entire curricula. Export produces a ZIP with each chosen edition's MP4, SRT, cover PNG, storyboard, platform post copy, and a citation audit.

## A2A and MCP

The public, stateless JSON-RPC A2A agent card is at `/.well-known/agent-card.json`. Its `message/send` endpoint accepts one A2A `DataPart` containing `{ "skill": "<name>", "args": { ... } }`. No lesson text is persisted in the Worker. The same operations are discoverable on the existing authenticated `/mcp` endpoint using a Tab Audio API key:

| Tool | Input | Output |
| --- | --- | --- |
| `campus_search_curriculum` | `query` | Indexed source excerpts, locators and links |
| `campus_generate_storyboard` | `input`, optional `kind` and `language` | Editable draft and audit |
| `campus_adapt_platform` | `storyboard`, `platform` | Edition with its own timing, scene sequence and posting metadata |
| `campus_broadcast` | `edition`, optional `presenter` and `voice` | Narration and presenter timeline |
| `campus_render_vertical` | `broadcast` | Render manifest and browser render URL |
| `campus_produce` | Draft input plus optional `platforms`, `presenter` and `voice` | End-to-end plan and render manifests |

Pass the storyteller's output to the platform adapter, pass the edition to the broadcaster, and pass the broadcast to the renderer. Save the returned render manifest itself (the MCP structured content) as a JSON file and load it at the returned `renderUrl` to synthesize, preview or download the corresponding video. The Worker does not encode MP4 or serve generated binary assets. Drafts use structured teaching templates; this workflow does not call Workers AI. Client-side rendering reuses Tab Audio's PCM reader and speech-energy alignment for estimated word timing; the native FFmpeg renderer is not required on the Worker.

Use a current Chrome or Edge browser with H.264 WebCodecs support. The browser downloads Noto font subsets and the local Mandarin eSpeak NG engine on demand. Audio is synthesized on-device; presenter mouth motion follows its speech envelope. The synthesized background loop is original and royalty-free. Package generation can take a few minutes for all four editions.

The accompanying eSpeak NG distribution is under GPL-3.0-or-later; its [source and build instructions](https://github.com/ianmarmour/espeak-ng.js/tree/eec88dbcc1482b1a03a76cf9d2025a0acde8982e) and `/licenses/espeak-ng/LICENSE` are available. The [AAC fallback](https://github.com/Vanilagy/mediabunny/tree/main/packages/aac-encoder) uses FFmpeg compiled to WASM.

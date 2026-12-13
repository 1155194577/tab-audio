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

Review the spoken narration and claim-level audit on each platform tab, then select **Approve script** to unlock narration, preview, and video export. Applying edits reruns the audit, and changing any text resets approval. A verified claim matches a vetted excerpt or a curated Chinese rendering from the starter index. A broad topic hit does not verify an arbitrary assertion about that topic. Uncovered claims remain **unverified**. The checked-in source index covers selected passages, not the entire curricula. Export produces a ZIP with each chosen edition's MP4, SRT, cover PNG, storyboard, platform post copy, and a citation audit.

## A2A and MCP

The public, stateless JSON-RPC A2A agent card is at `/.well-known/agent-card.json`. Its `message/send` endpoint accepts one A2A `DataPart` containing `{ "skill": "<name>", "args": { ... } }`. No lesson text is persisted in the Worker. The same operations are discoverable on the existing authenticated `/mcp` endpoint using a Tab Audio API key:

| Tool | Input | Output |
| --- | --- | --- |
| `campus_search_curriculum` | `query` | Indexed source excerpts, locators and links |
| `campus_generate_storyboard` | `input`, optional `kind` and `language` | Editable draft and audit |
| `campus_adapt_platform` | `storyboard`, `platform` | Edition with its own timing, scene sequence and posting metadata |
| `campus_broadcast` | Reviewed `edition`, `approved: true`, optional `presenter` and `voice` | Narration and presenter timeline |
| `campus_render_vertical` | Approved `broadcast` | Render manifest and browser render URL |
| `campus_produce` | Draft input or reviewed `storyboard` with `approved: true`; optional `platforms`, `presenter` and `voice` | Draft review checkpoint or approved render manifests |

Workers AI drafts the lesson using retrieved passages; the Worker independently checks citations and falls back to structured teaching templates if inference fails. Review the adapter's edition before passing it to the broadcaster with approval. Save the renderer's output (the MCP structured content) as a JSON file and load it at the returned `renderUrl` to review, preview, or download the video. The Worker does not encode MP4. Client-side rendering uses the speech envelope for presenter motion and estimated subtitle word timing.

Use a current Chrome or Edge browser with H.264 WebCodecs support. With the `ELEVENLABS_API_KEY` Worker secret configured, approved narration is sent to ElevenLabs using `eleven_multilingual_v2` and a fixed Mandarin-capable voice. Set the credential with `wrangler secret put ELEVENLABS_API_KEY`; do not put it in Worker vars or commit it. If no server provider is configured, Campus uses the local eSpeak NG engine without calling the server speech endpoint and shows a **Local voice** note. If a configured provider fails, Campus switches to eSpeak NG and explains the fallback. The studio voice choice applies to eSpeak NG. The original background loop is royalty-free.

Optionally set the Worker variable `CAMPUS_TTS_MODEL` to override ElevenLabs with a compatible Workers AI model that accepts `{ prompt, lang: "zh" }` and returns MP3 bytes or base64 MP3 in an `audio` field. The Worker advertises availability on the Campus page, and `POST /api/campus/tts` still requires approval and applies the existing request and rate limits.

The accompanying eSpeak NG distribution is under GPL-3.0-or-later; its [source and build instructions](https://github.com/ianmarmour/espeak-ng.js/tree/eec88dbcc1482b1a03a76cf9d2025a0acde8982e) and `/licenses/espeak-ng/LICENSE` are available. The [AAC fallback](https://github.com/Vanilagy/mediabunny/tree/main/packages/aac-encoder) uses FFmpeg compiled to WASM.

# Tab Audio

A native Rust audio editor for the **Tab → Tab → Tab** workflow. Read the transcript, review ghost edits, and hear the join every time you accept a cut. The original WAV never changes.

![Tab Audio showing a filler suggestion in the bundled diary transcript](docs/screenshots/01-ghost-edit.png)

## Try it

### macOS desktop app (Tauri)

The Mac desktop app wraps the React/Material UI/Monaco editor in [Tauri v2](https://v2.tauri.app/) on top of the native Rust audio backend (CPAL playback/recording, local saves, online/offline agent, and local Mimi / SpeechTokenizer codecs):

```sh
npm ci
npm run build:desktop
cargo run --manifest-path src-tauri/Cargo.toml --locked
```

To build a native macOS `.app` / `.dmg` bundle, install the Tauri CLI (`cargo install tauri-cli --version '^2'`) and run `cargo tauri build`. Optional Rust features (`mimi`, `whisper`, `silero`, `fish`) forward from `src-tauri`, e.g. `MIMI_MODEL=/path/to/model.safetensors cargo run --manifest-path src-tauri/Cargo.toml --locked --release --features mimi`.

### Native egui desktop / CLI

On Ubuntu, install the desktop audio build dependencies and run with current stable Rust:

```sh
sudo apt-get install pkg-config libasound2-dev
cargo run --locked
```

The desktop window opens an embedded 28-second synthesized audio diary. No network, model, or API key is required. Press **Tab** three times to remove “Um,”, tighten the long pause, and cut the first “I started” retake. Each Tab applies the cut, selects the next suggestion, and plays a one-second pre-roll into the edited join.

| Control | Action |
| --- | --- |
| Tab / Esc | Apply / skip the current suggestion |
| Shift + Tab | Return to the previous pending suggestion |
| Space | Play/pause the edited audio. The transcript follows and highlights the playing word without clearing a selection. |
| Click a word | Place the word caret and play just that word |
| Click or drag on the waveform | Seek in source time |
| Drag, Shift + click, or Shift + arrows | Select words (Shift + click also selects token frames on desktop) |
| Arrows | Move the caret by word or row. The landing word is highlighted while it plays; arrows skip cut words. The playhead stays at the caret for Space to resume. |
| Home / End | Move to the start / end of the row; Ctrl/Cmd + Home / End goes to the start / end of the transcript |
| Ctrl/Cmd + A | Select the entire transcript |
| Type or paste | Insert at the transcript caret or replace the selected words; Tab applies the proposal, Esc skips it |
| Delete / Backspace | Propose deleting selected words or the next / previous word beside the caret; selected token frames still cut directly |
| Ctrl/Cmd + C / X | Copy the selected words / copy and propose deleting them |
| Ctrl + Z (Cmd + Z on macOS) | Undo the last apply, skip, or manual cut |
| Ctrl/Cmd + Shift + Z or Ctrl + Y | Redo the last undone edit |
| Ctrl + I (Cmd + I on macOS) | Open the inline agent prompt |

**Export WAV** writes a new 16-bit PCM file in the working directory (`tab-audio-edited.wav` for Crossfade, `tab-audio-mimi.wav` or `tab-audio-speechtokenizer.wav` for the codecs). Set `TAB_AUDIO_EXPORT` to choose another path. Exports refuse to overwrite existing files.

Fully cut words are hidden; Undo restores them.
Typed words that match the source transcript reuse audio from the nearest matching word. Unmatched words are underlined in amber as pending infill. Supported browsers can speak them with the system voice during arrow preview and playback, with no API key; desktop leaves them silent. Browser speech is not recorded into the WAV, and export warns when it omits pending words. Sessions with inserted words use Crossfade for playback and export even if a token codec is selected.

## Browser edition

The browser edition opens the bundled diary and supports the same Tab/Esc review, manual word cuts, Crossfade playback, and Ctrl+I (Cmd+I on macOS) editing agent. Use **Export WAV** to download your edit. Audio processing stays in your browser; model codecs are desktop-only.

For recordings without a transcript, type what you said and select **Align**. Alignment tries the English wav2vec2 model first. If that fails, a local Flite WebAssembly voice synthesizes each word, and MFCC + DTW matches the synthesized speech to the recording. This fallback needs no external speech service or GPU; its assets must be available locally or downloaded from the app on first use. If neither method succeeds, the editor estimates timing from speech energy and flags it for review.

The deployed site serves the static landing page at the root and at `/landing.html`. The editor lives at `/app` (unmatched paths fall back to the editor). Sign-in returns through the root and continues in the editor; billing returns directly to the editor.

The web interface uses Material UI for React and shares the Rust editor and audio engine with the desktop app. To run it locally, install Node.js 22.13+ and [Trunk](https://trunkrs.dev/) 0.21.14, then run:

```sh
rustup target add wasm32-unknown-unknown
npm ci
trunk serve --locked
```

The **Deploy web editor** GitHub Actions workflow publishes the release build to the `tab-audio` Cloudflare Worker using static assets. Configure a GitHub Actions secret named `CLOUDFLARE_API_TOKEN` with Workers deploy access to the account in `wrangler.jsonc`, then run the workflow from `main`. Wrangler prints the public `workers.dev` URL; no DNS changes are needed.

### Input and edit history

The hosted audio editor (`/app`, linked from `/`), Video (`/video`), and Campus (`/campus`) record editor inputs, AI drafts, manual edits, approval decisions, and file metadata in Cloudflare D1. Text fields record draft snapshots after a pause or before another logged action, not individual keystrokes. The log does not store audio or video bytes or sign-in and billing inputs. Logging is best-effort and does not block editing.

Use **Download input & edit log (JSONL)** in any editor or call `GET /api/edit-log.jsonl` using the same credentials as `POST /api/edit-log`. Signed-in audio history is scoped to the authenticated account; signed-out audio, Video, and Campus history is scoped to the browser workspace token and keeps the latest 1,000 events per workspace. Keep that token private: clearing it from browser storage loses access to that workspace history. Each line is an event; `flowId` groups input, output, edits, and review decisions, and `contextId` links them to a broader document or batch where applicable. Apply the existing D1 migrations before deploying the Worker.

### Accounts and billing

Google sign-in uses the Authgear SPA client. Enable the Google provider with alias `google` and register the exact production sign-in URI `https://tab-audio.1155194577.workers.dev` (no trailing slash) and logout URI `https://tab-audio.1155194577.workers.dev/`. For local testing, register the equivalent local URLs.

When signed in, the browser agent sends the editing goal and scoped transcript words with timestamps (not audio) to Cloudflare Workers AI via `/api/plan`. Each request admitted for inference costs one credit from the same monthly allowance used by the MCP voice service: Free includes 50 credits and Pro includes 1,000. The allowance resets on the monthly anniversary of account creation (or the last day in shorter months). The browser uses the offline planner when signed out, out of credits, or when an AI plan is unavailable or invalid. Review and seam checks stay in the browser.

To run the Worker with a local D1 database, use:

```sh
trunk build --release --locked
npx --yes wrangler@4.173.1 d1 migrations apply DB --local
npx --yes wrangler@4.173.1 dev
```

Before the first account-enabled deployment, apply the migration with `npx --yes wrangler@4.173.1 d1 migrations apply DB --remote`. Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `STRIPE_PRICE_ID` as Worker secrets (use a recurring Pro price). Enable the Stripe Billing Portal and configure the endpoint `https://tab-audio.1155194577.workers.dev/api/stripe/webhook` for `checkout.session.completed`, `customer.subscription.updated`, and `customer.subscription.deleted`. Until the secrets are set, accounts use Free and billing actions are unavailable.

## Voice editing with MCP

Sign in at [Tab Audio](https://tab-audio.1155194577.workers.dev), then select **Account menu → MCP API key → Generate key**. Save the key in your agent's environment as `TAB_AUDIO_API_KEY`. Generating a new key replaces the old one; **Revoke key** disables it. Don't paste the key into chat or commit it.

Add this to `opencode.json` for [OpenCode](https://opencode.ai/docs/mcp-servers/):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "tab-audio": {
      "type": "remote",
      "url": "https://tab-audio.1155194577.workers.dev/mcp",
      "oauth": false,
      "headers": { "Authorization": "Bearer {env:TAB_AUDIO_API_KEY}" }
    }
  }
}
```

For Claude Code: `claude mcp add --transport http tab-audio https://tab-audio.1155194577.workers.dev/mcp --header "Authorization: Bearer $TAB_AUDIO_API_KEY"` (enter the command in your shell, not in chat).

1. Upload 1–4 mono/stereo 16-bit PCM WAVs at 8–48 kHz, at most 120 seconds and 8 MiB per file, 16 MiB per request after decoding. From a checkout, run `python3 scripts/upload_voice_batch.py --glossary Authgear intro.wav interview.wav` and give the agent the resulting job ID. The helper sends the bytes directly, without putting base64 audio in chat. Programmatic MCP clients can call `upload_audio_batch` with `files: [{name, wav_base64}, …]` and optional `glossary` terms. Audio is sent to the Worker and transcribed by Workers AI, unlike the local editor.
2. Poll `get_job_status` with the returned `job_id`. Find earlier source files with `list_audio` and inspect a file with `get_audio`.
3. Call `get_transcript` with a ready file's `audio_id`. It returns stable word IDs, estimated alignment in original seconds, confidence (or null when unavailable), and candidate pauses. Check ambiguous words and possible ASR omissions before cutting. `propose_cuts` suggests fillers, repeated retakes (first attempt removed, restart kept), and long gaps — the same detection rules as the desktop editor; a gap between words is not necessarily silence.
4. Use `cut_words` for confirmed word IDs, `cut_audio` for confirmed original-time ranges, or `merge_audio` for an ordered set of compatible WAVs. Source WAVs are never overwritten. Save the rendered WAV from the returned link within 15 minutes; anyone with the link can download it until it expires. Each accepted source file and render charges one shared plan credit. Discovery, polling, transcript reads, and cut suggestions are free.

Use the MCP prompts below in clients that surface them, or paste the examples into your agent chat:

| MCP prompt | Example |
| --- | --- |
| `remove_fillers` | “Find every ‘um’ or ‘uh’ in this interview. Keep deliberate speech. Show the proposals and wait for approval before rendering.” |
| `tighten_pauses` | “Show gaps longer than one second, keeping 0.25 seconds in each. Wait for my approval.” |
| `cut_phrase` | “Cut ‘we'll start that again’ from the intro. Ask me which occurrence if it appears more than once.” |
| `merge_batch` | “Join intro.wav, interview.wav, and outro.wav in that order. Return the merged WAV.” |

### Editing the video timeline from an agent

The same `/mcp` endpoint and API key also drive the video editor. Open `/video/editor`, click **Connect Agent**, and copy the generated config. The MCP URL carries the room and tab (`/mcp?room=r_…&tab=c-…`), so edits land in that tab while you watch; each agent step is one undo entry, deletions wait for a confirmation in the tab, and every call is written to `edit_log`. Refreshing the editor creates a new tab ID; copy the updated URL to reconnect the agent.

The focused surface is seven tools: `get_project_state`, `list_media`, `edit_timeline` (split, trim, move, delete, volume, fade, and `cut_words` for removing spoken words with a same-track ripple), `edit_text_or_slide` (use the existing caption's `clipId` or `subtitleId` from project state, and `kind: "caption"` to create one), `transcribe_clip` (one credit), `capture_frame` (JPEG for vision models) and `open_export`. Tools run in the room owner's editor tab, not in collaborators' tabs. When the owner's editor is offline, `get_project_state` and `list_media` can return the room's last snapshot, marked stale; tools that need a live tab return a room-level 409 until the owner reconnects.

In the editor, select a track (or a clip) and press Ctrl+I / ⌘I: the track reference is dropped into the AI composer so the assistant edits that track. With nothing selected, the same shortcut imports media.

### Deploy the MCP service

Before the first deploy, provision the private R2 bucket `tab-audio-voice` and the queue `tab-audio-voice-jobs` in the Worker's account. Set an R2 lifecycle rule to expire the `voice/` prefix after seven days; the API also hides source records at seven days. Enable Workers AI and apply `npx --yes wrangler@4.173.1 d1 migrations apply DB --remote` before deploying. Use `wrangler dev --local` to test uploads and timed cuts without calling remote Workers AI. For a production smoke test, generate a key from the deployed app, then initialize `/mcp`, discover tools, upload an expendable test WAV, and verify the job and render.

## Save edits

When the editor shows **Unsaved changes**, click **Save edits** or press **Ctrl+S** (**Cmd+S** on macOS). The editor shows **Saving…**, then **Saved** or a retryable error. Saving keeps your cuts, accepted transcript edits (including pending infill), and preview engine locally and restores them when you reopen the same audio. Unaccepted drafts aren't saved. If the saved engine isn't available, the editor uses Crossfade. The browser stores edits on this device in this browser; desktop stores them in `~/.tab-audio`.

Saving doesn't copy the original audio or write a new WAV. Use **Export WAV** for a playable copy. Keep the original file if you plan to reimport it, and export a recording before leaving if you don't have another copy.

## Open your audio

Use **Import audio file** to open a mono or stereo WAV on desktop, or WAV, MP3, and other browser-supported audio formats on the web. To use your microphone, choose **Record voice**, grant microphone access if prompted, then choose **Stop recording**. Browser recording requires HTTPS or localhost.

A successful import or recording replaces the current editing session. You can play, seek, and export the new audio as WAV. These controls do not generate a transcript.

For transcript-based editing, pass a mono/stereo WAV and a JSON array of ordered, non-overlapping words in source seconds to the desktop CLI. Optional `paragraph` groups adjacent text in the editor.

```sh
cargo run --locked -- open interview.wav interview.json
```

```json
[{"text":"Hello,","start":0.20,"end":0.57,"paragraph":0}]
```

The same WAV renderer is available from the CLI:

```sh
cargo run --locked -- export interview.wav cuts.json interview-edited.wav
```

`cuts.json` is an array such as `[{"start":1.5,"end":2.1}]`. Times are in source seconds; overlapping cuts are merged. The output uses the same short crossfades as preview playback.

### Turn a batch of recordings into videos and slides

Open [Audio to Video](https://tab-audio.1155194577.workers.dev/video) without signing in. Pick or drop up to 20 recordings, at most 2 minutes and 12 MiB each. The app transcribes every file with cloud Whisper and drafts timed slides and subtitles. Preview each recording, edit slides and subtitle cues, request a revision with feedback, or restore an earlier version. Approve the finished files to export MP4, PPTX with speaker notes, and SRT individually, or download a ZIP of all approved files. The same browser can resume the batch for seven days. Use current Chrome or Edge for MP4 export. See [the workflow guide](docs/voice-to-video.md).

Use **Report an issue / Request a feature** in the audio or video studio, or **Help → Report an issue** inside the video editor. Attach a PNG, JPEG, or WebP screenshot up to 5 MiB if helpful, and open **My tickets** in the same browser to track status. Tickets are stored in D1 and attachments in private R2 storage. Apply `0006_tickets.sql` to both D1 databases before deploying; to mirror new tickets, set the Worker secret `GITHUB_ISSUES_TOKEN` (Issues read/write) and optionally `GITHUB_ISSUES_REPO` (defaults to `1155194577/tab-audio`). Only ticket titles, descriptions, page paths, and IDs are mirrored; contact emails and screenshots stay private. Closed GitHub issues show as **Done** in My tickets.

### Render a word-synced video locally

The transcript's word timings drive a deterministic video render — word-synced captions over a token-timeline visualization, muxed with the voice track by ffmpeg:

```sh
cargo run --locked -- video interview.wav interview.json interview-pitch.mp4
```

Scenes are planned automatically from pauses of 0.4 s or longer; pass a JSON array of `{"start":..,"end":..}` ranges as a fourth argument to set them by hand. A scene may carry `"background": "frames/f%03d.ppm"` (binary P6 PPM frames, any size, cover-cropped to the output, `"background_fps"` defaults to 30) — render scene visuals with any tool, such as an agent-adapted style from [cpp-3d-styles](https://github.com/petergpt/cpp-3d-styles), and the captions and token timeline composite over them. Captions need a bold sans font; the render looks for DejaVu Sans Bold and common macOS fonts, or set `TAB_AUDIO_FONT`. Set `FFMPEG_BIN` if `ffmpeg` is not on `PATH`. See `docs/voice-to-video.md` for the design.

### Produce educational short videos from a lesson plan

The `lesson` subcommand turns a knowledge point into finished, multi-platform short video packages. An agent authors a `lesson.json` storyboard — narration, on-screen titles, textbook citations, and explicit `unverified` marks for anything not covered by the sources — and Tab Audio deterministically renders everything else:

```sh
cargo run --locked --release -- lesson lesson.json out --tts fish --platforms douyin,bilibili
```

Each platform directory gets `video.mp4` (word-synced captions and scene titles over the background, narration plus ducked BGM), `subtitles.srt` (sentence-level cues), `cover.png` (title card from the first frame), and `post.txt` (title, description, sources, unverified notes, hashtags) — a ready-to-upload package per platform. Douyin, Shipinhao, Weixin, Xiaohongshu, TikTok, and Reels render 1080×1920 portrait; Bilibili and YouTube render 1280×720 landscape. Audio is normalized to −14 LUFS / −1 dBTP with a two-pass loudnorm and titles clear the platforms' top UI band. TTS is Fish Audio when `FISH_API_KEY` is set (`--tts fish`), with `espeak-ng` as the offline fallback (`--tts espeak`). See `docs/lesson-template.md` for the storyboard schema and the agent prompt that fills it. For post-production on the rendered packages, pair Tab Audio with the [ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill) agent skill.

## Ask the editing agent

Press **Ctrl+I** (**Cmd+I** on macOS), describe the edit, and press **Enter**. With a transcript selection the agent only plans inside those words; otherwise it considers the whole clip. It proposes non-destructive cuts and checks a short preview around each join with the current engine. **Tab** accepts, **Esc** skips. Flagged joins stay in the queue with a warning so you can listen and decide.

No credentials are needed for the offline planner. Try `remove all fillers but keep the birds line`, `tighten to 20s`, `remove pauses and retakes`, or `cut "little project"`. The offline planner uses detected cuts for duration targets and tells you if those cuts are insufficient.

On desktop, to use an OpenAI-compatible planner, set `OPENAI_API_KEY`, optionally `OPENAI_BASE_URL` (defaults to `https://api.openai.com/v1`), and `OPENAI_MODEL` (defaults to `gpt-4o-mini`). The endpoint must support `/chat/completions` and JSON-object responses. Submitting an online goal sends the goal, scoped transcript with timestamps, and edit metadata to that API, not the WAV. Seam checks run locally, with optional Whisper verification when a model is configured.

[Inline prompt](docs/screenshots/06-agent-prompt.png) · [Agent edit in the Tab queue](docs/screenshots/07-agent-review.png)

## Optional model integrations

### Token editing

Choose a **Preview engine** under the waveform. Crossfade edits the original PCM. Mimi and SpeechTokenizer snap cuts to codec frames and decode the kept tokens directly, without a PCM crossfade. Hover over a frame to see the aligned word and token IDs. Both codecs run locally and produce mono WAVs; preview and export wait for a background decode. The bundled demo includes token caches for the measured checkpoints, but still needs the model to decode.

- **Mimi:** Download [`model.safetensors` from kyutai/mimi](https://huggingface.co/kyutai/mimi/blob/89091b3e466eb6a9d11e537bf26b144f194978f7/model.safetensors). Run `MIMI_MODEL=/path/to/model.safetensors cargo run --locked --release --features mimi`.
- **SpeechTokenizer:** Download `config.json` and `SpeechTokenizer.pt` from [fnlp/SpeechTokenizer](https://huggingface.co/fnlp/SpeechTokenizer/tree/4d54939beef00572fa7bfe41ee35a335c3732f51/speechtokenizer_hubert_avg). In a Python virtual environment install compatible CPU PyTorch and torchaudio (tested with 2.6.0), then `pip install speechtokenizer==1.0.1 beartype tensorboard`. Set `TAB_AUDIO_PYTHON` to the venv's Python executable, `SPEECHTOKENIZER_CONFIG` to the config path, and `SPEECHTOKENIZER_MODEL` to the weights path. Run `cargo run --locked --release`; no extra Rust feature is needed.

See the [codec comparison](docs/codec-comparison.md) for timings, seam measurements, reproduction commands, and playable exports.

The [CPU token-swap infill prototype](docs/speech-token-infill.md) tries inserting a new TTS word using only a 2–3 second voice excerpt. It runs as a standalone script; it does not change editor playback or export.

[Mimi's ghost tokens](docs/screenshots/03-mimi-ghost-tokens.png) · [Mimi after three Tabs](docs/screenshots/04-mimi-after-three-tabs.png) · [SpeechTokenizer's ghost tokens](docs/screenshots/05-speechtokenizer-ghost-tokens.png)

### Transcription, VAD, and infill

- **Whisper:** Install CMake, a C++ compiler and libclang. Use `cargo run --locked --features whisper -- open interview.wav --model /path/to/ggml-base.en.bin` or set `WHISPER_MODEL`. Transcription runs on CPU before the window opens. Recognition can miss disfluencies; suggestions are for human review.
- **Nemotron:** Build [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) from source (or download its CLI) and fetch a Nemotron ASR GGUF (~650 MB) from [handy-computer on Hugging Face](https://huggingface.co/handy-computer) (the source checkpoint is [`nvidia/nemotron-labs-unified-asr-0.6b`](https://huggingface.co/nvidia/nemotron-labs-unified-asr-0.6b)). Use `cargo run --locked --features nemotron -- open interview.wav --nemotron /path/to/model.gguf` or set `NEMOTRON_MODEL`; the CLI binary is looked up as `transcribe-cli` on `PATH`, or set `NEMOTRON_BIN` to its full path. The CLI reports sentence-level timestamps; word boundaries inside each sentence are interpolated within that sentence's time range. `NEMOTRON_MODEL` is only read in builds with the `nemotron` feature.
- **Silero VAD:** With a Silero VAD v5 ONNX model (16 kHz) and an ONNX Runtime 1.22+ shared library, set `SILERO_MODEL` and `ORT_DYLIB_PATH`, then run with `--features silero`. Without a configured model the editor uses local energy thresholds to find possible breath noise between words.
- **Fish Audio:** Run with `--features fish` and set `FISH_API_KEY`. On a pending retake, the explicit **Send take to Fish Audio to infill** action uploads the WAV and revised transcript in a background thread and writes a separate `tab-audio-infill.wav`. It does not change your local cut list. The regular Tab loop never sends data.

## What runs locally

Filler and phrase-restart rules use the word timestamps. Silence and low-energy breath candidates use gaps in the transcript plus signal analysis for breaths. A worker prepares the upcoming three crossfades, and CPAL previews the non-destructive edit list in source time.

The editor records suggestions, Tab accepts, Esc skips, manual cuts, and Undo locally for a future suggestion model. On desktop the dataset is already JSONL at `tab-audio-feedback.jsonl` in the working directory (override with `TAB_AUDIO_FEEDBACK`). In the browser, choose **Export edit dataset** to download JSONL from local storage for this site. See the [schema and training notes](docs/edit-feedback.md).

The bundled voice fixture is generated by `python3 scripts/generate_demo.py` with Ubuntu’s `libflite1` (SLT voice). Word timings are extracted from Flite’s phone alignments.

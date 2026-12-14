# Audio to Video

Open [Audio to Video](/video) on the Tab Audio Worker. No account is required. Each recording becomes its own editable presentation, subtitle track, and video.

1. **Upload a batch.** Pick or drop up to 20 recordings in formats your browser can decode (for example WAV, MP3, or M4A), up to 2 minutes and 12 MiB per file. The browser resamples a mono 16 kHz WAV for transcription and uploads the unchanged original for playback and export. The existing voice queue runs Whisper on each file independently and detects its language automatically.
2. **Review the drafts.** Workers AI drafts slides with a title, bullets, and notes for each word range. If it is unavailable or returns an invalid deck, the Worker uses a transcript-based template. The same word timings produce subtitle cues of up to two lines, up to 42 characters per line.
3. **Validate and revise.** Play the synced preview to check the slides and subtitles against the original audio. Under **Edit slides**, select a slide to edit its title or quote, bullets, layout, notes, and inclusive first/last word IDs alongside a live preview. Add or delete slides, or move their content between existing time slots. **Present** opens a full-screen slide view; use the arrow keys to navigate and Escape to exit. Use **Save changes** to save the cloud draft, or **Revise slides** to send the saved deck and feedback to the model. Use **Version history** to restore an earlier draft. Edits and revisions clear approval.
4. **Export.** Mark each finished recording **Approved**. Export its MP4 (slides and burned-in subtitles, with the original recording as the soundtrack), PPTX (slides and speaker notes), or SRT. **Export all** puts the three artifacts for each approved recording in a separate folder in one ZIP. MP4 encoding runs in the browser and needs H.264 WebCodecs support (current Chrome or Edge recommended). Keep the tab open until exports finish.

The Worker stores the batch and up to 20 revisions per file in private R2; reopening the page in the same browser resumes the current batch for seven days. Clearing browser storage removes the workspace token needed to access it. Starting a new batch replaces the current batch in the workspace UI. The IP rate limit and a 50-file monthly workspace allowance apply to anonymous uploads. Configure the existing `voice/` seven-day R2 lifecycle rule as described in the README.

## Edit the video

In a recording's review, save any pending changes and select **Edit video**. The built-in editor opens with slide backgrounds, editable slide text, narration, and captions on the timeline. To change a slide's wording, select its clip in **Slide Titles & Quotes**, **Slide Bullets**, or **Slide Bullets · Right Column**, then edit **Text Content** in the inspector. If you have an older backup with slide text baked into the images, reopen the draft from Tab Audio to get editable text.

Use **Export** to download the edited video as MP4, **Backup** to keep an editable copy, or **Back to Tab Audio** to return to the studio. Edits in the video editor do not change the original draft. You can also select **Download .oreelpack** from the recording's review to save a portable copy of the original draft and its media.

Tab Audio self-hosts a pinned build of [OpenReel Video](https://github.com/Augani/openreel-video) ([MIT license](/video/editor/LICENSE)). The draft is passed between pages in browser storage, not uploaded to another site.

To edit by chatting, sign in at [Tab Audio](/app), then choose **AI assist → Connect with Tab Audio AI** in the video editor. No separate API key is needed. Ask for basic timeline changes such as trimming clips, adjusting volume, or editing text. Each request from the editor to Tab Audio AI uses one unit of the same monthly allowance as audio planning and Jev scoring; one chat turn may make several requests. The assistant may send your prompt and relevant timeline text to NVIDIA NIM, Vaaya, or Cloudflare Workers AI, in that order. Vaaya uses `vaaya/free` and is skipped unless the Worker has a `VAAYA_API_KEY` secret. The assistant does not send original media or preview frames to these providers. The editor still asks for approval before destructive edits.

Tab Audio saves hosted assistant requests and replies in your account's D1 edit log, including prompt text, tool calls and their results, token usage when available, and request status and latency. Long fields are truncated; media and authentication tokens are not logged. While signed in at [Tab Audio](/app), use **Download input & edit log (JSONL)** to export your account's history. Video assistant entries have `data.source` set to `video-editor-ai`.

To edit together, sign in to [Tab Audio](/app) and choose **File → Collaborate… → Start session** in the video editor. Share the **Editor** link to allow edits or the **Viewer** link for read-only access. Anyone with the link who signs in to Tab Audio can join, so only share it with people you trust. The room stores the shared project state and relays timeline edits through Tab Audio's Worker. Original media files are not transferred by the room; collaborators may need to relink their own copies.

## Cloud sync and storage

Media you import into the editor stays in this browser, and @ mentions in AI chat use that local workspace without uploading anything. To open a project on another device, sign in to Tab Audio and choose **Cloud → Sync this project**; open it elsewhere from **Cloud → Synced projects**. In a Collaborate room, **Share media with room** (editor link) syncs the project and lets everyone in the room download its footage with **Load shared media**, which fills files that are still placeholders.

Each account has 500 MB of cloud storage on Free and 20 GB on Pro. Synced raw video on Free is deleted 30 days after upload; audio, images and project files stay until you delete them. Uploads that would exceed the cap are refused before any bytes are stored. Synced files live under the `media/` prefix of the private R2 bucket, separate from the seven-day `voice/` prefix, and a daily cron removes expired Free video and abandoned uploads.

## Download an Open Slide workspace

To keep working on an approved deck in [Open Slide](https://open-slide.dev/), select **Export Open Slide workspace** in the recording's review. Unzip the download, then run these commands from the extracted folder using Node.js 20.19+ (20.x) or 22.12+:

```sh
npm install
npm run dev
```

Open the local address printed by the command. Edit slide copy in `slides/recording/deck.json`, or customize the React pages and CSS alongside it. Edit speaker notes in Open Slide; it saves those edits in `slides/recording/index.tsx`. Run `npm run build` to generate a static presentation in `dist/`.

The workspace contains the saved slide content and speaker notes. When speech was detected, each slide's notes show a suggested time based on its word range; this is a reference, not a countdown. The workspace does not include the audio or subtitles, and changes in Open Slide do not sync back to Tab Audio. Use the existing Tab Audio exports for synced MP4, editable PPTX, subtitles, or the batch ZIP.

## Design: from voice to video to deck

The sections below describe the original RFC for deriving a pitch video and pitch deck from an edited voice track, including possible future surfaces. The cloud studio uses the same timing principle, but starts from uploaded recordings and runs the final MP4 encoding in the browser.

## Principle

The agent makes creative decisions as text; Tab Audio renders them deterministically against timings it already has. This is the same split the editor already uses: the agent proposes cuts, the engine snaps them to codec frames and renders provable output. No video generation model is required, and every frame's timing is traceable to a word boundary in the transcript.

## Pitch video pipeline

```
rendered WAV + words (text, start, end)
        |
        v
plan_scenes: LLM emits a scene plan (JSON)
  [{ "start": 0.0, "end": 2.1, "headline": "The problem",
     "keywords": ["..."], "style": "gradient" }, ...]
        |
        v
render_video: frame-by-frame compositor
  - word-synced kinetic captions from t0/t1
  - one background per scene (gradient first; stock or
    text-to-image later)
  - optional waveform / token-stream animation
        |
        v
mux frames + WAV -> mp4
```

Inputs to `render_video` are the scene plan and the same artifacts the editor already produces. Caption appearance times are exact word boundaries, so the video can never drift from the audio. Scene changes snap to sentence or paragraph boundaries in the transcript.

### Where it runs

| Surface | Approach | Notes |
| --- | --- | --- |
| MCP tools (first) | `plan_scenes` runs on the agent side (any MCP client is already an LLM); `render_video` on the voice service with ffmpeg | Smallest change; fits the existing ears-and-hands story |
| Browser | Canvas/WebCodecs frame drawing, `ffmpeg.wasm` for muxing | Pure client-side, consistent with the privacy story |
| Desktop (Rust) | Software rasterization for frames, shell out to ffmpeg for muxing | Reuses the native engine's word list |

### Visual sources for scene backgrounds

The gradient backgrounds of phase one can be replaced by richer procedural looks without
changing the pipeline: the agent adapts a style's code to the scene, renders background
frames for the scene's time range, and `render_video` composites captions and the token
timeline over them before muxing the voice track.

[petergpt/cpp-3d-styles](https://github.com/petergpt/cpp-3d-styles) is a working catalogue of
this approach: 630 styles, each a self-contained C++20 CPU renderer with a recipe (JSON)
describing the look, plus a skill that walks an agent through choosing, adapting and
reviewing a style. A composite proof rendered one style at 30 fps (0.5 s per 1024×576 frame)
and overlaid word-synced captions and a voice track with the same ffmpeg filter chain
`render_video` uses — the agent-side creative decision (style choice and adaptation) stays
text, and the render stays deterministic code.

## Pitch deck pipeline

1. Structure the transcript into slides: sentence and paragraph boundaries become slides, bullets, and speaker notes (verbatim). Word timings define the beat of each slide.
2. Render through a typographic HTML template to PDF (headless Chrome) or to `.pptx`. Phase one needs no image generation.
3. Optional narration: each slide carries the WAV slice for its time range, which is a cut the editor already knows how to make.

## Phases

1. **MVP demo.** Three scenes over the `docs/audio/` before/after pair: gradient backgrounds, word-synced captions, ffmpeg mux, ~10 s mp4. Demonstrates the whole loop with no new model dependencies.
2. **MCP surface.** `plan_scenes` + `render_video` tools; the agent drafts the plan, the service renders and returns a download link like cut renders do today.
3. **Deck export.** Slide JSON -> template -> PDF/PPTX, with optional per-slide narration.
4. **Richer visuals.** Stock or generated scene images, waveform/token animations, brand templates; procedural C++ styles (see *Visual sources* above) as agent-adaptable scene backgrounds.

## Non-goals (for now)

- Talking-head or avatar generation: generative video models are unnecessary for sync and would break the provability story.
- Automatic b-roll search: the scene plan can carry suggested keywords, but phase one ships gradients only.

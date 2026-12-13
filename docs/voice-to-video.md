# Voice to video to deck

A roadmap RFC for deriving a pitch video and a pitch deck from an edited Tab Audio voice track. The load-bearing fact: Tab Audio already holds word-level timestamps (`edit::Word { text, start, end }`) for every surviving word of the rendered WAV. Media synchronization — the hard part of "generate a video from a voice" — is therefore a deterministic rendering problem, not a generative one.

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

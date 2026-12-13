# Lesson storyboards: schema and agent prompt

`tab-audio lesson <lesson.json> <out-dir>` renders a storyboard into one ready-to-upload
package per platform. The agent authors the storyboard; Tab Audio renders it
deterministically — nothing in the render depends on a model.

## Storyboard schema

```jsonc
{
  "title": "The Water Cycle in 60 Seconds",        // cover + post title
  "description": "One-minute explainer for ...",   // post description
  "platforms": ["douyin", "bilibili"],             // see below
  "language": "en",                                // TTS voice / espeak voice
  "bgm": "bgm.wav",                                // optional, mixed at 15% volume
  "citations": [                                   // every factual claim traces here
    "Hong Kong Primary Science Curriculum Guide, Key Stage 2"
  ],
  "unverified": [                                  // claims NOT covered by the sources
    "The claim that clouds weigh a million pounds is a popular approximation."
  ],
  "scenes": [
    {
      "narration": "Water never sits still. The sun heats rivers and seas ...",
      "on_screen": ["Evaporation", "Sun heats water"]  // joined with ' · ', top of frame
    }
  ]
}
```

### Fields

- `narration` — spoken text for the scene. Sentence ends inside a scene become SRT cue
  boundaries. Word timings are allocated proportionally by token length (one token per
  CJK character, whitespace-delimited words otherwise) with a pause at sentence ends.
- `on_screen` — short scene title, rendered at the top of the frame for the scene's
  duration. Keep it under ~15 characters per part; it renders at fontsize 90.
- `citations` — required for any factual content. They are repeated in `post.txt` so the
  upload itself carries the sources.
- `unverified` — anything the agent could not confirm against the citations. This list is
  mandatory to fill honestly: an empty list is a claim that everything is verified.
- `background` (per scene, optional) — same as the `video` subcommand: a binary P6 PPM
  frame pattern such as `frames/f%03d.ppm`, cover-cropped to the output size.

### Platforms and sizes

| Platforms | Output |
| --- | --- |
| `douyin`, `shipinhao`, `weixin`, `xiaohongshu`, `tiktok`, `reels` | 1080×1920 portrait |
| `bilibili`, `youtube`, `landscape` | 1280×720 landscape |

Unknown platform names are an error. Pass several, e.g.
`--platforms douyin,bilibili,xiaohongshu`, to render all of them in one run.

## Delivery spec

The renderer follows the measured platform delivery spec from
[kajisho5/ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill):

- **Loudness** — narration and BGM are mixed, then normalized with a two-pass
  `loudnorm` to −14 LUFS integrated / −1.0 dBTP true peak, the target every
  social platform normalizes to. If the content's crest factor makes a linear
  gain exceed the true-peak ceiling (typical for robotic espeak narration),
  loudnorm falls back to dynamic mode and lands within the platforms' ±2 LU
  tolerance; a natural TTS voice lands on target.
- **Safe zones** — vertical platforms reserve the top ~12–15% and bottom 22% of
  the frame for their own UI. Scene titles render below the top band
  (`y = 0.16·h` on portrait, `0.10·h` on landscape); word captions at mid-frame
  clear the bottom caption block.

For post-production beyond Tab Audio's render — reframing, trimming, re-exports,
cover art variants — give your coding agent the
[ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill): it drives the same
FFmpeg locally with a machine-readable contract, and its `check.py` validates a
Tab Audio render against each platform's loudness, aspect, and duration limits.

## Output layout

```
out/
  narration.wav          combined 16 kHz narration (all scenes, 0.25 s gaps)
  narration/scene-NN.wav per-scene TTS takes
  <platform>/
    video.mp4            word-synced captions + scene titles + narration + ducked BGM
    subtitles.srt        sentence-level cues
    cover.png            title card extracted from the first frame
    post.txt             title, description, sources, unverified notes, hashtags
```

## TTS

- `--tts fish` (default when `FISH_API_KEY` is set): Fish Audio REST API, `s1` model,
  WAV output. Production quality; requires the key.
- `--tts espeak`: offline `espeak-ng -v <language> -s 150`. Robotic; useful for layout
  checks and CI. Word timings come from the same allocation either way, so switching
  providers only changes the voice, not the captions.

## Agent prompt: storyboard a lesson from a knowledge point

Give an agent this prompt together with the textbook pages or curriculum PDFs:

```text
You are producing a short educational video with Tab Audio. Read the attached
curriculum material, then write a lesson.json storyboard for the knowledge point
"<TOPIC>".

Rules:
1. Every factual claim in `narration` must be traceable to the attached material.
   List the exact sources you used in `citations`.
2. If you want to include a claim that the material does not cover, put it in
   `unverified` instead of pretending it is sourced. Never leave `unverified`
   empty unless every sentence is covered.
3. 3-6 scenes, 30-180 seconds total. Each scene is one idea: 1-3 sentences of
   `narration`, and a `on_screen` title of at most two short parts.
4. Write `narration` for the ear: short sentences, no parentheses, no lists,
   spell out numbers under ten. Target language: <LANGUAGE>.
5. Choose `platforms` for the audience: vertical short-video platforms for
   students scrolling their feeds, bilibili/youtube for longer attention.
6. Save the file as lesson.json. Do not render it; the Tab Audio CLI renders it.
```

Then run:

```sh
tab-audio lesson lesson.json out --platforms douyin,xiaohongshu
```

Review `out/<platform>/subtitles.srt` against the narration and spot-check
`post.txt` — the `unverified` section should list anything you could not source.

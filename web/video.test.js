import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import worker from "../worker/index.js";
import { createVideoCues, generateVideoSlides, validVideoCues, validVideoSlides } from "../worker/video-draft.js";
import { readWav } from "../worker/voice-wav.js";
import { hasVideoUploadSize, isVideoReviewSelected, maxOriginalBytes, orderVideoResumeFiles, pcmWave, prepareVideoChunk } from "./video-api.js";
import { isVideoEditorMobile } from "./video-editor-handoff.js";
import { paintVideo, videoPptx, videoSrt, videoTimeline } from "./video-media.js";
import { createOpenReelPackage, exportOpenReelProject, openReelSlideRanges } from "./video-openreel.js";
import { videoOpenSlide } from "./video-open-slide.js";
import { clampVideoSlideIndex, editVideoBullets, insertVideoSlide, moveVideoSlide, normalizeVideoBullets } from "./video-slides.js";

const words = [
  { id: 1, text: "Good", start: 0.08, end: 0.3 },
  { id: 2, text: "morning.", start: 0.3, end: 0.6 },
  { id: 3, text: "大家好。", start: 1.4, end: 1.9 },
];

test("the built-in video editor route serves the same-origin OpenReel page", async () => {
  const env = { ASSETS: { fetch(request) {
    return Response.json({ url: request.url, method: request.method });
  } } };
  for (const path of ["/video/editor", "/video/editor/"]) {
    const response = await worker.fetch(new Request(`https://tab.test${path}`), env);
    assert.deepEqual(await response.json(), { url: "https://tab.test/video/editor/index.html", method: "GET" });
  }
  const response = await worker.fetch(new Request("https://tab.test/video"), env);
  assert.deepEqual(await response.json(), { url: "https://tab.test/video.html", method: "GET" });
});

test("the built-in editor blocks mobile browsers, including desktop-mode iPads", () => {
  assert.equal(isVideoEditorMobile({ userAgent: "Android" }), true);
  assert.equal(isVideoEditorMobile({ userAgent: "Chromium", userAgentData: { mobile: true } }), true);
  assert.equal(isVideoEditorMobile({ userAgent: "Macintosh", maxTouchPoints: 5 }), true);
  assert.equal(isVideoEditorMobile({ userAgent: "Macintosh", maxTouchPoints: 0 }), false);
  assert.equal(isVideoEditorMobile({ userAgent: "Windows", maxTouchPoints: 5 }), false);
});

test("a review response belongs to the original project and recording", async () => {
  let selection = { id: "first-batch", index: 0 };
  const pending = Promise.resolve().then(() => isVideoReviewSelected(selection, "first-batch", 0));
  selection = { id: "first-batch", index: 1 };
  assert.equal(await pending, false);
  assert.equal(isVideoReviewSelected(selection, "first-batch", 1), true);
  assert.equal(isVideoReviewSelected({ id: "second-batch", index: 1 }, "first-batch", 1), false);
});

test("resume orders the selected recordings by their pending batch slots", () => {
  const a = { name: "a.wav" }, b = { name: "b.wav" };
  assert.deepEqual(orderVideoResumeFiles([b, a], [a.name, b.name]), [a, b]);
  assert.deepEqual(orderVideoResumeFiles([b], [a.name, b.name]), [undefined]);
});

test("a new batch needs at least one nonempty recording within the size limit", () => {
  const invalid = [{ size: 0 }, { size: maxOriginalBytes + 1 }];
  assert.equal(invalid.some(hasVideoUploadSize), false);
  assert.equal([...invalid, { size: maxOriginalBytes }].some(hasVideoUploadSize), true);
});

test("timed cues fit and template slides refer to real word ranges", async () => {
  assert.deepEqual(createVideoCues(words), [
    { start: 0.08, end: 0.6, text: "Good morning." },
    { start: 1.4, end: 1.9, text: "大家好。" },
  ]);
  const cjk = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, text: "音", start: i / 10, end: (i + 1) / 10 }));
  const cues = createVideoCues(cjk);
  assert.ok(validVideoCues(cues, 10));
  assert.equal(cues.map(cue => cue.text.replaceAll("\n", "")).join(""), "音".repeat(100));
  assert.ok(cues.some(cue => cue.text.includes("\n")));
  assert.equal(validVideoCues([{ start: 1, end: 2, text: "字".repeat(43) }], 3), false);
  const draft = await generateVideoSlides({ run: async () => ({ response: '{"slides":[]}' }) }, words, "example.m4a");
  assert.equal(draft.generation, "template");
  assert.ok(validVideoSlides(draft.slides, words));
  assert.deepEqual(videoTimeline(draft.slides, words, 2).map(({ start, end }) => [start, end]), [[0.08, 1.9]]);
  assert.equal(validVideoSlides([{ ...draft.slides[0], firstWord: 100 }], words), false);
});

test("PPTX contains Unicode text and speaker notes; SRT uses the audio timeline", async () => {
  const deck = unzipSync(await videoPptx([{ title: "簡報", bullets: ["第 1 點"], notes: "你好，這是講者筆記。" }]));
  assert.match(strFromU8(deck["ppt/slides/slide1.xml"]), /簡報.*第 1 點/s);
  assert.match(strFromU8(deck["ppt/notesSlides/notesSlide1.xml"]), /你好，這是講者筆記。/);
  assert.equal(videoSrt(createVideoCues(words)), "1\n00:00:00,080 --> 00:00:00,600\nGood morning.\n\n2\n00:00:01,400 --> 00:00:01,900\n大家好。\n");
});

test("OpenReel slide clips preserve the preview's slide holds and long gaps", () => {
  assert.deepEqual(openReelSlideRanges([{ start: 0.2, end: 0.5 }, { start: 0.7, end: 1 }, { start: 2, end: 2.5 }], 3), [
    { slide: 0, start: 0, end: 0.7 },
    { slide: 1, start: 0.7, end: 1 },
    { slide: -1, start: 1, end: 2 },
    { slide: 2, start: 2, end: 3 },
  ]);
  assert.deepEqual(openReelSlideRanges([{ start: 0, end: 3 }], 2), [{ slide: 0, start: 0, end: 2 }]);
});

test("an OpenReel backup contains separate, synced slide, narration and caption clips with embedded media", async () => {
  const narration = pcmWave([0, 1], 48_000, [-1, 0.5]);
  const slide = new Blob(["slide image"], { type: "image/png" });
  const backup = await createOpenReelPackage({
    name: "錄音", narration, duration: 2, sampleRate: 48_000, channels: 2,
    slides: [{ start: 0, end: 2, blob: slide }],
    cues: [{ text: "大家好。", start: 0.5, end: 1.2 }, { text: "Tail", start: 1.5, end: 2.2 }],
  }).arrayBuffer();
  const decoder = new TextDecoder();
  assert.equal(decoder.decode(backup.slice(0, 12)), "OREELPACK01\n");
  const offset = 16 + new DataView(backup).getUint32(12, true);
  const manifest = JSON.parse(decoder.decode(backup.slice(16, offset)));
  const { version, project } = JSON.parse(manifest.projectJson);
  assert.equal(version, "1.2.0");
  assert.equal(project.name, "錄音");
  assert.deepEqual(project.timeline.tracks.map(({ name, clips }) =>
    [name, clips.map(({ mediaId, startTime, duration }) => [mediaId, startTime, duration])]),
  [["Captions", []], ["Slide Backgrounds", [["slide-1", 0, 2]]], ["Narration", [["narration", 0, 2]]]]);
  assert.deepEqual(project.textClips.map(({ trackId, text, startTime, duration }) => [trackId, text, startTime, duration]),
    [["captions", "大家好。", 0.5, 0.7], ["captions", "Tail", 1.5, 0.5]]);
  const [captions, slides, voice] = project.timeline.tracks;
  assert.ok(voice.groupId);
  assert.equal(captions.groupId, voice.groupId);
  assert.equal(slides.groupId, undefined);
  assert.ok(project.textClips.every(({ metadata }) => metadata.captionSourceClipId === voice.clips[0].id));
  assert.ok(project.textClips.every(({ metadata }) => metadata.captionSource === "tab-audio"));
  assert.deepEqual(manifest.assets, [
    { id: "narration", size: narration.size, type: "audio/wav" },
    { id: "slide-1", size: slide.size, type: "image/png" },
  ]);
  const audio = new DataView(backup, offset, narration.size);
  assert.equal(audio.getUint16(22, true), 2);
  assert.deepEqual([44, 46, 48, 50].map(index => audio.getInt16(index, true)), [0, -32768, 32767, 16384]);
  assert.equal(decoder.decode(backup.slice(offset + narration.size)), "slide image");
});

test("OpenReel exports full, editable slide text above branded backgrounds and below captions", async (t) => {
  const png = new Blob(["background"], { type: "image/png" });
  const ctx = {
    createLinearGradient: () => ({ addColorStop() {} }),
    fillRect: t.mock.fn(),
    fillText: t.mock.fn(),
    measureText(text) { return { width: Array.from(text).length * parseInt(this.font.match(/\d+px/)[0]) }; },
  };
  const canvas = { getContext: () => ctx, toBlob: callback => callback(png) };
  const document = { createElement: () => canvas };
  class OfflineAudioContext {
    async decodeAudioData() {
      return { duration: 8, sampleRate: 48_000, numberOfChannels: 1, length: 2, getChannelData: () => [0, 1] };
    }
  }
  Object.assign(globalThis, { document, OfflineAudioContext });
  t.after(() => { delete globalThis.document; delete globalThis.OfflineAudioContext; });

  const title = "這個很長的標題要保留所有文字".repeat(6);
  const bullet = "A long bullet that remains editable even when it wraps across several lines. ".repeat(2).trim();
  const slides = [
    { layout: "title", title, bullets: ["Hidden bullet"], firstWord: 1, lastWord: 1 },
    { layout: "quote", title: "日本語の引用", bullets: [], firstWord: 2, lastWord: 2 },
    { layout: "columns", title: "Columns", bullets: [bullet, "Left", "右欄"], firstWord: 3, lastWord: 3 },
    { title: "Bullet slide", bullets: ["One bullet"], firstWord: 4, lastWord: 4 },
  ];
  const words = [{ id: 1, start: 0.2, end: 1 }, { id: 2, start: 2, end: 3.5 },
    { id: 3, start: 4, end: 5.5 }, { id: 4, start: 6, end: 7 }];
  const cues = [{ text: "Caption", start: 0.5, end: 1 }];
  const backup = await (await exportOpenReelProject({ current: { slides, cues }, words }, new Blob(), "Editable")).arrayBuffer();
  const offset = 16 + new DataView(backup).getUint32(12, true);
  const { projectJson } = JSON.parse(new TextDecoder().decode(backup.slice(16, offset)));
  const { project } = JSON.parse(projectJson);
  assert.equal(ctx.fillRect.mock.callCount(), 5);
  assert.deepEqual(ctx.fillText.mock.calls.map(call => call.arguments[0]), [
    "AUDIO TO VIDEO     ·     01 / 4", "AUDIO TO VIDEO", "AUDIO TO VIDEO     ·     02 / 4",
    "AUDIO TO VIDEO     ·     03 / 4", "AUDIO TO VIDEO     ·     04 / 4",
  ]);
  assert.deepEqual(project.timeline.tracks.map(({ name }) => name), ["Captions", "Slide Titles & Quotes",
    "Slide Bullets", "Slide Bullets · Right Column", "Slide Backgrounds", "Narration"]);
  assert.deepEqual(project.timeline.tracks.find(track => track.id === "slides").clips.map(({ startTime, duration }) =>
    [startTime, duration]), [[0, 1], [1, 1], [2, 2], [4, 2], [6, 2]]);
  assert.deepEqual(project.textClips.map(({ trackId, text, startTime, duration }) => [trackId, text, startTime, duration]), [
    ["captions", "Caption", 0.5, 0.5],
    ["slide-headings", title, 0, 1],
    ["slide-headings", "“日本語の引用”", 2, 2],
    ["slide-headings", "Columns", 4, 2],
    ["slide-bullets", `•\u00a0${bullet}\n•\u00a0Left`, 4, 2],
    ["slide-right-bullets", "•\u00a0右欄", 4, 2],
    ["slide-headings", "Bullet slide", 6, 2],
    ["slide-bullets", "•\u00a0One bullet", 6, 2],
  ]);
  assert.equal(project.textClips[1].style.fontFamily, "Noto Sans TC");
  assert.equal(project.textClips[2].style.fontFamily, "Noto Sans JP");
  assert.ok(project.textClips.slice(1).every(({ metadata }) => metadata.wrapWidthRatio > 0 && !metadata.captionSource));
});

test("the presentation index stays in range when a restored draft has fewer slides", () => {
  const index = clampVideoSlideIndex(4, 2);
  assert.equal(index, 1);
  assert.equal(clampVideoSlideIndex(index - 1, 2), 0);
  assert.equal(clampVideoSlideIndex(index + 1, 2), 1);
});

test("adding and moving slides keep the timed draft ordered and non-overlapping", () => {
  const first = { firstWord: 1, lastWord: 2, title: "Opening", bullets: [], notes: "Opening notes", layout: "title" };
  const last = { firstWord: 3, lastWord: 3, title: "Closing", bullets: [], notes: "Closing notes", layout: "quote" };
  const slides = [first, last];
  const split = insertVideoSlide(slides, words, 0);
  assert.deepEqual(split.map(({ firstWord, lastWord }) => [firstWord, lastWord]), [[1, 1], [2, 2], [3, 3]]);
  assert.ok(validVideoSlides(split, words));
  assert.equal(first.lastWord, 2);
  assert.equal(insertVideoSlide(slides, words, 1), null);
  assert.deepEqual(insertVideoSlide([{ ...first, lastWord: 1 }, last], words, 0)[1],
    { firstWord: 2, lastWord: 2, title: "New slide", bullets: [], notes: "" });
  const moved = moveVideoSlide(slides, 1, 0);
  assert.deepEqual(moved, [
    { ...last, firstWord: 1, lastWord: 2 },
    { ...first, firstWord: 3, lastWord: 3 },
  ]);
  assert.ok(validVideoSlides(moved, words));
  assert.equal(validVideoSlides([{ ...first, layout: "toString" }], words), false);
});

test("bullet edits keep hidden bullets within the draft save limits", () => {
  const text = `  ${"🎵".repeat(140)}  \n\nTwo\nThree\nFour\nFive\n`;
  const lines = editVideoBullets(text);
  assert.equal(lines.join("\n"), text);
  assert.equal(editVideoBullets(text + "Six"), null);
  assert.equal(editVideoBullets("🎵".repeat(141)), null);
  const bullets = normalizeVideoBullets(lines);
  assert.deepEqual(bullets, ["🎵".repeat(140), "Two", "Three", "Four", "Five"]);
  for (const layout of ["title", "quote"]) {
    assert.ok(validVideoSlides([{ firstWord: 1, lastWord: 2, title: "Opening", notes: "", layout, bullets }], words));
  }
});

test("timed canvas and PPTX reflect the same slide layouts and retain captions or notes", async () => {
  const bullets = ["Left column", "Right column"];
  const slides = [
    { firstWord: 1, lastWord: 2, title: "Compare", bullets, notes: "Compare notes", layout: "columns" },
    { firstWord: 3, lastWord: 3, title: "Short quote", bullets, notes: "Quote notes", layout: "quote" },
  ];
  const drawn = [];
  const canvas = { getContext: () => ({
    createLinearGradient: () => ({ addColorStop() {} }),
    fillRect() {},
    fillText: (text, x, y) => drawn.push({ text, x, y }),
    measureText: text => ({ width: text.length * 10 }),
  }) };
  const timeline = videoTimeline(slides, words, 2);
  paintVideo(canvas, timeline, createVideoCues(words), 0.3);
  const left = drawn.find(({ text }) => text === bullets[0]);
  const right = drawn.find(({ text }) => text === bullets[1]);
  assert.ok(right.x > left.x);
  assert.equal(right.y, left.y);
  drawn.length = 0;
  paintVideo(canvas, timeline, createVideoCues(words), 1.5);
  assert.ok(drawn.some(({ text, x }) => text === "“Short quote”" && x === 640));
  assert.ok(drawn.some(({ text }) => text === "大家好。"));
  assert.ok(drawn.every(({ text }) => !bullets.includes(text)));

  const deck = unzipSync(await videoPptx(slides));
  assert.match(strFromU8(deck["ppt/slides/slide1.xml"]), /Left column.*Right column/s);
  const quote = strFromU8(deck["ppt/slides/slide2.xml"]);
  assert.match(quote, /“Short quote”/);
  assert.doesNotMatch(quote, /Left column|Right column/);
  assert.match(strFromU8(deck["ppt/notesSlides/notesSlide2.xml"]), /Quote notes/);
});

test("Open Slide ZIP preserves ordered pages and keeps slide text out of executable source", async () => {
  const slides = [
    { firstWord: 1, lastWord: 2, title: '簡報 ${alert(1)}', bullets: ["第一點", "<img src=x onerror=alert(1)>"], notes: "你好。\n第二行" },
    { firstWord: 3, lastWord: 3, title: "Next", bullets: [], notes: "Speaker notes", layout: "quote" },
  ];
  const blob = videoOpenSlide({ current: { slides, cues: [{ text: "private subtitle" }] }, words }, 2);
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  assert.equal(blob.type, "application/zip");
  assert.deepEqual(Object.keys(files).sort(), [
    "package.json", "slides/recording/deck.json", "slides/recording/index.tsx", "slides/recording/slide.css",
  ]);
  const manifest = JSON.parse(strFromU8(files["package.json"]));
  assert.ok(manifest.dependencies["@open-slide/core"]);
  assert.equal(manifest.scripts.build, "open-slide build");
  const deck = JSON.parse(strFromU8(files["slides/recording/deck.json"]));
  assert.deepEqual(deck, {
    title: slides[0].title,
    pages: [
      { title: slides[0].title, bullets: slides[0].bullets, notes: "Suggested time: 0.5 s\n\n你好。\n第二行" },
      { title: "Next", bullets: [], notes: "Suggested time: 0.5 s\n\nSpeaker notes", layout: "quote" },
    ],
  });
  const entry = strFromU8(files["slides/recording/index.tsx"]);
  assert.match(entry, /import deck from "\.\/deck\.json"/);
  assert.match(entry, /export const notes = \[\s*deck\.pages\[0\]\.notes,\s*deck\.pages\[1\]\.notes,\s*\]/);
  assert.match(entry, /export default \[Page1, Page2\]/);
  assert.deepEqual([...entry.matchAll(/function Page\d+\(\) \{[^}]*\} = deck\.pages\[(\d+)\];[\s\S]*?<h1>\{layout === "quote"[^}]+\}<\/h1>/g)]
    .map(([, index]) => Number(index)), [0, 1]);
  assert.doesNotMatch(entry, /alert\(1\)|dangerouslySetInnerHTML/);
});

test("Open Slide omits the presenter time budget when no speech was detected", async () => {
  const { slides } = await generateVideoSlides(undefined, [], "silence.wav");
  const blob = videoOpenSlide({ current: { slides }, words: [] }, 2);
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const { pages } = JSON.parse(strFromU8(files["slides/recording/deck.json"]));
  assert.deepEqual(pages, [{ title: "silence.wav", bullets: [], notes: "" }]);
});

test("revision retries incomplete JSON and accepts a fenced response without moving slide timing", async () => {
  const current = [{ firstWord: 2, lastWord: words.at(-1).id, title: "Before", bullets: [], notes: "Original" }];
  const responses = ['{"title_1":', '```json\n{"title_1":"After","bullets_1":["Point"],"notes_1":"Updated"}\n```'];
  const requests = [];
  const { slides, generation } = await generateVideoSlides({ run: async (_model, request) => {
    requests.push(request);
    return { response: responses.shift() };
  } }, words, "example.m4a", current, "請精簡。");
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(request => JSON.parse(request.messages[1].content).feedback), ["請精簡。", "請精簡。"]);
  assert.equal(generation, "workers-ai");
  assert.deepEqual(slides, [{ ...current[0], title: "After", bullets: ["Point"], notes: "Updated" }]);
});

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  for (const name of ["0001_accounts", "0002_voice_mcp", "0003_voice_refund_cycle"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), "utf8"));
  }
  const objects = new Map();
  let etag = 0;
  const jobs = [];
  const prompts = [];
  return { jobs, prompts, env: {
    DB: {
      prepare(sql) {
        const statement = sqlite.prepare(sql);
        return { bind(...values) {
          const args = sql.includes("?1") ? [Object.fromEntries(values.map((value, i) => [String(i + 1), value]))] : values;
          return { first: async () => statement.get(...args), run: async () => statement.run(...args), all: async () => ({ results: statement.all(...args) }) };
        } };
      },
      batch: async statements => Promise.all(statements.map(statement => statement.run())),
    },
    VOICE: {
      async put(key, data, options) {
        const current = objects.get(key);
        const conditional = options?.onlyIf;
        if (current && (conditional?.etagDoesNotMatch === "*" || conditional?.get?.("If-None-Match") === "*")) return null;
        if (conditional?.etagMatches && conditional.etagMatches !== current?.etag) return null;
        const result = { etag: String(++etag), response: new Response(data) };
        objects.set(key, result);
        return result;
      },
      async get(key) {
        const object = objects.get(key);
        if (!object) return null;
        const response = object.response.clone();
        return { body: response.body, json: () => response.json(), etag: object.etag };
      },
    },
    VOICE_JOBS: { sendBatch: async items => jobs.push(...items) },
    AI: { run: async (model, options) => {
      if (model.includes("whisper")) {
        assert.equal(options.audio.contentType, "audio/wav");
        return { text: "Good morning. 大家好。", segments: [{ words: words.map(({ text, start, end }) => ({ word: text, start, end })) }] };
      }
      const input = JSON.parse(options.messages[1].content);
      prompts.push(input);
      return { response: { title_1: input.feedback ? "Revised" : "Draft deck", bullets_1: ["Hello"], notes_1: "Notes" } };
    } },
  } };
}

test("anonymous project owns uploaded originals, queues existing ASR, and persists edits, revisions and approval", async () => {
  const { env, jobs, prompts } = fixture();
  const request = (path = "", input, bearer = `tv_${"a".repeat(64)}`) => worker.fetch(new Request(`https://app.test/api/video${path}`, {
    method: input === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${bearer}`, ...(input instanceof FormData ? {} : { "Content-Type": "application/json" }) },
    body: input instanceof FormData || input === undefined ? input : JSON.stringify(input),
  }), env);
  assert.equal((await request("", { names: ["audio.wav"] }, "wrong")).status, 401);
  assert.equal((await request("", { names: Array(21).fill("audio.wav") })).status, 400);
  const created = await request("", { names: ["original.m4a", "next.wav", "last.wav"] });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const project = `/${id}`;
  assert.equal((await request(project, undefined, `tv_${"b".repeat(64)}`)).status, 404);
  const original = new Blob(["original bytes"], { type: "audio/mp4" });
  const wave = pcmWave(new Float32Array(32000).fill(0.25));
  assert.deepEqual((( { rate, channels, duration }) => [rate, channels, duration])(readWav(await wave.arrayBuffer())), [16000, 1, 2]);
  const form = offset => {
    const data = new FormData();
    data.append("offset", String(offset));
    for (let i = offset; i < Math.min(offset + 2, 3); i++) { data.append("original", original); data.append("wave", wave); }
    return data;
  };
  assert.equal((await request(`${project}/upload`, form(2))).status, 409);
  assert.equal((await request(`${project}/upload`, form(0))).status, 201);
  assert.equal((await request(`${project}/upload`, form(0))).status, 409);
  assert.equal((await request(`${project}/upload`, form(2))).status, 201);
  assert.equal(jobs.length, 3);
  const review = `${project}/0/draft`;
  assert.equal((await request(review, { action: "draft" })).status, 409);
  assert.equal(await (await request(`${project}/0/original`)).text(), "original bytes");
  assert.equal((await request(`${project}/0/original`, undefined, `tv_${"b".repeat(64)}`)).status, 404);
  let acked = 0;
  await worker.queue({ messages: jobs.map(({ body }) => ({ body, attempts: 1, ack: () => acked++, retry: () => assert.fail("unexpected retry") })) }, env);
  assert.equal(acked, jobs.length);
  const post = async (input, status = 200) => {
    const response = await request(review, input);
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  const base = await post({ action: "draft" });
  assert.equal(base.current.slides[0].title, "Draft deck");
  assert.deepEqual(base.current.cues, createVideoCues(words));
  const edit = await post({ action: "edit", revision: base.revision,
    slides: [{ ...base.current.slides[0], title: "Reviewed", firstWord: 2, layout: "columns" }], cues: [{ start: 0.2, end: 0.7, text: "Hello" }] });
  assert.equal(edit.current.slides[0].firstWord, 2);
  assert.equal(edit.current.slides[0].layout, "columns");
  const approved = await post({ action: "approval", revision: edit.revision, approved: true });
  assert.equal(approved.approved, true);
  await post({ action: "revise", revision: edit.revision, feedback: "Too old" }, 409);
  const revised = await post({ action: "revise", revision: approved.revision, feedback: "Tighten it" });
  assert.equal(revised.approved, false);
  assert.equal(revised.current.slides[0].title, "Revised");
  assert.equal(revised.current.slides[0].layout, "columns");
  assert.equal(prompts.at(-1).current[0].title, "Reviewed");
  assert.equal(prompts.at(-1).feedback, "Tighten it");
  assert.deepEqual(revised.current.cues, edit.current.cues);
  const restored = await post({ action: "restore", revision: revised.revision, version: edit.current.id });
  const saved = await post({ action: "approval", revision: restored.revision, approved: true });
  let attempts = 0;
  env.AI.run = async () => { attempts++; throw new Error("Inference unavailable"); };
  await post({ action: "revise", revision: saved.revision, feedback: "Try again" }, 502);
  assert.equal(attempts, 2);
  assert.deepEqual(await (await request(review)).json(), saved);
  assert.deepEqual(saved.current.slides, edit.current.slides);
  assert.deepEqual((await (await request(project)).json()).files.map(({ status, approved }) => [status, approved]),
    [["ready", true], ["ready", false], ["ready", false]]);
});

test("a rejected recording keeps its batch slot and does not block valid or later recordings", async () => {
  const { env, jobs } = fixture();
  const request = (path, input) => worker.fetch(new Request(`https://app.test/api/video${path}`, {
    method: input === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer tv_${"a".repeat(64)}`, ...(input instanceof FormData ? {} : { "Content-Type": "application/json" }) },
    body: input instanceof FormData || input === undefined ? input : JSON.stringify(input),
  }), env);
  const files = ["long.wav", "good.wav", "empty.wav", "later.wav"].map(name => new File([name === "empty.wav" ? "" : name], name));
  const created = await request("", { names: files.map(file => file.name) });
  const project = `/${(await created.json()).id}`;
  const decode = async file => {
    if (file.name === "long.wav") throw new Error("Recordings must be no longer than 2 minutes.");
    return { getChannelData: () => new Float32Array(32000) };
  };
  assert.equal((await request(`${project}/upload`, await prepareVideoChunk(0, files.slice(0, 2), decode))).status, 201);
  assert.equal((await request(`${project}/upload`, await prepareVideoChunk(2, files.slice(2, 3), decode))).status, 201);
  assert.equal((await request(`${project}/upload`, await prepareVideoChunk(3, files.slice(3), decode))).status, 201);
  assert.deepEqual((await (await request(project)).json()).files.map(({ status }) => status), ["rejected", "queued", "rejected", "queued"]);
  assert.equal((await (await request(project)).json()).files[0].error, "Recordings must be no longer than 2 minutes.");
  assert.equal((await request(`${project}/0/original`)).status, 404);
  assert.equal(await (await request(`${project}/1/original`)).text(), "good.wav");
  assert.equal(await (await request(`${project}/3/original`)).text(), "later.wav");
  assert.equal(jobs.length, 2);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeAudioSamples, detectScenesForMedia, detectShotBoundariesFromFrames, executeVideoAgentTool,
  getSceneForMedia, VIDEOAGENT_READ_ONLY_TOOLS, VIDEOAGENT_TOOL_DESCRIPTIONS, VIDEOAGENT_TOOL_NAMES,
  VIDEOAGENT_TOOL_SCHEMAS,
} from "./video-editor-videoagent.js";

const frame = (time, bin) => ({ time, histogram: bin ? [0, 1] : [1, 0] });

test("shot detection sorts boundaries and preserves the minimum length on both sides", () => {
  const samples = [frame(9.5, 0), frame(2, 1), frame(0, 0), frame(2.5, 0), frame(5, 1)];
  assert.deepEqual(detectShotBoundariesFromFrames(samples, 10), [0, 2, 5, 10]);
  assert.deepEqual(detectShotBoundariesFromFrames(samples, 10, { minDuration: 3 }), [0, 5, 10]);
  assert.deepEqual(detectShotBoundariesFromFrames([frame(0, 0), { time: 2, histogram: [0.95, 0.05] }], 4), [0, 4]);
  assert.deepEqual(detectShotBoundariesFromFrames([frame(0, 0), frame(2, 0)], 4, { threshold: 0 }), [0, 4]);
  assert.deepEqual(detectShotBoundariesFromFrames([], 0), [0]);
  assert.deepEqual(detectShotBoundariesFromFrames([], 8), [0, 8]);
  assert.throws(() => detectShotBoundariesFromFrames([], 8, { threshold: 101 }), /Threshold/);
});

test("scene scan caches all pages, distinguishes settings and source changes, and has stable IDs", async () => {
  const mediaId = "scene-paging";
  const blob = new Blob(["video"]);
  let reads = 0;
  const sampleFrames = async () => {
    reads++;
    return { duration: 75, samples: [frame(0, 0), frame(65, 1), frame(70, 0)] };
  };
  const first = await detectScenesForMedia(mediaId, blob, { limit: 1, sampleFrames });
  assert.equal(first.cached, false);
  assert.equal(first.total, 3);
  assert.equal(first.nextOffset, 1);
  assert.deepEqual(first.scenes.map(({ sceneId, ...scene }) => scene), [
    { number: 1, start: 0, end: 65, duration: 65, windowCount: 3 },
  ]);
  assert.match(first.scenes[0].sceneId, /^[\w.:-]+$/);
  first.scenes[0].end = 4;
  const complete = await detectScenesForMedia(mediaId, blob, { sampleFrames });
  assert.equal(complete.cached, true);
  assert.equal(complete.scenes[0].sceneId, first.scenes[0].sceneId);
  assert.equal(complete.scenes[0].end, 65);
  assert.equal(complete.nextOffset, null);
  const last = await detectScenesForMedia(mediaId, blob, { offset: 2, limit: 1, sampleFrames });
  assert.deepEqual(last.scenes.map(scene => scene.number), [3]);
  const empty = await detectScenesForMedia(mediaId, blob, { offset: 3, limit: 1, sampleFrames });
  assert.deepEqual(empty.scenes, []);
  assert.equal(empty.nextOffset, null);
  assert.equal(reads, 1);
  const newSettings = await detectScenesForMedia(mediaId, blob, { minDuration: 6, sampleFrames });
  assert.equal(newSettings.cached, false);
  assert.notEqual(newSettings.scenes[0].sceneId, complete.scenes[0].sceneId);
  const newSource = await detectScenesForMedia(mediaId, new Blob(["different"]), { sampleFrames });
  assert.equal(newSource.cached, false);
  assert.equal(reads, 3);
  assert.equal((await detectScenesForMedia("empty", blob, { sampleFrames: async () => ({ duration: 0, samples: [] }) })).total, 0);
  await assert.rejects(detectScenesForMedia(mediaId, blob, { limit: 101, sampleFrames }), /Limit/);
  await assert.rejects(detectScenesForMedia(mediaId, blob, { offset: 0.2, sampleFrames }), /Offset/);
  await assert.rejects(detectScenesForMedia(mediaId, null), /No readable video/);
});

test("fresh File objects from the same disk handle share a scan only for the same file revision", async () => {
  const fileHandle = {};
  const blob = lastModified => new File(["video"], "clip.mp4", { type: "video/mp4", lastModified });
  const sampleFrames = async () => ({ duration: 2, samples: [] });
  const opts = { sampleFrames, fileHandle };
  const first = await detectScenesForMedia("disk", blob(1), opts);
  assert.equal((await detectScenesForMedia("disk", blob(1), opts)).cached, true);
  assert.equal((await getSceneForMedia("disk", first.scenes[0].sceneId, { fileHandle }, blob(1))).end, 2);
  await assert.rejects(getSceneForMedia("disk", first.scenes[0].sceneId, { fileHandle }, blob(2)), /Shot ID not found/);
  assert.equal((await detectScenesForMedia("disk", blob(2), opts)).cached, false);
});

test("get_scene returns adjacent IDs, exact shot trims and optional frames within the selected window", async () => {
  const blob = new Blob(["video"]);
  const mediaId = "scene-window";
  const { scenes } = await detectScenesForMedia(mediaId, blob, {
    sampleFrames: async () => ({ duration: 80, samples: [frame(0, 0), frame(4, 1), frame(69, 0)] }),
  });
  const [previous, scene, next] = scenes;
  const result = await getSceneForMedia(mediaId, scene.sceneId, { windowIndex: 2, includeFrames: true, extractFrames: async (file, times) => {
    assert.equal(file, blob);
    return times.map(time => ({ time, dataUrl: "data:image/jpeg;base64,AA==" }));
  } }, blob);
  assert.deepEqual(result.window, { index: 2, start: 64, end: 69 });
  assert.deepEqual(result.clip, { mediaId, inPoint: 4, outPoint: 69 });
  assert.deepEqual(result.frames.map(frame => frame.time), [64.75, 66.5, 68.25]);
  assert.equal(result.previousSceneId, previous.sceneId);
  assert.equal(result.nextSceneId, next.sceneId);
  const first = await getSceneForMedia(mediaId, previous.sceneId, undefined, blob);
  assert.equal(first.previousSceneId, null);
  assert.equal("frames" in first, false);
  await assert.rejects(getSceneForMedia(mediaId, scene.sceneId, { windowIndex: 3 }, blob), /Window index/);
  await assert.rejects(getSceneForMedia(mediaId, scene.sceneId, {}, new Blob(["different"])), /Run detect_scenes/);
  await assert.rejects(getSceneForMedia(mediaId, "missing", undefined, blob), /Shot ID not found/);
});

test("audio analysis estimates tempo, RMS and peak from a click track", () => {
  const rate = 1000;
  const samples = new Float32Array(rate * 4);
  const beats = [0.25, 0.75, 1.25, 1.75, 2.25, 2.75, 3.25, 3.75];
  for (const time of beats) samples.fill(0.5, time * rate, time * rate + 10);
  const result = analyzeAudioSamples(samples, rate);
  assert.equal(result.duration, 4);
  assert.equal(result.bpm, 120);
  assert.deepEqual(result.beats, beats);
  assert.ok(Math.abs(result.rmsDb - 10 * Math.log10(0.005)) < 1e-9);
  assert.ok(Math.abs(result.peakDb - 20 * Math.log10(0.5)) < 1e-9);
  assert.deepEqual(result.silentRanges[0], { start: 0, end: 0.25 });
  assert.deepEqual(result.silentRanges.at(-1), { start: 3.76, end: 4 });
  assert.deepEqual(analyzeAudioSamples(samples, rate, { minBeatInterval: 0.8 }).beats, beats.filter((_, i) => i % 2 === 0));
});

test("audio analysis handles silence, constant audio, multiple channels and invalid options", () => {
  assert.deepEqual(analyzeAudioSamples([], 1000), { duration: 0, bpm: null, beats: [], rmsDb: null, peakDb: null, silentRanges: [] });
  assert.deepEqual(analyzeAudioSamples(new Float32Array(1000), 1000), {
    duration: 1, bpm: null, beats: [], rmsDb: null, peakDb: null, silentRanges: [{ start: 0, end: 1 }],
  });
  const result = analyzeAudioSamples([new Float32Array(100).fill(1), new Float32Array(100).fill(-1)], 1000);
  assert.equal(result.rmsDb, 0);
  assert.equal(result.peakDb, 0);
  assert.deepEqual(result.beats, [0]);
  assert.equal(result.bpm, null);
  assert.throws(() => analyzeAudioSamples([], 0), /Sample rate/);
  assert.throws(() => analyzeAudioSamples([], 1000, { sensitivity: 0 }), /Sensitivity/);
});

test("the closed registry dispatches read-only media tools and handles invalid, missing, or aborted inputs", async () => {
  assert.deepEqual(VIDEOAGENT_TOOL_NAMES, ["detect_scenes", "get_scene", "view_frame", "view_contact_sheet", "analyze_audio_beats"]);
  for (const name of VIDEOAGENT_TOOL_NAMES) {
    assert.equal(VIDEOAGENT_READ_ONLY_TOOLS.has(name), true);
    assert.equal(VIDEOAGENT_TOOL_SCHEMAS[name].additionalProperties, false);
    assert.equal(VIDEOAGENT_TOOL_SCHEMAS[name].required.includes("mediaId"), true);
    assert.ok(VIDEOAGENT_TOOL_DESCRIPTIONS[name]);
  }
  const blob = new Blob(["video"]);
  const host = {
    getMediaBlob: async id => id === "source" ? { type: "video", blob } : id === "audio" ? { type: "audio", blob } : undefined,
    sampleFrames: async () => ({ duration: 5, samples: [] }),
    decode: async file => {
      assert.equal(file, blob);
      return { sampleRate: 1000, numberOfChannels: 1, getChannelData: () => new Float32Array(1000) };
    },
  };
  const { scenes } = await executeVideoAgentTool("detect_scenes", { mediaId: "source" }, host);
  assert.equal((await executeVideoAgentTool("get_scene", { mediaId: "source", sceneId: scenes[0].sceneId }, host)).end, 5);
  assert.equal((await executeVideoAgentTool("analyze_audio_beats", { mediaId: "audio" }, host)).duration, 1);
  await assert.rejects(executeVideoAgentTool("analyze_audio_beats", { mediaId: "audio" }, {
    ...host, decode: async () => { throw new Error("Unsupported file"); },
  }), /Unsupported file/);
  await assert.rejects(executeVideoAgentTool("view_frame", { mediaId: "audio", at: 0 }, host), /Choose a video asset/);
  await assert.rejects(executeVideoAgentTool("detect_scenes", { mediaId: "unknown" }, host), /No readable source/);
  await assert.rejects(executeVideoAgentTool("detect_scenes", {}, host), /valid media ID/);
  await assert.rejects(executeVideoAgentTool("missing", {}, host), /Unknown VideoAgent tool/);
  await assert.rejects(executeVideoAgentTool("detect_scenes", { mediaId: "source" }, {
    ...host, signal: AbortSignal.abort(),
  }), { name: "AbortError" });
});

test("frame and contact-sheet tools sample in order, label cells, and reject out-of-range times", async t => {
  class TestVideo extends EventTarget {
    duration = 9;
    videoWidth = 1280;
    videoHeight = 720;
    at = 0;
    set src(_url) { queueMicrotask(() => this.dispatchEvent(new Event("loadeddata"))); }
    set currentTime(time) {
      this.at = time;
      queueMicrotask(() => this.dispatchEvent(new Event("seeked")));
    }
    get currentTime() { return this.at; }
    removeAttribute() {}
    load() {}
  }
  const drawn = [], labels = [];
  const ctx = {
    drawImage: (video, ...rect) => drawn.push([video.currentTime, ...rect]),
    fillRect() {},
    fillText: label => labels.push(label),
  };
  const oldDocument = globalThis.document;
  globalThis.document = {
    createElement: name => name === "video" ? new TestVideo() : {
      getContext: () => ctx, toDataURL: type => `data:${type};base64,AAA=`,
    },
  };
  t.after(() => { if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument; });
  const revoke = t.mock.method(URL, "revokeObjectURL", URL.revokeObjectURL);
  const host = { getMediaBlob: async () => ({ type: "video", blob: new Blob(["video"]) }) };
  assert.deepEqual(await executeVideoAgentTool("view_frame", { mediaId: "source", at: 2 }, host),
    { mediaId: "source", at: 2, duration: 9, dataUrl: "data:image/jpeg;base64,AAA=" });
  assert.deepEqual(drawn.shift(), [2, 0, 0, 640, 360]);
  const sheet = await executeVideoAgentTool("view_contact_sheet", { mediaId: "source" }, host);
  assert.equal(sheet.columns, 3);
  assert.equal(sheet.rows, 3);
  assert.deepEqual(sheet.timestamps, [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5]);
  assert.deepEqual(drawn.map(frame => frame[0]), sheet.timestamps);
  assert.equal(labels[8], "8.50 s");
  assert.match(sheet.dataUrl, /^data:image\/jpeg;base64,/);
  await assert.rejects(executeVideoAgentTool("view_frame", { mediaId: "source", at: 10 }, host), /Frame timestamp/);
  await assert.rejects(executeVideoAgentTool("view_contact_sheet", { mediaId: "source", rows: 2.5 }, host), /Rows/);
  assert.equal(revoke.mock.callCount(), 3);
  const subclip = { getMediaBlob: async () => ({ type: "video", blob: new Blob(["video"]), sourceRange: { start: 3, end: 5 } }) };
  const scoped = await executeVideoAgentTool("view_contact_sheet", { mediaId: "source", rows: 1, columns: 2 }, subclip);
  assert.deepEqual(scoped.timestamps, [3.5, 4.5]);
  await assert.rejects(executeVideoAgentTool("view_frame", { mediaId: "source", at: 5 }, subclip), /Out point/);
});

test("subclip shots use source times, page within bounds, and invalidate scans when the range changes", async () => {
  const blob = new Blob(["video"]);
  let sourceRange = { start: 2, end: 6 };
  const host = {
    getMediaBlob: async () => ({ blob, type: "video", sourceRange }),
    sampleFrames: async () => ({
      duration: 10, samples: [frame(0, 1), frame(2, 0), frame(4, 1), frame(6, 0), frame(8, 1)],
    }),
  };
  const page = offset => executeVideoAgentTool("detect_scenes", { mediaId: "subclip", offset, limit: 1 }, host);
  const first = await page(0);
  assert.equal(first.duration, 4);
  assert.equal(first.total, 2);
  assert.deepEqual(first.scenes.map(({ start, end }) => [start, end]), [[2, 4]]);
  const second = await page(first.nextOffset);
  assert.equal(second.cached, true);
  assert.deepEqual(second.scenes.map(({ start, end }) => [start, end]), [[4, 6]]);
  assert.deepEqual((await page(2)).scenes, []);
  const scene = () => executeVideoAgentTool("get_scene", { mediaId: "subclip", sceneId: first.scenes[0].sceneId }, host);
  assert.deepEqual((await scene()).clip, { mediaId: "subclip", inPoint: 2, outPoint: 4 });
  sourceRange = { start: 3, end: 6 };
  assert.equal((await page(0)).cached, false);
  await assert.rejects(scene(), /Shot ID not found/);
  sourceRange = { start: 6, end: 6 };
  await assert.rejects(page(0), /no playable source range/);
});

test("a frame-aligned 30-second subclip has one playable scene window", async () => {
  const blob = new Blob(["video"]);
  const start = 74 / 29.97;
  const end = start + 30;
  assert.ok(end - start > 30);
  const sourceRange = { start, end };
  const extractFrames = async (_blob, times) => times.map(time => ({ time }));
  const { scenes: [scene] } = await detectScenesForMedia("window-rounding", blob, {
    sourceRange, sampleFrames: async () => ({ duration: 40, samples: [] }),
  });
  assert.equal(scene.duration, 30);
  assert.equal(scene.windowCount, 1);
  const inspect = windowIndex => getSceneForMedia("window-rounding", scene.sceneId, {
    sourceRange, windowIndex, includeFrames: true, extractFrames,
  }, blob);
  const result = await inspect(0);
  assert.deepEqual(result.window, { index: 0, start, end });
  assert.equal(result.frames.length, 3);
  assert.ok(result.frames.every(({ time }) => time >= start && time < end));
  await assert.rejects(inspect(1), /Window index/);
});

test("subclip audio measures only selected samples and reports beats in source time", async () => {
  const blob = new Blob(["audio"]);
  const samples = new Float32Array(6000);
  samples.fill(1, 0, 1000);
  samples.fill(1, 4000);
  for (const index of [2250, 2750, 3250]) samples.fill(0.5, index, index + 10);
  let sourceRange = { start: 2, end: 4 };
  const host = {
    getMediaBlob: async () => ({ blob, type: "audio", sourceRange }),
    decode: async () => ({ sampleRate: 1000, numberOfChannels: 1, getChannelData: () => samples }),
  };
  const analyze = () => executeVideoAgentTool("analyze_audio_beats", { mediaId: "subclip" }, host);
  const result = await analyze();
  assert.equal(result.duration, 2);
  assert.equal(result.bpm, 120);
  assert.deepEqual(result.beats, [2.25, 2.75, 3.25]);
  assert.equal(result.peakDb, 20 * Math.log10(0.5));
  assert.deepEqual(result.silentRanges.at(-1), { start: 3.26, end: 4 });
  sourceRange = { start: 1, end: 2 };
  assert.deepEqual((await analyze()).beats, []);
  sourceRange = { start: 6, end: 7 };
  await assert.rejects(analyze(), /no playable source range/);
});

test("a subclip starting mid-beat does not hide the next real onset", async () => {
  const samples = new Float32Array(2000);
  samples.fill(1, 850, 1000);
  samples.fill(0.5, 1000, 1050);
  for (const index of [1150, 1450, 1750]) samples.fill(0.5, index, index + 10);
  const host = {
    getMediaBlob: async () => ({ blob: new Blob(["audio"]), type: "audio", sourceRange: { start: 1, end: 2 } }),
    decode: async () => ({ sampleRate: 1000, numberOfChannels: 1, getChannelData: () => samples }),
  };
  const result = await executeVideoAgentTool("analyze_audio_beats", { mediaId: "subclip" }, host);
  assert.deepEqual(result.beats, [1.15, 1.45, 1.75]);
  assert.equal(result.bpm, 200);
  assert.equal(result.peakDb, 20 * Math.log10(0.5));
});

test("quiet beats immediately after loud pre-roll use an in-range threshold", async () => {
  const samples = new Float32Array(2000);
  samples.fill(1, 0, 1000);
  for (const index of [1050, 1350, 1650, 1950]) samples.fill(0.08, index, index + 10);
  const host = {
    getMediaBlob: async () => ({ blob: new Blob(["audio"]), type: "audio", sourceRange: { start: 1, end: 2 } }),
    decode: async () => ({ sampleRate: 1000, numberOfChannels: 1, getChannelData: () => samples }),
  };
  const result = await executeVideoAgentTool("analyze_audio_beats", { mediaId: "subclip" }, host);
  assert.deepEqual(result.beats, [1.05, 1.35, 1.65, 1.95]);
  assert.equal(result.bpm, 200);
});

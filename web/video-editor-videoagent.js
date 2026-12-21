export const WINDOW_SECONDS = 30;
const roundTime = time => Math.round(time * 1e6) / 1e6;
const MAX_SCANS = 24;
const MAX_SAMPLES = 1800;
const scans = new Map();

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const num = (minimum, maximum) => ({ type: "number", minimum, maximum });
const id = { type: "string", maxLength: 200, pattern: "^[a-zA-Z0-9_.:-]{1,200}$" };
const bool = { type: "boolean" };
const maxTime = Number.MAX_SAFE_INTEGER;

export const VIDEOAGENT_TOOL_SCHEMAS = {
  detect_scenes: obj({ mediaId: id, threshold: num(0, 100), minDuration: num(0.1, maxTime), offset: num(0, maxTime), limit: num(1, 100) }, ["mediaId"]),
  get_scene: obj({ mediaId: id, sceneId: id, windowIndex: num(0, maxTime), includeFrames: bool }, ["mediaId", "sceneId"]),
  view_frame: obj({ mediaId: id, at: num(0, maxTime) }, ["mediaId", "at"]),
  view_contact_sheet: obj({ mediaId: id, columns: num(1, 6), rows: num(1, 6) }, ["mediaId"]),
  analyze_audio_beats: obj({ mediaId: id, minBeatInterval: num(0.1, 5), sensitivity: num(1, 10) }, ["mediaId"]),
};
export const VIDEOAGENT_TOOL_NAMES = Object.keys(VIDEOAGENT_TOOL_SCHEMAS);
export const VIDEOAGENT_READ_ONLY_TOOLS = new Set(VIDEOAGENT_TOOL_NAMES);
export const VIDEOAGENT_TOOL_DESCRIPTIONS = {
  detect_scenes: "Estimate source video shot boundaries from sampled visual changes, not story scenes. Threshold (0–100) defaults to 10; minimum shot length defaults to 1 second. Use nextOffset to request more results with the same settings, then get_scene for a specific shot.",
  get_scene: "Inspect a shot ID from detect_scenes. Window indices are zero-based, with at most 30 seconds per window. Set includeFrames to see a representative frame in editor chat. The clip fields are source bounds for add_clip; this tool never edits the timeline.",
  view_frame: "Inspect one source video frame at the given time in seconds.",
  view_contact_sheet: "Inspect a labeled grid of representative source video frames, default 3 by 3.",
  analyze_audio_beats: "Estimate tempo, beat timestamps in source seconds, RMS and peak dBFS, and silent ranges for an imported audio or video asset. A null BPM means there were too few beats to estimate tempo; null dBFS means digital silence.",
};

function range(value, min, max, label, integer = false) {
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${label} must be ${integer ? "a whole number" : "a number"} between ${min} and ${max}.`);
  }
}

function mediaBounds(duration, sourceRange) {
  if (!sourceRange) return { start: 0, end: duration };
  const { start, end } = sourceRange;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= Math.min(end, duration)) {
    throw new Error("The subclip has no playable source range.");
  }
  return { start, end: Math.min(end, duration) };
}

const rangeKey = sourceRange => sourceRange ? `${sourceRange.start}:${sourceRange.end}` : "full";

function histogramChange(a, b) {
  if (!a?.length || a.length !== b?.length) return 0;
  let difference = 0, total = 0;
  for (let i = 0; i < a.length; i++) {
    difference += Math.abs(a[i] - b[i]);
    total += a[i] + b[i];
  }
  return total > 0 ? (100 * difference) / total : 0;
}

export function detectShotBoundariesFromFrames(samples, duration, { threshold = 10, minDuration = 1.0 } = {}) {
  range(threshold, 0, 100, "Threshold");
  range(minDuration, 0.1, maxTime, "Minimum shot length");
  range(duration, 0, maxTime, "Video duration");
  const cuts = [0];
  if (duration === 0) return cuts;
  const sorted = samples.filter(sample => Number.isFinite(sample.time) && sample.time >= 0 && sample.time < duration)
    .sort((a, b) => a.time - b.time);
  for (let i = 1; i < sorted.length; i++) {
    const { time, histogram } = sorted[i];
    if (time - cuts.at(-1) + 1e-9 < minDuration || duration - time + 1e-9 < minDuration) continue;
    const change = histogramChange(sorted[i - 1].histogram, histogram);
    if (change > 0 && change >= threshold) cuts.push(time);
  }
  return [...cuts, duration];
}

function waitForVideo(video, type, start, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timeout = globalThis.setTimeout(() => finish(new Error("Timed out while reading the video.")), 15_000);
    const done = () => finish();
    const fail = () => finish(new Error("This browser could not decode the video."));
    const abort = () => finish(signal.reason);
    function finish(error) {
      globalThis.clearTimeout(timeout);
      video.removeEventListener(type, done);
      video.removeEventListener("error", fail);
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    }
    video.addEventListener(type, done);
    video.addEventListener("error", fail);
    signal?.addEventListener("abort", abort);
    try { start(); } catch (error) { finish(error); }
  });
}

async function withVideo(blob, signal, run) {
  if (!globalThis.document?.createElement) throw new Error("Video analysis requires a browser.");
  const video = globalThis.document.createElement("video");
  const url = globalThis.URL.createObjectURL(blob);
  try {
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    await waitForVideo(video, "loadeddata", () => { video.src = url; }, signal);
    if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight) {
      throw new Error("No readable video track was found.");
    }
    const draw = async (time, ctx, x, y, width, height) => {
      signal?.throwIfAborted();
      const at = Math.min(time, Math.max(0, video.duration - 0.001));
      if (at !== video.currentTime) await waitForVideo(video, "seeked", () => { video.currentTime = at; }, signal);
      ctx.drawImage(video, x, y, width, height);
    };
    return await run(video, draw);
  } finally {
    video.removeAttribute("src");
    video.load();
    globalThis.URL.revokeObjectURL(url);
  }
}

function canvas2d(width, height, read = false) {
  const canvas = globalThis.document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: read });
  if (!ctx) throw new Error("This browser could not create a 2D canvas.");
  return { canvas, ctx };
}

async function sampleVideo(blob, { signal, sourceRange }) {
  return withVideo(blob, signal, async ({ duration }, draw) => {
    const size = 32;
    const { ctx } = canvas2d(size, size, true);
    const { start, end } = mediaBounds(duration, sourceRange);
    const count = Math.min(MAX_SAMPLES, Math.ceil((end - start) * 4));
    const samples = [];
    for (let i = 0; i < count; i++) {
      const time = start + i * (end - start) / count;
      await draw(time, ctx, 0, 0, size, size);
      const { data } = ctx.getImageData(0, 0, size, size);
      const histogram = new Uint16Array(4 * 3 * 8);
      for (let pixel = 0; pixel < size * size; pixel++) {
        const quadrant = (pixel % size >= size / 2 ? 1 : 0) + (pixel >= size * size / 2 ? 2 : 0);
        for (let channel = 0; channel < 3; channel++) {
          histogram[quadrant * 24 + channel * 8 + (data[pixel * 4 + channel] >> 5)]++;
        }
      }
      samples.push({ time, histogram });
    }
    return { duration, samples };
  });
}

const fileRevision = blob => JSON.stringify([blob.name, blob.lastModified, blob.size, blob.type]);
const sameSource = (scan, blob, fileHandle) => scan.source.deref() === (fileHandle ?? blob) &&
  (!fileHandle || scan.revision === fileRevision(blob));

function rememberScan(scan) {
  scans.delete(scan.key);
  scans.set(scan.key, scan);
  if (scans.size > MAX_SCANS) scans.delete(scans.keys().next().value);
}

export async function detectScenesForMedia(mediaId, blob, {
  threshold = 10, minDuration = 1.0, offset = 0, limit = 100, signal, fileHandle, sourceRange, sampleFrames = sampleVideo,
} = {}) {
  range(threshold, 0, 100, "Threshold");
  range(minDuration, 0.1, maxTime, "Minimum shot length");
  range(offset, 0, maxTime, "Offset", true);
  range(limit, 1, 100, "Limit", true);
  signal?.throwIfAborted();
  if (!blob) throw new Error("No readable video was found for that media ID.");
  const scope = rangeKey(sourceRange);
  const key = JSON.stringify([mediaId, threshold, minDuration, scope]);
  // The settings prefix is reversible and collision-free within this media ID.
  const prefix = `shot:${threshold}:${minDuration}:${sourceRange ? `${scope}:` : ""}`;
  let scan = scans.get(key);
  const cached = Boolean(scan && sameSource(scan, blob, fileHandle) && scan.sampleFrames === sampleFrames);
  if (!cached) {
    const { duration: sourceDuration, samples } = await sampleFrames(blob, { signal, sourceRange });
    signal?.throwIfAborted();
    const { start, end } = mediaBounds(sourceDuration, sourceRange);
    const duration = end - start;
    const relative = sourceRange ? samples.filter(sample => sample.time >= start && sample.time < end)
      .map(sample => ({ ...sample, time: sample.time - start })) : samples;
    const cuts = detectShotBoundariesFromFrames(relative, duration, { threshold, minDuration });
    const scenes = cuts.slice(0, -1).map((cut, index) => {
      const shotEnd = index === cuts.length - 2 ? end : start + cuts[index + 1];
      const shotStart = start + cut;
      const duration = roundTime(shotEnd - shotStart);
      return { sceneId: `${prefix}${index + 1}`, number: index + 1, start: shotStart, end: shotEnd, duration,
        windowCount: Math.max(1, Math.ceil(duration / WINDOW_SECONDS)) };
    });
    scan = { key, prefix, mediaId, scope, source: new WeakRef(fileHandle ?? blob), revision: fileHandle ? fileRevision(blob) : null,
      sampleFrames, duration, scenes };
  }
  rememberScan(scan);
  const { duration, scenes } = scan;
  const next = offset + limit;
  return {
    mediaId, duration, cached, total: scenes.length,
    scenes: scenes.slice(offset, next).map(scene => ({ ...scene })), nextOffset: next < scenes.length ? next : null,
  };
}

const fitted = (width, height, maxWidth, maxHeight) => {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
};

async function captureFrames(blob, timestamps, { signal } = {}) {
  return withVideo(blob, signal, async ({ videoWidth, videoHeight }, draw) => {
    const [width, height] = fitted(videoWidth, videoHeight, 640, 480);
    const { canvas, ctx } = canvas2d(width, height);
    const frames = [];
    for (const time of timestamps) {
      await draw(time, ctx, 0, 0, width, height);
      frames.push({ time, dataUrl: canvas.toDataURL("image/jpeg", 0.8) });
    }
    return frames;
  });
}

export async function getSceneForMedia(mediaId, sceneId, {
  windowIndex = 0, includeFrames = false, signal, fileHandle, sourceRange, extractFrames = captureFrames,
} = {}, blob) {
  signal?.throwIfAborted();
  const scope = rangeKey(sourceRange);
  const scan = [...scans.values()].find(entry =>
    entry.mediaId === mediaId && entry.scope === scope && sameSource(entry, blob, fileHandle) &&
      typeof sceneId === "string" && sceneId.startsWith(entry.prefix));
  const index = scan ? Number(sceneId.slice(scan.prefix.length)) - 1 : -1;
  const scene = scan?.scenes[index];
  if (!scene || scene.sceneId !== sceneId) throw new Error("Shot ID not found. Run detect_scenes for this video first.");
  range(windowIndex, 0, scene.windowCount - 1, "Window index", true);
  rememberScan(scan);
  const start = Math.min(scene.start + windowIndex * WINDOW_SECONDS, scene.end);
  const end = windowIndex === scene.windowCount - 1 ? scene.end : Math.min(start + WINDOW_SECONDS, scene.end);
  if (start >= end) throw new Error("Window index does not select a playable range.");
  const result = {
    ...scene, mediaId, previousSceneId: scan.scenes[index - 1]?.sceneId ?? null,
    nextSceneId: scan.scenes[index + 1]?.sceneId ?? null, window: { index: windowIndex, start, end },
    clip: { mediaId, inPoint: scene.start, outPoint: scene.end },
  };
  if (includeFrames) {
    const timestamps = [0.15, 0.5, 0.85].map(fraction => Math.min(start + (end - start) * fraction, end))
      .filter(time => time < end);
    result.frames = await extractFrames(blob, timestamps, { signal });
    signal?.throwIfAborted();
  }
  return result;
}

export async function viewFrameForMedia(mediaId, blob, at, { signal, sourceRange } = {}) {
  return withVideo(blob, signal, async ({ duration, videoWidth, videoHeight }, draw) => {
    const { start, end } = mediaBounds(duration, sourceRange);
    range(at, start, end, "Frame timestamp");
    if (sourceRange && at === end) throw new Error("Frame timestamp must be before the subclip Out point.");
    const [width, height] = fitted(videoWidth, videoHeight, 640, 480);
    const { canvas, ctx } = canvas2d(width, height);
    await draw(at, ctx, 0, 0, width, height);
    return { mediaId, at, duration, dataUrl: canvas.toDataURL("image/jpeg", 0.8) };
  });
}

export async function viewContactSheetForMedia(mediaId, blob, { columns = 3, rows = 3, signal, sourceRange } = {}) {
  range(columns, 1, 6, "Columns", true);
  range(rows, 1, 6, "Rows", true);
  return withVideo(blob, signal, async ({ duration, videoWidth, videoHeight }, draw) => {
    const { start, end } = mediaBounds(duration, sourceRange);
    const count = columns * rows;
    const timestamps = Array.from({ length: count }, (_, i) => start + (end - start) * (i + 0.5) / count);
    const [width, height] = fitted(videoWidth, videoHeight, 320, 180);
    const cellWidth = Math.max(100, width);
    const cellHeight = height + 22;
    const { canvas, ctx } = canvas2d(cellWidth * columns, cellHeight * rows);
    ctx.fillStyle = "#161616";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#fff";
    ctx.font = "13px monospace";
    for (let i = 0; i < count; i++) {
      const x = (i % columns) * cellWidth;
      const y = Math.floor(i / columns) * cellHeight;
      await draw(timestamps[i], ctx, x + Math.floor((cellWidth - width) / 2), y, width, height);
      ctx.fillText(`${timestamps[i].toFixed(2)} s`, x + 4, y + height + 15);
    }
    return { mediaId, duration, columns, rows, timestamps, dataUrl: canvas.toDataURL("image/jpeg", 0.75) };
  });
}

const db = amplitude => amplitude > 0 ? 20 * Math.log10(amplitude) : null;

export function analyzeAudioSamples(channelData, sampleRate, options) {
  return analyzeAudioRange(channelData, sampleRate, options, 0);
}

function analyzeAudioRange(channelData, sampleRate, { minBeatInterval = 0.25, sensitivity = 1.4 } = {}, firstSample) {
  range(sampleRate, 1, maxTime, "Sample rate");
  range(minBeatInterval, 0.1, 5, "Minimum beat interval");
  range(sensitivity, 1, 10, "Sensitivity");
  const channels = Array.isArray(channelData[0]) || ArrayBuffer.isView(channelData[0]) ? channelData : [channelData];
  const length = channels[0].length - firstSample;
  const duration = length / sampleRate;
  const hop = Math.max(1, Math.round(sampleRate * 0.01));
  const beats = [];
  const silentRanges = [];
  let total = 0, peak = 0, baseline = 0, previous = 0, silenceStart = null;
  let lastBeat = -Infinity;
  const lookback = Math.ceil(Math.max(1, minBeatInterval) * sampleRate / hop) * hop;
  for (let start = firstSample ? -Math.min(firstSample, lookback) : 0; start < length;) {
    const end = Math.min(start + hop, start < 0 ? 0 : length);
    let sum = 0;
    for (const channel of channels) {
      for (let i = start; i < end; i++) {
        const sample = channel[firstSample + i];
        sum += sample * sample;
        if (start >= 0) peak = Math.max(peak, Math.abs(sample));
      }
    }
    const time = start / sampleRate;
    const energy = Math.sqrt(sum / ((end - start) * channels.length));
    const gate = Math.max(0.012, baseline * sensitivity);
    if (energy > gate && previous <= gate && time - lastBeat + 1e-9 >= minBeatInterval) {
      lastBeat = time;
      if (start >= 0) beats.push(time);
    }
    baseline += 0.05 * (energy - baseline);
    previous = energy;
    start = end;
    if (time < 0) continue;
    total += sum;
    if (energy <= 0.001) silenceStart ??= time;
    else if (silenceStart !== null) {
      if (time - silenceStart + 1e-9 >= 0.1) silentRanges.push({ start: silenceStart, end: time });
      silenceStart = null;
    }
  }
  if (silenceStart !== null && duration - silenceStart + 1e-9 >= 0.1) silentRanges.push({ start: silenceStart, end: duration });
  const intervals = beats.slice(1).map((time, i) => time - beats[i]).sort((a, b) => a - b);
  const middle = Math.floor(intervals.length / 2);
  const interval = intervals.length % 2 ? intervals[middle] : (intervals[middle - 1] + intervals[middle]) / 2;
  return { duration, bpm: intervals.length >= 2 ? Math.round(60 / interval) : null, beats,
    rmsDb: db(length ? Math.sqrt(total / (length * channels.length)) : 0), peakDb: db(peak), silentRanges };
}

async function decodeAudio(blob) {
  const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!Context) throw new Error("Audio analysis requires Web Audio support.");
  const context = new Context();
  try {
    return await context.decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new Error("No supported audio track could be decoded from this file.");
  } finally {
    await context.close();
  }
}

export async function analyzeAudioForMedia(mediaId, blob, { signal, sourceRange, decode = decodeAudio, ...options } = {}) {
  signal?.throwIfAborted();
  const audio = await decode(blob);
  signal?.throwIfAborted();
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
  if (!sourceRange) return { mediaId, ...analyzeAudioSamples(channels, audio.sampleRate, options) };
  const { sampleRate } = audio;
  const { start, end } = mediaBounds((channels[0]?.length ?? 0) / sampleRate, sourceRange);
  const first = Math.ceil(start * sampleRate);
  const last = Math.ceil(end * sampleRate);
  const result = analyzeAudioRange(channels.map(channel => channel.subarray(0, last)), sampleRate, options, first);
  const toSource = time => Math.min(end, first / sampleRate + time);
  return { mediaId, ...result, duration: end - start, beats: result.beats.map(toSource),
    silentRanges: result.silentRanges.map(range => ({ start: toSource(range.start), end: toSource(range.end) })) };
}

export async function executeVideoAgentTool(name, args, host = {}) {
  const { signal, sampleFrames, extractFrames, decode } = host;
  signal?.throwIfAborted();
  if (!VIDEOAGENT_READ_ONLY_TOOLS.has(name)) throw new Error(`Unknown VideoAgent tool "${name}".`);
  const { mediaId } = args;
  if (typeof mediaId !== "string" || !/^[a-zA-Z0-9_.:-]{1,200}$/.test(mediaId)) throw new Error("Provide a valid media ID from list_media.");
  const asset = await host.getMediaBlob?.(mediaId);
  signal?.throwIfAborted();
  if (!asset?.blob) throw new Error("No readable source was found for that media ID.");
  const { blob, type, fileHandle, sourceRange } = asset;
  if (type && type !== "video" && !(name === "analyze_audio_beats" && type === "audio")) {
    throw new Error(name === "analyze_audio_beats" ? "Choose a video or audio asset." : "Choose a video asset.");
  }
  if (name === "detect_scenes") return detectScenesForMedia(mediaId, blob, {
    threshold: args.threshold, minDuration: args.minDuration, limit: args.limit, offset: args.offset, signal, sampleFrames, fileHandle, sourceRange,
  });
  if (name === "get_scene") return getSceneForMedia(mediaId, args.sceneId, {
    windowIndex: args.windowIndex, includeFrames: args.includeFrames, signal, extractFrames, fileHandle, sourceRange,
  }, blob);
  if (name === "view_frame") return viewFrameForMedia(mediaId, blob, args.at, { signal, sourceRange });
  if (name === "view_contact_sheet") return viewContactSheetForMedia(mediaId, blob, { columns: args.columns, rows: args.rows, signal, sourceRange });
  return analyzeAudioForMedia(mediaId, blob, { minBeatInterval: args.minBeatInterval, sensitivity: args.sensitivity, signal, decode, sourceRange });
}

import { decodeVideoAudio, pcmWave } from "./video-api.js";
import { paintVideoBackground, videoFonts, videoHeight, videoSlideIndex, videoTextLines, videoTimeline, videoWidth } from "./video-media.js";

export function openReelSlideRanges(timeline, duration) {
  const boundaries = [...new Set([0, duration, ...timeline.flatMap(({ start, end }) => [start, end])
    .filter(time => time > 0 && time < duration)])].sort((a, b) => a - b);
  const ranges = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const start = boundaries[i], end = boundaries[i + 1];
    const slide = timeline.length ? videoSlideIndex(timeline, start) : -1;
    const last = ranges.at(-1);
    if (last?.slide === slide) last.end = end;
    else ranges.push({ slide, start, end });
  }
  return ranges;
}

const transform = (x, y) => ({ position: { x, y }, scale: { x: 1, y: 1 }, anchor: { x: 0.5, y: 0.5 }, rotation: 0, opacity: 1 });
const track = (id, type, name, clips, role, groupId) =>
  ({ id, type, name, clips, role, groupId, transitions: [], locked: false, hidden: false, muted: false, solo: false });
const clip = (id, mediaId, trackId, startTime, duration) =>
  ({ id, mediaId, trackId, startTime, duration, inPoint: 0, outPoint: duration, effects: [], audioEffects: [], keyframes: [],
    volume: 1, transform: transform(0, 0) });
const item = (id, type, name, blob, metadata) =>
  ({ id, type, name, fileHandle: null, blob: null, thumbnailUrl: null, waveformData: null,
    metadata: { fileSize: blob.size, frameRate: 0, width: 0, height: 0, sampleRate: 0, channels: 0, ...metadata } });

const slideTextTracks = [
  ["slide-headings", "Slide Titles & Quotes"],
  ["slide-bullets", "Slide Bullets"],
  ["slide-right-bullets", "Slide Bullets · Right Column"],
];

function slideTextLayers(ctx, slide) {
  if (!slide) return [];
  const { title, bullets, layout } = slide;
  const glyphs = [title, ...bullets].join("");
  const fontFamily = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(glyphs) ? "Noto Sans JP" :
    /\p{Script=Han}/u.test(glyphs) ? "Noto Sans TC" : "Arial";
  function layer(trackId, text, { x, y, width, height, size, centered = false, quote = false, heading = false }) {
    const fontWeight = heading && !quote ? "bold" : "normal";
    const fontStyle = quote ? "italic" : "normal";
    const lineHeight = 1.18;
    let fontSize = size;
    while (fontSize > 12) {
      ctx.font = `${fontStyle} ${fontWeight} ${fontSize}px "${fontFamily}"`;
      const lineCount = text.split("\n").reduce((total, line) =>
        total + Math.max(1, videoTextLines(ctx, line, width - 20, Infinity).length), 0);
      if (lineCount * fontSize * lineHeight <= height) break;
      fontSize--;
    }
    return { trackId, text, style: { fontFamily, fontSize, fontWeight, fontStyle, lineHeight,
      color: heading ? "#ffffff" : "#dde8f7", textAlign: centered ? "center" : "left",
      verticalAlign: centered ? "middle" : "top", letterSpacing: 0 },
      metadata: { wrapWidthRatio: width / videoWidth, tabAudioTextFit: { height, fontSize: size } },
      transform: transform(x / videoWidth, y / videoHeight), keyframes: [] };
  }
  if (layout === "title" || layout === "quote") {
    const quote = layout === "quote";
    return [layer("slide-headings", quote ? `“${title}”` : title,
      { x: 640, y: 330, width: 1070, height: 460, size: quote ? 62 : 72, centered: true, quote, heading: true })];
  }
  const layers = [layer("slide-headings", title, { x: 76, y: 105, width: 1130, height: 120, size: 48, heading: true })];
  const columns = layout === "columns";
  const split = columns ? Math.ceil(bullets.length / 2) : bullets.length;
  for (const [trackId, values, x] of [
    ["slide-bullets", bullets.slice(0, split), 79],
    ["slide-right-bullets", bullets.slice(split), 657],
  ]) {
    const text = values.filter(value => value.trim()).map(value => `•\u00a0${value}`).join("\n");
    if (text) layers.push(layer(trackId, text, { x, y: 289, width: columns ? 545 : 1125, height: 280,
      size: columns || bullets.length >= 4 ? 24 : 28 }));
  }
  return layers;
}

export function createOpenReelPackage({ name, narration, duration, sampleRate, channels, slides, cues, measureContext }) {
  const audio = item("narration", "audio", `${name}.wav`, narration, { duration, sampleRate, channels, codec: "pcm_s16le", audioTrackCount: 1 });
  const narrationClip = clip("clip-voice", audio.id, "voice", 0, duration);
  const images = [];
  const blobs = [narration];
  const slideText = [];
  const slideClips = slides.map(({ slide, start, end, blob }, index) => {
    const id = `slide-${index + 1}`;
    images.push(item(id, "image", "Slide Background", blob, { duration: end - start, width: videoWidth, height: videoHeight, codec: "png" }));
    blobs.push(blob);
    for (const layer of slideTextLayers(measureContext, slide)) {
      slideText.push({ ...layer, id: `${id}-${layer.trackId}`, startTime: start, duration: end - start });
    }
    return clip(`clip-${id}`, id, "slides", start, end - start);
  });
  const captions = cues.flatMap(({ start, end, text }, index) => start >= duration ? [] : [{
    id: `text-${index + 1}`, trackId: "captions", text, startTime: start, duration: Math.min(end, duration) - start,
    metadata: { captionSourceClipId: narrationClip.id, captionSource: "tab-audio" },
    style: { fontFamily: "Arial", fontSize: 25, fontWeight: "bold", fontStyle: "normal", color: "#ffffff",
      backgroundColor: "#0b1121", textAlign: "center", verticalAlign: "middle", lineHeight: 1.72, letterSpacing: 0 },
    transform: transform(0.5, 0.88), keyframes: [],
  }]);
  const captionGroup = captions.length ? "narration-captions" : undefined;
  const tracks = [
    ...(captions.length ? [track("captions", "video", "Captions", [], "captions", captionGroup)] : []),
    ...slideTextTracks.filter(([id]) => slideText.some(layer => layer.trackId === id))
      .map(([id, name]) => track(id, "video", name, [])),
    track("slides", "video", "Slide Backgrounds", slideClips),
    track("voice", "audio", "Narration", [narrationClip], "dialogue", captionGroup),
  ];
  const now = Date.now();
  const items = [audio, ...images];
  const project = {
    id: crypto.randomUUID(), name, createdAt: now, modifiedAt: now,
    settings: { width: videoWidth, height: videoHeight, frameRate: 24, sampleRate, channels: 2 },
    timeline: { duration, tracks, subtitles: [], markers: [] },
    mediaLibrary: { items }, textClips: [...captions, ...slideText],
  };
  // OpenReel's v1 backup format: signature, little-endian manifest size, manifest, then media in manifest order.
  const assets = items.map(({ id }, i) => ({ id, size: blobs[i].size, type: blobs[i].type }));
  const encoder = new TextEncoder();
  const manifest = encoder.encode(JSON.stringify({ version: 1, projectJson: JSON.stringify({ version: "1.2.0", project }), assets }));
  const header = new Uint8Array(16);
  header.set(encoder.encode("OREELPACK01\n"));
  new DataView(header.buffer).setUint32(12, manifest.length, true);
  return new Blob([header, manifest, ...blobs], { type: "application/octet-stream" });
}

export async function exportOpenReelProject({ current, words }, original, name, onProgress) {
  const audio = await decodeVideoAudio(original, 48_000, 2);
  const { duration, sampleRate, numberOfChannels: channels } = audio;
  const audioChannels = Array.from({ length: channels }, (_, i) => audio.getChannelData(i));
  const narration = pcmWave(audioChannels[0], sampleRate, ...audioChannels.slice(1));
  const { slides, cues } = current;
  const timeline = videoTimeline(slides, words, duration);
  await videoFonts(slides, cues);
  const canvas = Object.assign(document.createElement("canvas"), { width: videoWidth, height: videoHeight });
  const ranges = openReelSlideRanges(timeline, duration);
  const images = [];
  for (const { slide, start, end } of ranges) {
    paintVideoBackground(canvas, slide, timeline.length);
    const blob = await new Promise((resolve, reject) => canvas.toBlob(value =>
      value ? resolve(value) : reject(new Error("Could not render the OpenReel slide background.")), "image/png"));
    images.push({ slide: timeline[slide], start, end, blob });
    onProgress?.(images.length / ranges.length);
  }
  const backup = createOpenReelPackage({ name, narration, duration, sampleRate, channels, slides: images, cues,
    measureContext: canvas.getContext("2d") });
  return backup;
}

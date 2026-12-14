import { decodeVideoAudio, pcmWave } from "./video-api.js";
import { paintVideoSlide, videoFonts, videoHeight, videoSlideIndex, videoTimeline, videoWidth } from "./video-media.js";

export const openReelUrl = "https://openreel-3pq.pages.dev/#/editor";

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

export function createOpenReelPackage({ name, narration, duration, sampleRate, channels, slides, cues }) {
  const audio = item("narration", "audio", `${name}.wav`, narration, { duration, sampleRate, channels, codec: "pcm_s16le", audioTrackCount: 1 });
  const narrationClip = clip("clip-voice", audio.id, "voice", 0, duration);
  const images = [];
  const blobs = [narration];
  const slideClips = slides.map(({ name, start, end, blob }, index) => {
    const id = `slide-${index + 1}`;
    images.push(item(id, "image", name, blob, { duration: end - start, width: videoWidth, height: videoHeight, codec: "png" }));
    blobs.push(blob);
    return clip(`clip-${id}`, id, "slides", start, end - start);
  });
  const textClips = cues.flatMap(({ start, end, text }, index) => start >= duration ? [] : [{
    id: `text-${index + 1}`, trackId: "captions", text, startTime: start, duration: Math.min(end, duration) - start,
    metadata: { captionSourceClipId: narrationClip.id, captionSource: "tab-audio" },
    style: { fontFamily: "Arial", fontSize: 25, fontWeight: "bold", fontStyle: "normal", color: "#ffffff",
      backgroundColor: "#0b1121", textAlign: "center", verticalAlign: "middle", lineHeight: 1.72, letterSpacing: 0 },
    transform: transform(0.5, 0.88), keyframes: [],
  }]);
  const captionGroup = textClips.length ? "narration-captions" : undefined;
  const tracks = [
    ...(textClips.length ? [track("captions", "video", "Captions", [], "captions", captionGroup)] : []),
    track("slides", "video", "Slides", slideClips),
    track("voice", "audio", "Narration", [narrationClip], "dialogue", captionGroup),
  ];
  const now = Date.now();
  const items = [audio, ...images];
  const project = {
    id: crypto.randomUUID(), name, createdAt: now, modifiedAt: now,
    settings: { width: videoWidth, height: videoHeight, frameRate: 24, sampleRate, channels: 2 },
    timeline: { duration, tracks, subtitles: [], markers: [] },
    mediaLibrary: { items }, textClips,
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
  for (const [i, { slide, start, end }] of ranges.entries()) {
    paintVideoSlide(canvas, timeline[slide], slide, timeline.length);
    const blob = await new Promise((resolve, reject) => canvas.toBlob(value =>
      value ? resolve(value) : reject(new Error("Could not render a slide for OpenReel.")), "image/png"));
    images.push({ name: timeline[slide]?.title ?? "Background", start, end, blob });
    onProgress?.((i + 1) / ranges.length);
  }
  return createOpenReelPackage({ name, narration, duration, sampleRate, channels, slides: images, cues });
}

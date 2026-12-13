import { registerAacEncoder } from "@mediabunny/aac-encoder";
import { AudioBufferSource, BufferTarget, canEncodeAudio, canEncodeVideo, CanvasSource, Mp4OutputFormat, Output } from "mediabunny";
import { strToU8, zipSync } from "fflate";
import { alignBySpeech, sampleRate } from "./alignment.js";
import { readPcm16 } from "./alignment-tts.js";
import { trackCues } from "./campus-cues.js";
import { campusAudioSampleCount, campusFrameCount, collectCampusExports, fitEditionNarration } from "./campus-timing.js";
import { prepareRender } from "../worker/campus-agents.js";
import { isTemplateNarration } from "../worker/campus-script.js";

const palette = {
  jade: { shirt: "#207968", skin: "#E4AD89", hair: "#192C38" },
  indigo: { shirt: "#5248A6", skin: "#BF855D", hair: "#251D33" },
  sunset: { shirt: "#B75D43", skin: "#F0BA96", hair: "#30252F" },
};
const phonetics = { calm: ["cmn+f3", "155", "47"], bright: ["cmn+m3", "175", "58"] };
const segmenters = new Map();

function words(text, language) {
  if (!segmenters.has(language)) segmenters.set(language, new Intl.Segmenter(language, { granularity: "word" }));
  return [...segmenters.get(language).segment(text)].map(({ segment }) => ({ text: segment }));
}

let engineModule;
async function localNarration(text, voice) {
  engineModule ??= import(new URL("/espeak-ng.js", location.origin).href).then(async ({ default: espeak }) => {
    const response = await fetch("/espeak-ng.wasm", { cache: "force-cache" });
    if (!response.ok) throw new Error("Could not load the Mandarin voice engine.");
    return { espeak, wasm: await WebAssembly.compile(await response.arrayBuffer()) };
  }).catch(error => { engineModule = undefined; throw error; });
  const { espeak, wasm } = await engineModule;
  const [voiceID, speed, pitch] = phonetics[voice];
  const output = await new Promise((resolve, reject) => espeak({
    instantiateWasm(imports, ready) {
      WebAssembly.instantiate(wasm, imports).then(instance => ready(instance, wasm)).catch(reject);
      return {};
    },
    arguments: ["-b", "1", "-v", voiceID, "-s", speed, "-p", pitch, "-w", "/narration.wav", "--", text],
    print: () => {}, printErr: () => {},
  }).then(resolve, reject));
  return readPcm16(output.FS.readFile("/narration.wav"));
}

async function cloudNarration(text, language, approved) {
  const response = await fetch("/api/campus/tts", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, language, approved }),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error("Workers AI narration unavailable");
  const context = new OfflineAudioContext(1, 1, sampleRate);
  const audio = await context.decodeAudioData(await response.arrayBuffer());
  return audio.getChannelData(0);
}

export const fontFamily = language => language === "zh-Hans" ? '"Noto Sans SC", sans-serif' : '"Noto Sans TC", sans-serif';
export const serverVoiceEnabled = () => Boolean(document.querySelector('meta[name="campus-server-tts"][content="enabled"]'));

export async function buildMedia(input, onProgress = () => {}) {
  const render = prepareRender({ broadcast: input });
  const { edition, tracks, voice } = render;
  const font = fontFamily(edition.language).split(",")[0];
  const glyphs = edition.coverCopy + edition.tags.join("") + tracks.map(track => track.title + track.lines.join("")).join("");
  await document.fonts.ready;
  if (!(await document.fonts.load(`700 40px ${font}`, glyphs + "課堂學習课程章节已引用")).length) {
    throw new Error("Chinese fonts did not load. Check your connection and retry.");
  }

  const cues = [];
  const warnings = [];
  const fittedTracks = [];
  const fittedScenes = [];
  const synthesized = [];
  const speechCache = new Map();
  let useCloud = serverVoiceEnabled();
  let totalSeconds = 0;
  const claimStatus = new Map(edition.audit.map(claim => [claim.text, claim.status]));
  for (const [index, track] of tracks.entries()) {
    const [prompt, ...claims] = track.lines;
    const scene = edition.scenes[index];
    const lines = [
      ...trackCues([prompt], claimStatus).map(line => ({ ...line, template: isTemplateNarration(scene, edition.language) })),
      ...trackCues(claims, claimStatus),
    ];
    const clips = [];
    for (const line of lines) {
      let audio = speechCache.get(line.text);
      if (!audio) {
        if (useCloud) {
          try { audio = await cloudNarration(line.text, edition.language, render.approved); }
          catch {
            useCloud = false;
            warnings.push(`${edition.name}: Workers AI narration was unavailable; using the local Mandarin voice for the remaining lines.`);
          }
        }
        audio ??= await localNarration(line.text, voice);
        speechCache.set(line.text, audio);
      }
      clips.push({ ...line, audio, duration: audio.length / sampleRate });
    }
    synthesized.push({ clips, seconds: scene.seconds });
    onProgress((index + 1) / tracks.length);
  }
  for (const [index, fit] of fitEditionNarration(synthesized).entries()) {
    const track = tracks[index], scene = edition.scenes[index];
    if (fit.omittedPrompts) warnings.push(`${edition.name} / ${track.title}: template prompts were omitted to make room for your lesson.`);
    if (fit.seconds > scene.seconds) warnings.push(`${edition.name} / ${track.title}: extended from ${scene.seconds}s to ${fit.seconds}s to include all lesson narration.`);
    if (fit.seconds < scene.seconds) warnings.push(`${edition.name} / ${track.title}: shortened to make time for lesson narration in other scenes.`);
    fittedScenes.push({ ...scene, seconds: fit.seconds, ...(fit.omittedPrompts ? { narration: "" } : {}) });
    fittedTracks.push({ ...track, start: totalSeconds, end: totalSeconds + fit.seconds, fit });
    totalSeconds += fit.seconds;
  }
  const voiceBuffer = new Float32Array(Math.round(totalSeconds * sampleRate));
  for (const track of fittedTracks) {
    const { speed, clips } = track.fit;
    let cursor = Math.round((track.start + 0.1) * sampleRate);
    for (const { audio: clip, text, status } of clips) {
      const count = Math.floor(clip.length / speed);
      if (!count) continue;
      const start = cursor / sampleRate;
      const end = (cursor + count) / sampleRate;
      const samples = voiceBuffer.subarray(cursor, cursor + count);
      for (let j = 0; j < count; j++) samples[j] = clip[Math.floor(j * speed)] * 0.78;
      let timed = [];
      if (samples.some(sample => Math.abs(sample) > 0.0001)) {
        timed = alignBySpeech(words(text, edition.language), samples, end - start)
          .map(word => ({ ...word, start: word.start + start, end: word.end + start }));
      }
      cues.push({ text, start, end, words: timed, status });
      cursor += count;
    }
  }
  return { ...render, edition: { ...edition, seconds: totalSeconds, scenes: fittedScenes },
    tracks: fittedTracks.map(({ fit, ...track }) => ({ ...track, lines: fit.clips.map(clip => clip.text) })),
    audio: mixSoundtrack(voiceBuffer), mouth: mouthEnvelope(voiceBuffer), cues, warnings };
}

function mouthEnvelope(voice) {
  const window = sampleRate / 50;
  return Float32Array.from({ length: Math.ceil(voice.length / window) }, (_, i) => {
    let energy = 0;
    for (let j = 0; j < window; j++) energy += (voice[i * window + j] ?? 0) ** 2;
    return Math.min(1, 3.5 * Math.sqrt(energy / window));
  });
}

function mixSoundtrack(voice) {
  const result = new Float32Array(voice.length);
  const notes = [60, 64, 67, 72, 62, 65, 69, 74, 57, 60, 64, 72, 55, 59, 62, 67];
  let duck = 0;
  for (let i = 0; i < voice.length; i++) {
    const t = i / sampleRate;
    const beat = Math.floor(t / 0.55);
    const p = t - beat * 0.55;
    const hz = 440 * 2 ** ((notes[beat % notes.length] - 69) / 12);
    const wave = Math.sin(2 * Math.PI * p * hz) + 0.27 * Math.sin(4 * Math.PI * p * hz);
    duck = Math.max(Math.abs(voice[i]), duck * 0.9995);
    const music = 0.055 * wave * Math.min(1, p * 60) * Math.exp(-p * 7) * Math.min(1, (voice.length - i) / sampleRate);
    result[i] = Math.max(-1, Math.min(1, voice[i] + music / (1 + 12 * duck)));
  }
  return result;
}

function rounded(ctx, color, x, y, width, height, radius) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fill();
}

function oval(ctx, color, x, y, rx, ry) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
}

function wrap(ctx, value, width, maxLines) {
  const lines = [];
  let line = "";
  for (const char of value) {
    if (line && ctx.measureText(line + char).width > width) {
      lines.push(line);
      line = "";
    }
    line += char;
  }
  if (line) lines.push(line);
  return lines.length > maxLines ? [...lines.slice(0, maxLines - 1), lines[maxLines - 1].slice(0, -1) + "…"] : lines;
}

function drawText(ctx, value, font, color, size, x, y, width, maxLines = 1) {
  ctx.font = `700 ${size}px ${font}`;
  ctx.textBaseline = "top";
  ctx.fillStyle = color;
  wrap(ctx, value, width, maxLines).forEach((line, index) => ctx.fillText(line, x, y + index * size * 1.25));
}

function drawPresenter(ctx, id, x, y, zoom, mouth, t) {
  const colors = palette[id];
  ctx.save();
  ctx.translate(x, y + 4 * Math.sin(t * 2));
  ctx.scale(zoom, zoom);
  oval(ctx, "#182B3C", 0, 106, 125, 15);
  rounded(ctx, colors.shirt, -104, 23, 208, 86, 38);
  rounded(ctx, colors.skin, -25, 8, 50, 47, 15);
  oval(ctx, colors.hair, 0, -49, 73, 84);
  oval(ctx, colors.skin, 0, -29, 59, 70);
  rounded(ctx, colors.hair, -62, -104, 124, 40, 20);
  const eye = t % 4.1 > 3.96 ? 1 : 5;
  oval(ctx, "#252338", -23, -35, 5, eye);
  oval(ctx, "#252338", 23, -35, 5, eye);
  oval(ctx, "#632B36", 0, -3, 9 + mouth * 8, 2 + mouth * 14);
  ctx.restore();
}

export function paintCampus(canvas, media, t, cover = false) {
  const { edition, tracks, presenter, cues = [], mouth } = media;
  const ctx = canvas.getContext("2d", { alpha: false });
  const font = fontFamily(edition.language);
  const scale = canvas.width / 720;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const index = Math.max(0, tracks.findLastIndex(track => t >= track.start));
  const track = tracks[index], scene = edition.scenes[index];
  const cue = cues.find(item => t >= item.start && t < item.end);
  const word = cue?.words.find(item => t >= item.start && t < item.end);
  const gradient = ctx.createLinearGradient(0, 0, 720, 1280);
  gradient.addColorStop(0, "#102131");
  gradient.addColorStop(1, "#1D253A");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 720, 1280);
  oval(ctx, "#26354C", 642, 194, 158, 167);
  oval(ctx, "#182F43", 52, 695, 170, 170);
  rounded(ctx, edition.color, 56, 92, 608, 6, 3);
  drawText(ctx, edition.name, font, edition.color, 29, 56, 118, 608);
  drawText(ctx, cover ? edition.coverCopy : edition.title, font, "#F8FAFC", cover ? 62 : 53, 56, 184, 602, 3);
  if (cover) {
    drawPresenter(ctx, presenter, 365, 715, 1.85, 0.12, 0);
    drawText(ctx, edition.tags.map(tag => "#" + tag).join("  "), font, edition.color, 29, 58, 990, 610, 2);
  } else {
    const isRapid = edition.layout === "rapid";
    const isCard = edition.layout === "cards" || (edition.layout === "share" && index === tracks.length - 1);
    const chapter = edition.layout === "chapters";
    const focus = cue?.text ?? scene.visual;
    rounded(ctx, isCard ? edition.color : "#283B51", 54, 423, 612, 279, 36);
    drawText(ctx, scene.title, font, isCard ? "#27303F" : edition.color, 35, 78, 454, 560, 2);
    drawText(ctx, focus, font, isCard ? "#17202C" : "#F8FAFC", 33, 79, 552, 556, 3);
    drawPresenter(ctx, presenter, isRapid && Math.floor(t / 1.5) % 2 ? 480 : 360, 819, chapter ? 0.8 : 0.93,
      mouth?.[Math.floor(t * 50)] ?? 0, t);
    if (cue?.status === "unverified") drawText(ctx, "unverified", font, "#F7CD78", 24, 62, 710, 560);
    if (cue) {
      rounded(ctx, "#101928", 49, 957, 622, 164, 24);
      drawText(ctx, cue.text, font, "#F8FAFC", 31, 76, 976, 570, 3);
      if (word?.text.trim()) drawText(ctx, word.text, font, edition.color, 27, 76, 1072, 570);
    }
    rounded(ctx, "#3A485E", 54, 1195, 612, 7, 4);
    rounded(ctx, edition.color, 54, 1195, Math.max(1, 612 * t / edition.seconds), 7, 4);
  }
}

export function createPreview(media, canvas, onEnd) {
  const context = new AudioContext({ sampleRate });
  const buffer = context.createBuffer(1, media.audio.length, sampleRate);
  buffer.copyToChannel(media.audio, 0);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  let animation, stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(animation);
    source.onended = null;
    source.disconnect();
    void context.close();
  }
  const start = context.currentTime;
  source.onended = () => { stop(); onEnd(); };
  source.start(start);
  const tick = () => {
    paintCampus(canvas, media, Math.min(media.edition.seconds, context.currentTime - start));
    animation = requestAnimationFrame(tick);
  };
  tick();
  return stop;
}

function srtTime(seconds) {
  const millis = Math.round(seconds * 1000);
  const fields = [Math.floor(millis / 3600000), Math.floor(millis / 60000) % 60, Math.floor(millis / 1000) % 60];
  return fields.map(value => String(value).padStart(2, "0")).join(":") + "," + String(millis % 1000).padStart(3, "0");
}

export const subtitles = cues => cues.map(({ start, end, text }, i) =>
  `${i + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${text}\n`).join("\n");

const canvasOf = ({ width, height }) => Object.assign(document.createElement("canvas"), { width, height });
const imageBytes = canvas => new Promise((resolve, reject) => canvas.toBlob(blob => {
  if (blob) blob.arrayBuffer().then(resolve, reject);
  else reject(new Error("Could not render the cover."));
}, "image/png"));

async function mp4(media, canvas, onProgress) {
  if (!(await canEncodeVideo("avc", { width: media.width, height: media.height, frameRate: media.fps }))) {
    throw new Error("This browser cannot encode H.264. Use an up-to-date Chrome or Edge to export MP4.");
  }
  if (!(await canEncodeAudio("aac", { sampleRate, numberOfChannels: 1 }))) registerAacEncoder();
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat(), target });
  const picture = new CanvasSource(canvas, { codec: "avc", bitrate: 1_600_000, keyFrameInterval: 2 });
  const sound = new AudioBufferSource({ codec: "aac", bitrate: 64_000 });
  output.addVideoTrack(picture, { frameRate: media.fps });
  output.addAudioTrack(sound);
  const audio = new AudioBuffer({ length: campusAudioSampleCount(media.audio.length, sampleRate), sampleRate, numberOfChannels: 1 });
  audio.copyToChannel(media.audio, 0);
  await output.start();
  const frameCount = campusFrameCount(media.edition.seconds, media.fps);
  try {
    await Promise.all([
      sound.add(audio),
      (async () => {
        for (let frame = 0; frame < frameCount; frame++) {
          paintCampus(canvas, media, frame / media.fps);
          await picture.add(frame / media.fps, 1 / media.fps);
          if (frame % media.fps === 0) onProgress(frame / frameCount);
        }
      })(),
    ]);
    await output.finalize();
  } catch (error) {
    await output.cancel();
    throw error;
  }
  return new Uint8Array(target.buffer);
}

export async function exportCampus(renders, getMedia, onProgress = () => {}) {
  const { outputs, warnings } = await collectCampusExports(renders, async (render, progress) => {
    const media = await getMedia(render);
    const { edition } = media;
    const key = edition.platform;
    const canvas = canvasOf(media);
    paintCampus(canvas, media, 0, true);
    const cover = new Uint8Array(await imageBytes(canvas));
    const video = await mp4(media, canvas, progress);
    const audit = edition.audit.map(({ text, status, sources }) =>
      `- [${status}] ${text}${sources.map(source => `\n  - ${source.collection} · ${source.title} · ${source.locator}: ${source.url}\n    ${source.excerpt}`).join("")}`).join("\n");
    return { key, edition, warnings: media.warnings, files: {
      [`${key}/video.mp4`]: [video, { level: 0 }],
      [`${key}/cover.png`]: [cover, { level: 0 }],
      [`${key}/subtitles.srt`]: strToU8(subtitles(media.cues)),
      [`${key}/storyboard.json`]: strToU8(JSON.stringify(edition, null, 2)),
      [`${key}/post.txt`]: strToU8(`${edition.coverCopy}\n\n${edition.tags.map(tag => "#" + tag).join(" ")}\n\n${audit}\n\nBGM: ${media.bgm.name} — ${media.bgm.license}\n`),
    } };
  }, onProgress);
  const files = Object.assign({}, ...outputs.map(output => output.files));
  const report = Object.fromEntries(outputs.map(({ key, edition }) => [key, { title: edition.title, claims: edition.audit }]));
  files["citation-audit.json"] = strToU8(JSON.stringify(report, null, 2));
  if (warnings.length) files["export-warnings.txt"] = strToU8(warnings.join("\n"));
  return { zip: new Blob([zipSync(files)], { type: "application/zip" }), warnings };
}

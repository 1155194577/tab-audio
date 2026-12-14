import pptxgen from "pptxgenjs";
import { strToU8, zipSync } from "fflate";
import { encodeCanvasMp4 } from "./mp4-encode.js";
import { decodeVideoAudio } from "./video-api.js";

export const videoWidth = 1280;
export const videoHeight = 720;
const fps = 24;
const font = 'system-ui, "Noto Sans TC", "Noto Sans SC", "Noto Sans JP", sans-serif';

export function videoTimeline(slides, words, duration) {
  const byId = new Map(words.map(word => [word.id, word]));
  return slides.map(slide => ({ ...slide, start: byId.get(slide.firstWord)?.start ?? 0,
    end: byId.get(slide.lastWord)?.end ?? duration }));
}

export function videoTextLines(ctx, text, width, limit) {
  const result = [];
  let line = "";
  const tokens = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|\s+/gu) ?? [];
  for (const token of tokens) {
    if (ctx.measureText(line + token).width <= width) { line += token; continue; }
    if (line.trim()) result.push(line.trim());
    line = token.trim();
    if (ctx.measureText(line).width > width) {
      let part = "";
      for (const character of line) {
        if (ctx.measureText(part + character).width > width) { result.push(part); part = ""; }
        part += character;
      }
      line = part;
    }
  }
  if (line.trim()) result.push(line.trim());
  if (result.length > limit) {
    let last = result[limit - 1];
    while (last && ctx.measureText(last + "…").width > width) last = last.slice(0, -1);
    result[limit - 1] = last + "…";
  }
  return result.slice(0, limit);
}

export function videoSlideIndex(timeline, t) {
  const active = timeline.findIndex(({ start, end }) => start <= t && t < end);
  const previous = timeline.findLastIndex(({ start }) => start <= t);
  return active >= 0 ? active : previous < 0 ? 0 : previous === timeline.length - 1 ||
    timeline[previous + 1].start - timeline[previous].end < 0.8 ? previous : -1;
}

export function paintVideo(canvas, timeline, cues, t) {
  const current = videoSlideIndex(timeline, t);
  const slide = timeline[current];
  const cue = cues.find(({ start, end }) => start <= t && t < end);
  paintVideoSlide(canvas, slide, current, timeline.length, cue);
}

export function paintVideoBackground(canvas, index, total) {
  const ctx = canvas.getContext("2d");
  const background = ctx.createLinearGradient(0, 0, videoWidth, videoHeight);
  background.addColorStop(0, "#101c31");
  background.addColorStop(1, "#273352");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, videoWidth, videoHeight);
  ctx.textBaseline = "top";
  ctx.fillStyle = "#91e0c5";
  ctx.font = `700 20px ${font}`;
  ctx.fillText(index >= 0 ? `AUDIO TO VIDEO     ·     ${String(index + 1).padStart(2, "0")} / ${total}` : "AUDIO TO VIDEO", 77, 54);
}

export function paintVideoSlide(canvas, slide, index, total, cue) {
  paintVideoBackground(canvas, slide ? index : -1, total);
  const ctx = canvas.getContext("2d");
  if (slide) {
    ctx.fillStyle = "#fff";
    const quote = slide.layout === "quote";
    if (quote || slide.layout === "title") {
      ctx.font = `${quote ? "italic 500 62" : "700 72"}px ${font}`;
      const heading = videoTextLines(ctx, quote ? `“${slide.title}”` : slide.title, 1070, 4);
      ctx.textAlign = "center";
      heading.forEach((line, i) => ctx.fillText(line, videoWidth / 2, 325 + (i - heading.length / 2) * 78));
      ctx.textAlign = "left";
    } else {
      ctx.font = `700 48px ${font}`;
      const heading = videoTextLines(ctx, slide.title, 1110, 2);
      heading.forEach((line, i) => ctx.fillText(line, 76, 95 + i * 54));
      const compact = slide.bullets.length >= 4 || slide.layout === "columns";
      ctx.font = `400 ${compact ? 22 : 27}px ${font}`;
      ctx.fillStyle = "#dde8f7";
      const top = 114 + heading.length * 54;
      function paintBullets(bullets, x, width) {
        let y = top;
        for (const bullet of bullets) {
          if (!bullet.trim()) continue;
          ctx.fillText("•", x, y);
          for (const line of videoTextLines(ctx, bullet, width, 2)) {
            ctx.fillText(line, x + 32, y);
            y += compact ? 25 : 31;
          }
          y += compact ? 9 : 12;
        }
      }
      if (slide.layout === "columns") {
        const split = Math.ceil(slide.bullets.length / 2);
        paintBullets(slide.bullets.slice(0, split), 79, 490);
        paintBullets(slide.bullets.slice(split), 657, 490);
      } else paintBullets(slide.bullets, 79, 1060);
    }
  }
  if (cue) {
    const captions = cue.text.split("\n");
    const y = 670 - captions.length * 43;
    ctx.fillStyle = "#0b1121";
    ctx.fillRect(104, y - 12, 1072, captions.length * 43 + 24);
    ctx.font = `700 25px ${font}`;
    ctx.textAlign = "center";
    ctx.fillStyle = "#fff";
    captions.forEach((line, i) => ctx.fillText(line, 640, y + i * 43, 1030));
    ctx.textAlign = "left";
  }
}

export async function videoFonts(slides, cues) {
  if (!document.fonts) return;
  const glyphs = slides.flatMap(slide => [slide.title, ...slide.bullets]).join("") + cues.map(cue => cue.text).join("");
  if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(glyphs)) return;
  const names = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(glyphs) ? ["Noto Sans JP"] : ["Noto Sans TC", "Noto Sans SC"];
  await Promise.allSettled(names.flatMap(name => [400, 700].map(weight => document.fonts.load(`${weight} 25px '${name}'`, glyphs))));
}

function srtTime(seconds) {
  const total = Math.round(seconds * 1000);
  const components = [Math.floor(total / 3_600_000), Math.floor(total / 60_000) % 60, Math.floor(total / 1000) % 60];
  return `${components.map(value => String(value).padStart(2, "0")).join(":")},${String(total % 1000).padStart(3, "0")}`;
}

export const videoSrt = cues => cues.map(({ start, end, text }, index) =>
  `${index + 1}\n${srtTime(start)} --> ${srtTime(Math.max(end, (Math.round(start * 1000) + 1) / 1000))}\n${text}\n`).join("\n");

export async function videoPptx(slides) {
  const pptx = new pptxgen();
  pptx.layout = "LAYOUT_WIDE";
  pptx.title = slides[0]?.title ?? "Audio to Video";
  for (const { title, bullets, notes, layout } of slides) {
    const slide = pptx.addSlide();
    slide.background = { color: "192740" };
    const fontFace = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(title + bullets.join("")) ? "Yu Gothic" :
      /\p{Script=Han}/u.test(title + bullets.join("")) ? "Microsoft JhengHei" : "Aptos";
    const quote = layout === "quote";
    const centered = quote || layout === "title";
    slide.addText(quote ? `“${title}”` : title, { x: 0.8, y: centered ? 1.2 : 0.75, w: 11.7, h: centered ? 4.8 : 1.35,
      fontFace, fontSize: centered ? 47 : 34, bold: !quote, italic: quote, align: centered ? "center" : "left",
      color: "FFFFFF", margin: 0, valign: "mid", breakLine: false, fit: "shrink" });
    if (!centered) {
      const columns = layout === "columns";
      const split = Math.ceil(bullets.length / 2);
      bullets.forEach((bullet, index) => {
        const right = columns && index >= split;
        slide.addText(bullet, { x: right ? 6.85 : 0.9, y: 2.22 + (right ? index - split : index) * 0.92,
          w: columns ? 5.55 : 11.5, h: 0.83, fontFace, fontSize: columns ? 20 : 23,
          color: "DDE8F7", bullet: true, valign: "mid", fit: "shrink" });
      });
    }
    slide.addNotes(notes);
  }
  return new Uint8Array(await pptx.write({ outputType: "arraybuffer", compression: true }));
}

export async function exportVideoMp4({ current, words }, original, onProgress) {
  const audio = await decodeVideoAudio(original, 48_000, 2);
  const { slides, cues } = current;
  const timeline = videoTimeline(slides, words, audio.duration);
  await videoFonts(slides, cues);
  const canvas = Object.assign(document.createElement("canvas"), { width: videoWidth, height: videoHeight });
  return encodeCanvasMp4({ canvas, audio, fps, seconds: audio.duration, onProgress,
    paint: time => paintVideo(canvas, timeline, cues, time) });
}

export async function exportVideoFiles(review, original, onProgress) {
  const { slides, cues } = review.current;
  return { "video.mp4": [await exportVideoMp4(review, original, onProgress), { level: 0 }],
    "slides.pptx": [await videoPptx(slides), { level: 0 }], "subtitles.srt": strToU8(videoSrt(cues)) };
}

export function videoZip(files) {
  return new Blob([zipSync(files)], { type: "application/zip" });
}

export const maxFileBytes = 8 * 1024 * 1024;
export const maxBatchBytes = 16 * 1024 * 1024;
export const maxFiles = 4;
export const maxSeconds = 120;

export class VoiceError extends Error {}

const pcmSubformat = [0x01000000, 0x00001000, 0x800000aa, 0x00389b71];

function check(ok, message) {
  if (!ok) throw new VoiceError(message);
}

export function readWav(buffer) {
  const v = new DataView(buffer);
  const u32 = offset => v.getUint32(offset, true);
  const u16 = offset => v.getUint16(offset, true);
  const tag = offset => v.getUint32(offset);
  check(v.byteLength >= 44 && tag(0) === 0x52494646 && tag(8) === 0x57415645 &&
    u32(4) + 8 === v.byteLength, "Expected a complete RIFF WAV file.");
  let channels, rate, block, data;
  for (let offset = 12; offset + 8 <= v.byteLength;) {
    const kind = tag(offset), length = u32(offset + 4);
    offset += 8;
    check(offset + length <= v.byteLength, "Truncated WAV chunk.");
    if (kind === 0x666d7420 && channels === undefined) {
      const extensiblePcm = length >= 40 && u16(offset) === 0xfffe &&
        u16(offset + 16) >= 22 && u16(offset + 16) + 18 <= length && u16(offset + 18) === 16 &&
        pcmSubformat.every((part, i) => tag(offset + 24 + 4 * i) === part);
      check(length >= 16 && (u16(offset) === 1 || extensiblePcm) && u16(offset + 14) === 16,
        "Only 16-bit PCM WAV is supported.");
      channels = u16(offset + 2);
      rate = u32(offset + 4);
      block = channels * 2;
      check((channels === 1 || channels === 2) && rate >= 8000 && rate <= 48000 &&
        u16(offset + 12) === block && u32(offset + 8) === rate * block,
      "Use mono or stereo PCM WAV at 8–48 kHz.");
    } else if (kind === 0x64617461 && !data) {
      check(length % 2 === 0, "Invalid WAV sample size.");
      data = new Int16Array(buffer, offset, length / 2);
    }
    offset += length + length % 2;
  }
  check(block && data?.length && data.length % channels === 0, "WAV is missing complete audio frames.");
  return { channels, rate, samples: data, duration: data.length / channels / rate };
}

function render(wav, cuts) {
  const { channels, rate, samples } = wav;
  const frames = samples.length / channels;
  const ranges = [];
  for (const { start, end } of cuts.toSorted((a, b) => a.start - b.start)) {
    check(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= wav.duration && end > start,
      "Cut must have ordered source seconds within the clip.");
    const first = Math.round(start * rate), last = Math.round(end * rate);
    if (last <= first) continue;
    const previous = ranges.at(-1);
    if (previous && previous[1] >= first) previous[1] = Math.max(previous[1], last);
    else ranges.push([first, last]);
  }
  const fades = ranges.map(([start, end], i) => Math.min(Math.floor(rate / 125),
    i === 0 ? start : Math.floor((start - ranges[i - 1][1]) / 2),
    i === ranges.length - 1 ? frames - end : Math.floor((ranges[i + 1][0] - end) / 2)));
  const kept = frames - ranges.reduce((sum, [start, end], i) => sum + end - start + fades[i], 0);
  check(kept > 0, "The requested cuts would remove the entire clip.");
  if (ranges.length === 0) return samples;
  const output = new Int16Array(kept * channels);
  let source = 0, target = 0;
  for (const [i, [start, end]] of ranges.entries()) {
    const fade = fades[i];
    const before = samples.subarray(source * channels, (start - fade) * channels);
    output.set(before, target);
    target += before.length;
    for (let j = 0; j < fade; j++) {
      const w = (j + 1) / (fade + 1);
      for (let ch = 0; ch < channels; ch++) {
        output[target++] = Math.round(samples[(start - fade + j) * channels + ch] * (1 - w) +
          samples[(end + j) * channels + ch] * w);
      }
    }
    source = end + fade;
  }
  output.set(samples.subarray(source * channels), target);
  return output;
}

export function renderWavs(clips, cuts = []) {
  const { channels, rate } = clips[0];
  check(clips.every(clip => clip.channels === channels && clip.rate === rate),
    "To merge, use WAV files with the same channel count and sample rate.");
  const parts = clips.map(clip => render(clip, cuts));
  const joins = parts.slice(1).map((part, i) => Math.min(Math.floor(rate / 125),
    Math.floor(parts[i].length / channels / 2), Math.floor(part.length / channels / 2)) * channels);
  const count = parts.reduce((sum, part) => sum + part.length, 0) - joins.reduce((a, b) => a + b, 0);
  check(count * 2 <= maxBatchBytes, "Merged audio is too large.");
  const buffer = new ArrayBuffer(44 + count * 2);
  const head = new DataView(buffer);
  head.setUint32(0, 0x52494646);
  head.setUint32(4, 36 + count * 2, true);
  head.setUint32(8, 0x57415645);
  head.setUint32(12, 0x666d7420);
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true);
  head.setUint16(22, channels, true);
  head.setUint32(24, rate, true);
  head.setUint32(28, rate * channels * 2, true);
  head.setUint16(32, channels * 2, true);
  head.setUint16(34, 16, true);
  head.setUint32(36, 0x64617461);
  head.setUint32(40, count * 2, true);
  const output = new Int16Array(buffer, 44);
  let offset = 0;
  for (const [i, part] of parts.entries()) {
    const join = joins[i - 1] ?? 0;
    offset -= join;
    for (let j = 0; j < join; j++) {
      const weight = (Math.floor(j / channels) + 1) / (join / channels + 1);
      output[offset + j] = Math.round(output[offset + j] * (1 - weight) + part[j] * weight);
    }
    output.set(part.subarray(join), offset + join);
    offset += part.length;
  }
  return { buffer, duration: count / channels / rate };
}

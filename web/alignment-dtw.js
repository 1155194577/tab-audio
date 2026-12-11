import { sampleRate } from "./alignment.js";

const fftSize = 512;
const windowSize = 400;
const coefficientCount = 12;
const filterCount = 26;
const hz = (mel) => 700 * Math.expm1(mel / 1127);
const maxMel = 1127 * Math.log1p(7600 / 700);
const filterBins = Array.from({ length: filterCount + 2 }, (_, i) =>
  Math.floor(hz(maxMel * i / (filterCount + 1)) * fftSize / sampleRate));
const cosines = Array.from({ length: coefficientCount }, (_, i) =>
  Float32Array.from({ length: filterCount }, (_, j) => Math.cos(Math.PI * (i + 1) * (j + 0.5) / filterCount)));
const window = Float32Array.from({ length: windowSize }, (_, i) => 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (windowSize - 1)));
const reverseBits = Array.from({ length: fftSize }, (_, i) => {
  let reverse = 0;
  for (let j = 1; j < fftSize; j *= 2, i >>= 1) reverse = 2 * reverse + (i & 1);
  return reverse;
});
const cos = Float32Array.from({ length: fftSize / 2 }, (_, i) => Math.cos(-2 * Math.PI * i / fftSize));
const sin = Float32Array.from({ length: fftSize / 2 }, (_, i) => Math.sin(-2 * Math.PI * i / fftSize));

function skipEdgeNoise(levels, peak, fromEnd) {
  const levelAt = (i) => levels[fromEnd ? levels.length - 1 - i : i];
  if (levels.length < 10) return 0;
  const edge = Array.from({ length: 5 }, (_, i) => levelAt(i));
  const noise = edge.reduce((sum, level) => sum + level, 0) / edge.length;
  if (!(noise > 0) || noise >= peak * 0.25 || Math.max(...edge) - Math.min(...edge) > noise * 0.25) return 0;
  let skipped = edge.length;
  while (skipped < levels.length && levelAt(skipped) <= noise * 1.5) skipped++;
  return skipped;
}

function mfcc(audio, hop, trimEdges = false) {
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const power = new Float32Array(fftSize / 2 + 1);
  const filters = new Float32Array(filterCount);
  const levels = [];
  let peak = 0;
  for (let i = 0; i < audio.length; i += hop) {
    const end = Math.min(i + hop, audio.length);
    let energy = 0;
    for (let j = i; j < end; j++) energy += audio[j] ** 2;
    const rms = Math.sqrt(energy / (end - i));
    levels.push(rms);
    peak = Math.max(peak, rms);
  }
  const sorted = [...levels].sort((a, b) => a - b);
  const threshold = Math.max(0.0001, peak * 0.025, Math.min(peak * 0.12, sorted[Math.floor(sorted.length * 0.2)] * 2));
  const first = trimEdges ? skipEdgeNoise(levels, peak, false) : 0;
  const last = levels.length - (trimEdges ? skipEdgeNoise(levels, peak, true) : 0);
  const frames = [];
  for (let frame = first; frame < last; frame++) {
    if (levels[frame] < threshold) continue;
    const start = frame * hop;
    const end = Math.min(start + hop, audio.length);
    re.fill(0);
    im.fill(0);
    const offset = Math.floor((start + end - windowSize) / 2);
    for (let i = 0; i < windowSize; i++) {
      const j = offset + i;
      re[reverseBits[i]] = ((audio[j] ?? 0) - 0.97 * (audio[j - 1] ?? 0)) * window[i];
    }
    for (let size = 2; size <= fftSize; size *= 2) {
      const half = size / 2;
      const step = fftSize / size;
      for (let base = 0; base < fftSize; base += size) {
        for (let i = 0; i < half; i++) {
          const a = base + i;
          const b = a + half;
          const t = i * step;
          const real = re[b] * cos[t] - im[b] * sin[t];
          const imaginary = re[b] * sin[t] + im[b] * cos[t];
          re[b] = re[a] - real;
          im[b] = im[a] - imaginary;
          re[a] += real;
          im[a] += imaginary;
        }
      }
    }
    for (let i = 0; i < power.length; i++) power[i] = re[i] ** 2 + im[i] ** 2;
    for (let i = 0; i < filterCount; i++) {
      const low = filterBins[i];
      const mid = filterBins[i + 1];
      const high = filterBins[i + 2];
      let energy = 0;
      for (let b = low; b < mid; b++) energy += power[b] * (b - low) / (mid - low);
      for (let b = mid; b < high; b++) energy += power[b] * (high - b) / (high - mid);
      filters[i] = Math.log(Math.max(energy, 1e-8));
    }
    const vector = Float32Array.from(cosines, (weights) => {
      let sum = 0;
      for (let i = 0; i < filterCount; i++) sum += weights[i] * filters[i];
      return sum;
    });
    frames.push({ vector, start, end });
  }
  return frames;
}

function normalize(frames) {
  for (let i = 0; i < coefficientCount; i++) {
    let sum = 0;
    let squares = 0;
    for (const { vector } of frames) {
      sum += vector[i];
      squares += vector[i] ** 2;
    }
    const mean = sum / frames.length;
    const scale = Math.max(1, Math.sqrt(Math.max(0, squares / frames.length - mean ** 2)));
    for (const { vector } of frames) vector[i] = (vector[i] - mean) / scale;
  }
}

export function dtw(reference, recording) {
  const n = reference.length;
  const m = recording.length;
  if (!n || !m) throw new Error("Not enough speech to align");
  const radius = Math.max(12, Math.ceil(m * 0.15), Math.ceil(m / n));
  const width = Math.min(m, 2 * radius + 1);
  if (n * width > 12_000_000) throw new Error("Take exceeds the local speech alignment budget");
  const offsets = new Int32Array(n);
  const back = new Uint8Array(n * width);
  let previous = new Float32Array(m).fill(Infinity);
  let next = new Float32Array(m).fill(Infinity);
  for (let i = 0; i < n; i++) {
    const center = n === 1 ? 0 : Math.round(i * (m - 1) / (n - 1));
    const low = Math.max(0, Math.min(m - width, center - radius));
    const high = low + width;
    offsets[i] = low;
    if (low) next[low - 1] = Infinity;
    const prior = i ? offsets[i - 1] : 0;
    for (let j = low; j < high; j++) {
      let score = i === 0 && j === 0 ? 0 : j > prior && j <= prior + width ? previous[j - 1] : Infinity;
      let step = 0;
      if (j >= prior && j < prior + width && previous[j] + 3 < score) {
        score = previous[j] + 3;
        step = 1;
      }
      if (j && next[j - 1] + 3 < score) {
        score = next[j - 1] + 3;
        step = 2;
      }
      let distance = 0;
      for (let k = 0; k < reference[i].length; k++) distance += (reference[i][k] - recording[j][k]) ** 2 / (1 + k / 4);
      next[j] = score + distance;
      back[i * width + j - low] = step;
    }
    [previous, next] = [next, previous];
  }
  if (!Number.isFinite(previous[m - 1])) throw new Error("Could not match local speech features");
  const first = new Int32Array(n);
  const last = new Int32Array(n);
  let i = n - 1;
  let j = m - 1;
  last[i] = j;
  while (i || j) {
    const step = back[i * width + j - offsets[i]];
    if (step !== 2) first[i--] = j;
    if (step !== 1) j--;
    if (step !== 2) last[i] = j;
  }
  return { first, last };
}

export function alignSynthesized(words, chunks, audio, duration) {
  const hop = Math.max(320, Math.ceil(audio.length / 4800), Math.ceil(chunks.reduce((sum, chunk) => sum + chunk.length, 0) / 4800));
  const recording = mfcc(audio, hop, true);
  const ranges = [];
  const reference = [];
  for (const chunk of chunks) {
    const frames = mfcc(chunk, hop);
    if (!frames.length) throw new Error("Local speech synthesis returned an empty word");
    ranges.push([reference.length, reference.length + frames.length - 1]);
    reference.push(...frames);
  }
  if (recording.length < words.length || reference.length > recording.length * 5 || recording.length > reference.length * 5) {
    throw new Error("Synthesized speech duration does not match the recording");
  }
  normalize(reference);
  normalize(recording);
  const { first, last } = dtw(reference.map(frame => frame.vector), recording.map(frame => frame.vector));
  const times = ranges.map(([start, end]) => ({
    start: recording[first[start]].start / sampleRate,
    end: Math.min(duration, recording[last[end]].end / sampleRate),
  }));
  for (let i = 1; i < times.length; i++) {
    const left = times[i - 1];
    const right = times[i];
    if (left.end > right.start) left.end = right.start = (left.end + right.start) / 2;
  }
  const minimum = 0.01;
  if (duration < words.length * minimum) throw new Error("Local alignment could not separate all words");
  let previous = 0;
  return words.map((word, i) => {
    const latestEnd = duration - (words.length - i - 1) * minimum;
    const start = Math.max(previous, Math.min(latestEnd - minimum, times[i].start));
    const end = Math.min(latestEnd, Math.max(start + minimum, times[i].end));
    previous = end;
    return { ...word, start, end };
  });
}

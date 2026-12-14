import { maxVideoSeconds, pcmWave, videoRequest } from "./video-api.js";

const sampleRate = 16_000;
const chunkSamples = maxVideoSeconds * sampleRate;
const energyWindow = sampleRate / 50;

function quietBoundary(samples, limit) {
  const energy = (start) => {
    let sum = 0;
    for (let i = start; i < start + energyWindow; i++) sum += samples[i] ** 2;
    return sum;
  };
  let boundary = limit;
  let best = energy(limit - energyWindow);
  for (let cut = limit - energyWindow; cut >= limit - sampleRate && best > 0; cut -= energyWindow) {
    const value = energy(cut - energyWindow / 2);
    if (value < best) {
      best = value;
      boundary = cut;
    }
  }
  return boundary;
}

/**
 * @param {Float32Array} samples
 * @param {{ language?: string, signal?: AbortSignal, onProgress?: (fraction: number) => void }} [options]
 * @returns {Promise<{text: string, timestamp: [number, number]}[]>}
 */
export async function transcribeEditorAudio(samples, { language, signal, onProgress } = {}) {
  const chunks = [];
  const query = language && language !== "auto" ? `?${new URLSearchParams({ language })}` : "";
  for (let offset = 0; offset < samples.length;) {
    signal?.throwIfAborted();
    const limit = offset + chunkSamples;
    const end = limit < samples.length ? quietBoundary(samples, limit) : samples.length;
    const result = await videoRequest(`/transcribe${query}`, {
      method: "POST", input: pcmWave(samples.subarray(offset, end), sampleRate), signal,
    });
    for (const { text, timestamp: [start, end] } of result.chunks) {
      chunks.push({ text, timestamp: [start + offset / sampleRate, end + offset / sampleRate] });
    }
    offset = end;
    onProgress?.(offset / samples.length);
  }
  return chunks;
}

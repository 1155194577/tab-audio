import { maxVideoSeconds, pcmWave, videoRequest } from "./video-api.js";

const sampleRate = 16_000;
const chunkSamples = maxVideoSeconds * sampleRate;

/**
 * @param {Float32Array} samples
 * @param {{ language?: string, signal?: AbortSignal, onProgress?: (fraction: number) => void }} [options]
 * @returns {Promise<{text: string, timestamp: [number, number]}[]>}
 */
export async function transcribeEditorAudio(samples, { language, signal, onProgress } = {}) {
  const chunks = [];
  const query = language && language !== "auto" ? `?${new URLSearchParams({ language })}` : "";
  for (let offset = 0; offset < samples.length; offset += chunkSamples) {
    signal?.throwIfAborted();
    const end = Math.min(samples.length, offset + chunkSamples);
    const result = await videoRequest(`/transcribe${query}`, {
      method: "POST", input: pcmWave(samples.subarray(offset, end), sampleRate), signal,
    });
    for (const { text, timestamp: [start, end] } of result.chunks) {
      chunks.push({ text, timestamp: [start + offset / sampleRate, end + offset / sampleRate] });
    }
    onProgress?.(end / samples.length);
  }
  return chunks;
}

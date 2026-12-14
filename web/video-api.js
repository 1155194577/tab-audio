export const projectKey = "tab-audio-video-project";
const tokenKey = "tab-audio-video-workspace";
export const maxVideoFiles = 20;
export const maxOriginalBytes = 12 * 1024 * 1024;
export const videoUploadChunk = 2;
export const maxVideoSeconds = 120;

export const hasVideoUploadSize = file => file.size > 0 && file.size <= maxOriginalBytes;

export const isVideoReviewSelected = (selection, id, index) => selection.id === id && selection.index === index;

export function workspaceToken() {
  let value = localStorage.getItem(tokenKey);
  if (!/^tv_[0-9a-f]{64}$/u.test(value ?? "")) {
    value = `tv_${Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("")}`;
    localStorage.setItem(tokenKey, value);
  }
  return value;
}

export async function videoRequest(path = "", { method = "GET", input, binary = false, signal } = {}) {
  const headers = { Authorization: `Bearer ${workspaceToken()}` };
  const multipart = input instanceof FormData;
  const blob = input instanceof Blob;
  if (blob) headers["Content-Type"] = input.type;
  else if (input !== undefined && !multipart) headers["Content-Type"] = "application/json";
  const response = await fetch(`/api/video${path}`, {
    method, headers, body: blob || multipart || input === undefined ? input : JSON.stringify(input), signal,
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw Object.assign(new Error(detail.error || "The video workspace request failed."), { status: response.status });
  }
  return binary ? response.blob() : response.json();
}

export async function decodeVideoAudio(file, sampleRate, maxChannels) {
  const context = new OfflineAudioContext(1, 1, sampleRate);
  const audio = await context.decodeAudioData(await file.arrayBuffer());
  if (audio.duration > maxVideoSeconds || !audio.length) throw new Error("Recordings must be no longer than 2 minutes.");
  if (audio.numberOfChannels <= maxChannels) return audio;
  const mix = new OfflineAudioContext(maxChannels, audio.length, audio.sampleRate);
  const input = mix.createBufferSource();
  input.buffer = audio;
  input.connect(mix.destination);
  input.start();
  return mix.startRendering();
}

export function pcmWave(samples, sampleRate = 16_000, ...otherChannels) {
  const channels = [samples, ...otherChannels];
  const stride = channels.length * 2;
  const size = samples.length * stride;
  const bytes = new ArrayBuffer(44 + size);
  const view = new DataView(bytes);
  view.setUint32(0, 0x52494646);
  view.setUint32(4, bytes.byteLength - 8, true);
  view.setUint32(8, 0x57415645);
  view.setUint32(12, 0x666d7420);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * stride, true);
  view.setUint16(32, stride, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461);
  view.setUint32(40, size, true);
  for (let i = 0; i < samples.length; i++) {
    for (let channel = 0; channel < channels.length; channel++) {
      const sample = Math.min(1, Math.max(-1, channels[channel][i]));
      view.setInt16(44 + i * stride + channel * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
    }
  }
  return new Blob([bytes], { type: "audio/wav" });
}

export function orderVideoResumeFiles(files, names) {
  const remaining = [...files];
  return names.slice(0, files.length).map(name => {
    const index = remaining.findIndex(file => file.name === name);
    return index === -1 ? undefined : remaining.splice(index, 1)[0];
  });
}

export async function prepareVideoChunk(offset, files, decode = decodeVideoAudio) {
  const form = new FormData();
  form.append("offset", String(offset));
  const rejected = [];
  for (const [index, file] of files.entries()) {
    try {
      if (!hasVideoUploadSize(file)) throw new Error("Use a nonempty recording no larger than 12 MiB.");
      const audio = await decode(file, 16_000, 1);
      const wave = pcmWave(audio.getChannelData(0));
      form.append("original", file, "audio.bin");
      form.append("wave", wave, "asr.wav");
    } catch (error) {
      const message = error.name === "EncodingError" ? "This browser cannot decode the file." : error.message;
      rejected.push({ index, message: message?.trim().slice(0, 200) || "Could not prepare the recording." });
    }
  }
  if (rejected.length) form.append("rejected", JSON.stringify(rejected));
  return form;
}

export async function uploadVideoChunk(id, offset, files) {
  return videoRequest(`/${id}/upload`, { method: "POST", input: await prepareVideoChunk(offset, files) });
}

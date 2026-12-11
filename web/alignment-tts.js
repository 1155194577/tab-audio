import { ConsoleStdout, File, OpenFile, PreopenDirectory, WASI } from "@bjorn3/browser_wasi_shim";
import { sampleRate, unspokenToken } from "./alignment.js";

export function readPcm16(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let rate;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const kind = view.getUint32(offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + size > bytes.length) break;
    if (kind === 0x666d7420 && size >= 16 && view.getUint16(start, true) === 1 &&
        view.getUint16(start + 2, true) === 1 && view.getUint16(start + 14, true) === 16) {
      rate = view.getUint32(start + 4, true);
    }
    if (kind === 0x64617461 && rate) {
      const audio = new Float32Array(Math.floor(size / 2 * sampleRate / rate));
      for (let i = 0; i < audio.length; i++) {
        audio[i] = view.getInt16(start + 2 * Math.floor(i * rate / sampleRate), true) / 32768;
      }
      return audio;
    }
    offset = start + size + (size % 2);
  }
  throw new Error("Could not read synthesized speech");
}

export function ttsText(words) {
  return words.map(({ text }) => {
    const spoken = text.match(/\S+/g).filter(token => !unspokenToken.test(token)).join(" ")
      .normalize("NFD").replace(/\p{Mark}/gu, "").replaceAll("’", "'");
    if (!/[a-z0-9]/i.test(spoken) || /[^a-z0-9\s\p{P}\p{S}]/iu.test(spoken)) {
      throw new Error("Local speech synthesis supports English text only");
    }
    return spoken
      .replace(/\b(\d{1,2}):([0-5]\d)\b/g, (_, hour, minute) =>
        minute === "00" ? `${hour} o'clock` : `${hour} ${minute[0] === "0" ? `oh ${minute[1]}` : minute}`)
      .replace(/(\d)%/g, "$1 percent")
      .replace(/[^a-z0-9\s'.,-]/gi, "");
  });
}

export async function synthesizeWords(module, texts) {
  const cache = new Map();
  const chunks = [];
  for (const text of texts) {
    if (!cache.has(text)) {
      const output = new File([]);
      const quiet = () => {};
      const wasi = new WASI(["flite", "-voice", "kal16", "-t", text, "word.wav"], [], [
        new OpenFile(new File([])), ConsoleStdout.lineBuffered(quiet), ConsoleStdout.lineBuffered(quiet),
        new PreopenDirectory(".", [["word.wav", output]]),
      ], { debug: false });
      const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi.wasiImport });
      if (wasi.start(instance) !== 0) throw new Error("Local speech synthesis failed");
      const audio = readPcm16(output.data);
      if (!audio.length) throw new Error("Local speech synthesis returned no audio");
      cache.set(text, audio);
    }
    chunks.push(cache.get(text));
  }
  return chunks;
}

export async function synthesizeReference(words) {
  const texts = ttsText(words);
  const response = await fetch(new URL("./flite.wasm", import.meta.url), { cache: "force-cache" });
  if (!response.ok) throw new Error("Local speech synthesizer could not be loaded");
  return synthesizeWords(await WebAssembly.compile(await response.arrayBuffer()), texts);
}

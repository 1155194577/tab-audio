import { alignBySpeech, alignCtc, ctcTarget, sampleRate, transcriptWords } from "./alignment.js";

const runtime = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
const model = "https://huggingface.co/onnx-community/wav2vec2-base-960h-ONNX/resolve/729c1a6730fb549c20a1c73a3d3f96f11020225e/onnx/model_quantized.onnx";
const progress = (message) => self.postMessage({ message });

async function emissions(audio) {
  progress("Loading English alignment model (95 MB on first use)…");
  const [ort, response] = await Promise.all([
    import(runtime + "ort.wasm.min.mjs"),
    fetch(model, { referrerPolicy: "no-referrer", signal: AbortSignal.timeout(120_000) }),
  ]);
  if (!response.ok) throw new Error("Model download failed");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = runtime;
  const session = await ort.InferenceSession.create(await response.arrayBuffer(), { executionProviders: ["wasm"] });
  try {
    const stride = 320;
    const context = sampleRate;
    const chunk = 12 * sampleRate;
    const logits = new Float32Array(Math.ceil(audio.length / stride) * 32);
    const times = [];
    for (let start = 0; start < audio.length; start += chunk) {
      progress(`Aligning speech… ${Math.round(start / audio.length * 100)}%`);
      const end = Math.min(audio.length, start + chunk);
      const from = Math.max(0, start - context);
      const samples = audio.slice(from, Math.min(audio.length, end + context));
      if (samples.length < 400) continue;
      const mean = samples.reduce((sum, sample) => sum + sample, 0) / samples.length;
      const scale = Math.sqrt(samples.reduce((sum, sample) => sum + (sample - mean) ** 2, 0) / samples.length + 1e-7);
      for (let i = 0; i < samples.length; i++) samples[i] = (samples[i] - mean) / scale;
      const input = new ort.Tensor("float32", samples, [1, samples.length]);
      const { logits: output } = await session.run({ input_values: input });
      for (let t = 0; t < output.dims[1]; t++) {
        const center = from + t * stride + 200;
        if (center < start || center >= end) continue;
        logits.set(output.data.subarray(t * 32, (t + 1) * 32), times.length * 32);
        times.push(center / sampleRate);
      }
    }
    return [logits.subarray(0, times.length * 32), times];
  } finally {
    await session.release();
  }
}

self.onmessage = async ({ data: { text, audio, duration } }) => {
  const words = transcriptWords(text);
  if (!words.length) {
    self.postMessage({ error: "Enter the words spoken in the recording." });
    return;
  }
  if (self.navigator.onLine) {
    try {
      const target = ctcTarget(words);
      if (audio.length / 320 * (target.tokens.length * 2 + 1) > 40_000_000) {
        throw new Error("Take exceeds the model alignment budget");
      }
      const [logits, times] = await emissions(audio);
      self.postMessage({ words: alignCtc(words, target, logits, times, duration), method: "ctc" });
      return;
    } catch (error) {
      console.warn("English model alignment failed:", error.message);
    }
  }
  try {
    progress("Aligning with local speech synthesis…");
    const [{ synthesizeReference }, { alignSynthesized }] = await Promise.all([
      import("./alignment-tts.js"), import("./alignment-dtw.js"),
    ]);
    const reference = await synthesizeReference(words);
    self.postMessage({ words: alignSynthesized(words, reference, audio, duration), method: "dtw" });
  } catch (error) {
    console.warn("Local speech alignment failed:", error.message);
    try {
      self.postMessage({ words: alignBySpeech(words, audio, duration), method: "energy" });
    } catch (error) {
      self.postMessage({ error: error.message });
    }
  }
};

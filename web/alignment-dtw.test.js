import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { alignBySpeech, sampleRate } from "./alignment.js";
import { alignSynthesized, dtw } from "./alignment-dtw.js";
import { readPcm16, synthesizeWords, ttsText } from "./alignment-tts.js";

test("DTW maps repeated recording frames to the same reference frame", () => {
  const { first, last } = dtw([[0], [10], [20]], [[0], [10], [10], [10], [20]]);
  assert.deepEqual([...first], [0, 1, 4]);
  assert.deepEqual([...last], [0, 3, 4]);
  assert.throws(() => dtw([], [[0]]), /Not enough speech/);
});

test("local synthesis aligns the diary fixture to its known word boundaries", async (t) => {
  const read = (path) => readFile(new URL(path, import.meta.url));
  const [wave, timedWords, wasm] = await Promise.all([
    read("../samples/demo.wav"), read("../samples/demo.json"),
    read("../node_modules/@echogarden/flite-wasi/flite.wasm"),
  ]);
  const audio = readPcm16(wave);
  const known = JSON.parse(timedWords);
  const words = known.map(({ text, paragraph }) => ({ text, paragraph }));
  const duration = audio.length / sampleRate;
  const chunks = await synthesizeWords(await WebAssembly.compile(wasm), ttsText(words));
  const aligned = alignSynthesized(words, chunks, audio, duration);
  const estimated = alignBySpeech(words, audio, duration);
  const meanError = (result, edge) =>
    result.reduce((sum, word, i) => sum + Math.abs(word[edge] - known[i][edge]), 0) / known.length;
  for (const edge of ["start", "end"]) {
    const error = meanError(aligned, edge);
    const energyError = meanError(estimated, edge);
    t.diagnostic(`Mean ${edge} error: MFCC + DTW ${error.toFixed(3)} s, energy estimate ${energyError.toFixed(3)} s`);
    assert.ok(error < 0.12 && error < energyError);
  }
  assert.deepEqual(aligned.map(({ text, paragraph }) => ({ text, paragraph })), words);
  let end = 0;
  for (const word of aligned) {
    assert.ok(word.start >= end && word.end > word.start && word.end <= duration);
    end = word.end;
  }
});

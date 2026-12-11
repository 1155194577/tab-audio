import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { alignBySpeech, sampleRate } from "./alignment.js";
import { alignSynthesized, dtw } from "./alignment-dtw.js";
import { readPcm16, synthesizeWords, ttsText } from "./alignment-tts.js";

const tone = (hz, amplitude, seconds) => Float32Array.from({ length: seconds * sampleRate },
  (_, i) => amplitude * Math.sin(2 * Math.PI * hz * i / sampleRate));

test("DTW maps repeated recording frames to the same reference frame", () => {
  const { first, last } = dtw([[0], [10], [20]], [[0], [10], [10], [10], [20]]);
  assert.deepEqual([...first], [0, 1, 4]);
  assert.deepEqual([...last], [0, 3, 4]);
  assert.throws(() => dtw([], [[0]]), /Not enough speech/);
});

test("local alignment skips quiet steady hum at both recording edges", () => {
  const chunks = [tone(500, 0.4, 0.5), tone(1300, 0.6, 0.5)];
  const hum = tone(60, 0.085, 0.6);
  const audio = Float32Array.from([...hum, ...chunks[0], ...chunks[1], ...hum]);
  const [first, last] = alignSynthesized([{ text: "Hello" }, { text: "world" }], chunks, audio, audio.length / sampleRate);
  assert.ok(Math.abs(first.start - 0.6) <= 0.02, `first word starts at ${first.start}`);
  assert.ok(Math.abs(last.end - 1.6) <= 0.02, `last word ends at ${last.end}`);
});

test("local alignment keeps both ends of speech at 0.6 times the reference rate", () => {
  const words = ["one", "two", "three"].map(text => ({ text }));
  const frequencies = [500, 1300, 820];
  const chunks = frequencies.map(hz => tone(hz, 0.4, 0.3));
  const audio = Float32Array.from(frequencies.flatMap(hz => [...tone(hz, 0.4, 0.5)]));
  const [first, , last] = alignSynthesized(words, chunks, audio, audio.length / sampleRate);
  assert.ok(first.start <= 0.02, `first word starts at ${first.start}`);
  assert.ok(last.end >= 1.48, `last word ends at ${last.end}`);
});

test("steady edge hum does not inflate the speech duration of a short take", () => {
  const words = ["one", "two"].map(text => ({ text }));
  const chunks = [tone(500, 0.4, 0.1), tone(1300, 0.6, 0.1)];
  const hum = tone(60, 0.085, 1);
  const audio = Float32Array.from([...hum, ...chunks[0], ...chunks[1], ...hum]);
  const [first, last] = alignSynthesized(words, chunks, audio, audio.length / sampleRate);
  assert.ok(Math.abs(first.start - 1) <= 0.02, `first word starts at ${first.start}`);
  assert.ok(Math.abs(last.end - 1.2) <= 0.02, `last word ends at ${last.end}`);
});

test("local alignment keeps quiet matching speech at both recording edges", () => {
  const chunks = [tone(500, 0.4, 0.4), tone(1300, 0.6, 0.6), tone(820, 0.4, 0.4)];
  const audio = Float32Array.from([...tone(500, 0.085, 0.4), ...chunks[1], ...tone(820, 0.085, 0.4)]);
  const [first, , last] = alignSynthesized(["one", "two", "three"].map(text => ({ text })), chunks, audio, audio.length / sampleRate);
  assert.ok(first.start <= 0.02 && first.end <= 0.42, `first word: ${first.start}–${first.end}`);
  assert.ok(last.start >= 0.98 && last.end >= 1.38, `last word: ${last.start}–${last.end}`);
});

test("speech synthesis expands clock times and percentages without splitting transcript words", () => {
  const words = ["Meet", "10:00", "at", "9:05,", "or", "12:30.", "50%", "2.5%."].map(text => ({ text }));
  assert.deepEqual(ttsText(words), ["Meet", "10 o'clock", "at", "9 oh 5,", "or", "12 30.", "50 percent", "2.5 percent."]);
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

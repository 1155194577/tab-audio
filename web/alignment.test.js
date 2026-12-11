import assert from "node:assert/strict";
import test from "node:test";
import { alignBySpeech, alignCtc, ctcTarget, sampleRate, spokenLineIndex, transcriptWords } from "./alignment.js";

test("CTC keeps repeated letters separate and preserves typed text and paragraphs", () => {
  const words = transcriptWords("Bee!\n\nA.");
  const target = ctcTarget(words);
  assert.deepEqual(target.tokens, [24, 5, 5, 4, 7]);
  const path = [0, 0, 24, 5, 0, 5, 0, 4, 0, 0, 7, 0];
  const logits = new Float32Array(path.length * 32).fill(-10);
  path.forEach((token, i) => { logits[i * 32 + token] = 0; });
  const result = alignCtc(words, target, logits, path.map((_, i) => (i + 0.5) / 50), 0.24);
  assert.deepEqual(result.map(({ text, paragraph }) => [text, paragraph]), [["Bee!", 0], ["A.", 1]]);
  assert.ok(Math.abs(result[0].start - 0.04) < 1e-9);
  assert.ok(Math.abs(result[0].end - 0.12) < 1e-9);
  assert.ok(Math.abs(result[1].start - 0.2) < 1e-9);
  assert.ok(Math.abs(result[1].end - 0.22) < 1e-9);
});

test("approximate alignment skips silence and rejects a silent recording", () => {
  const words = transcriptWords("hi bye");
  const audio = new Float32Array(3 * sampleRate);
  audio.fill(0.3, sampleRate / 2, sampleRate);
  audio.fill(0.4, 2 * sampleRate, 2.5 * sampleRate);
  const [first, second] = alignBySpeech(words, audio, 3);
  assert.ok(first.start > 0.4 && first.end < 1.1);
  assert.ok(second.start > 1.9 && second.end < 2.6);
  assert.throws(() => alignBySpeech(words, audio.fill(0), 3), /No speech detected/);
});

test("standalone punctuation has no independent audio range", () => {
  const words = transcriptWords("Go — now");
  const target = ctcTarget(words);
  assert.deepEqual(target.tokens, [21, 8, 4, 9, 8, 18]);
  const path = [0, 0, 21, 8, 0, 0, 4, 0, 9, 8, 18, 0];
  const logits = new Float32Array(path.length * 32).fill(-10);
  path.forEach((token, i) => { logits[i * 32 + token] = 0; });
  const result = alignCtc(words, target, logits, path.map((_, i) => (i + 0.5) / 50), 0.24);
  assert.deepEqual(result.map(({ text }) => text), ["Go —", "now"]);
  assert.ok(Math.abs(result[0].start - 0.04) < 1e-9);
  assert.ok(Math.abs(result[0].end - 0.08) < 1e-9);
  assert.deepEqual(transcriptWords("Go\n\n— now").map(({ text }) => text), ["Go", "— now"]);
});

test("emoji do not prevent CTC alignment of words around them", () => {
  for (const emoji of ["😊", "👩🏽‍💻", "🇬🇧"]) {
    const words = transcriptWords(`Go ${emoji} now`);
    assert.deepEqual(words.map(({ text }) => text), [`Go ${emoji}`, "now"]);
    assert.deepEqual(ctcTarget(words).tokens, ctcTarget(transcriptWords("Go now")).tokens);
  }
});

test("punctuation-only paragraphs retain their line breaks without taking audio", () => {
  const text = "Go\n\n---\n\nnow\n\n...";
  const words = transcriptWords(text);
  assert.deepEqual(words, [{ text: "Go", paragraph: 0 }, { text: "---\nnow\n...", paragraph: 2 }]);
  assert.deepEqual(ctcTarget(words).tokens, ctcTarget(transcriptWords("Go now")).tokens);
  assert.deepEqual(transcriptWords("---\n\nGo"), [{ text: "---\nGo", paragraph: 1 }]);
  assert.deepEqual(words.map(word => spokenLineIndex(word.text.split("\n"))), [0, 1]);
});

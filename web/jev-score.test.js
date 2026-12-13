import assert from "node:assert/strict";
import { test } from "node:test";
import { scoreSuggestion, scoreWav } from "./jev-score.js";

test("score requests contain mono 16 kHz PCM16 WAV", () => {
  const wav = scoreWav(Float32Array.of(-1, 0.5, 1));
  const view = new DataView(wav);
  assert.equal(new TextDecoder().decode(wav.slice(0, 4)), "RIFF");
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 6);
  assert.deepEqual([44, 46, 48].map(i => view.getInt16(i, true)), [-32768, 16384, 32767]);
});

test("scores both takes on the same prompt and flags a low-scoring join", async () => {
  const signal = new AbortController().signal;
  const clips = [];
  const options = [];
  const result = await scoreSuggestion({
    revision: 3, index: 4, suggestion: { takes: [{}, {}], joinContext: [{}, {}] }, signal,
    engine: { async scoreAudio(revision, index, clip) {
      assert.deepEqual([revision, index], [3, 4]);
      clips.push(clip);
      return Float32Array.of(0);
    } },
    async request(path, request) {
      const url = new URL(path, "https://app.test");
      assert.equal(url.pathname, "/api/score");
      assert.equal(request.method, "POST");
      assert.equal(request.headers["Content-Type"], "audio/wav");
      assert.equal(request.signal, signal);
      options.push(url.searchParams.get("question"));
      return Response.json({ rating: [4, 3.5, 2.5][options.length - 1] });
    },
  });
  assert.deepEqual(clips, [0, 1, 2]);
  assert.deepEqual(options.slice(0, 2), [null, null]);
  assert.match(options[2], /natural and continuous/);
  assert.deepEqual(result, { takes: [4, 3.5], join: 2.5, recommended: 1, badCut: true });
});

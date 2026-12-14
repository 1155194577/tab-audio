import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../worker/index.js";
import { readWav } from "../worker/voice-wav.js";
import { maxVideoSeconds, pcmWave } from "./video-api.js";
import { transcribeEditorAudio } from "./video-editor-transcribe.js";

const origin = "https://tab.test";
const path = "/api/video/transcribe";
const token = `tv_${"a".repeat(64)}`;

test("editor audio uses the authenticated Worker Whisper route and retains timestamps across uploads", async (t) => {
  const signal = new AbortController().signal;
  const received = [];
  const progress = [];
  const env = { AI: { async run(model, input) {
    assert.equal(model, "@cf/openai/whisper-large-v3-turbo");
    assert.equal(input.language, "zh");
    assert.equal(input.audio.contentType, "audio/wav");
    const wav = readWav(await new Response(input.audio.body).arrayBuffer());
    assert.equal(wav.channels, 1);
    assert.equal(wav.rate, 16_000);
    received.push(wav.duration);
    return { text: "你好", segments: [{ text: " 你好 ", start: 0.25, end: 1.5 }] };
  } } };
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem(key) {
    assert.equal(key, "tab-audio-video-workspace");
    return token;
  } } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  t.mock.method(globalThis, "fetch", (url, init) => {
    assert.equal(url, `${path}?language=zh`);
    assert.equal(init.signal, signal);
    assert.equal(init.headers.Authorization, `Bearer ${token}`);
    return worker.fetch(new Request(new URL(url, origin), init), env);
  });

  const samples = new Float32Array((maxVideoSeconds + 1) * 16_000);
  const chunks = await transcribeEditorAudio(samples, { language: "zh", signal, onProgress: value => progress.push(value) });
  assert.deepEqual(received, [maxVideoSeconds, 1]);
  assert.deepEqual(progress, [maxVideoSeconds / (maxVideoSeconds + 1), 1]);
  assert.deepEqual(chunks, [
    { text: "你好", timestamp: [0.25, 1.5] },
    { text: "你好", timestamp: [maxVideoSeconds + 0.25, maxVideoSeconds + 1] },
  ]);
});

test("the Worker rejects unauthorized, cross-origin, oversized and malformed editor audio", async () => {
  const env = { AI: { run() { assert.fail("Unexpected inference call"); } } };
  const request = (headers, body = pcmWave(new Float32Array(32)), query = "", options = env) => worker.fetch(
    new Request(`${origin}${path}${query}`, { method: "POST", headers, body }), options,
  );
  const authorization = { Authorization: `Bearer ${token}` };
  assert.equal((await request({})).status, 401);
  assert.equal((await request({ ...authorization, Origin: "https://other.test" })).status, 403);
  assert.equal((await request(authorization, new Blob(["not a WAV"], { type: "audio/wav" }))).status, 400);
  assert.equal((await request(authorization, new Blob([new Uint8Array(45 + maxVideoSeconds * 32_000)], { type: "audio/wav" }))).status, 413);
  assert.equal((await request(authorization, undefined, "?language=english")).status, 400);
  assert.equal((await request(authorization, undefined, "", { ...env, VIDEO_LIMIT: { limit: () => ({ success: false }) } })).status, 429);
});

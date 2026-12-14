import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../worker/index.js";
import { limits } from "../worker/usage.js";
import { readWav } from "../worker/voice-wav.js";
import { maxVideoSeconds, pcmWave } from "./video-api.js";
import { transcribeEditorAudio } from "./video-editor-transcribe.js";

const origin = "https://tab.test";
const path = "/api/video/transcribe";
const token = `tv_${"a".repeat(64)}`;

function workspaceDatabase(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL("../migrations/0001_accounts.sql", import.meta.url), "utf8"));
  return { sqlite, DB: { prepare(sql) {
    const statement = sqlite.prepare(sql);
    return { bind(...values) {
      const args = sql.includes("?1") ? [Object.fromEntries(values.map((value, i) => [String(i + 1), value]))] : values;
      return { first: async () => statement.get(...args), run: async () => statement.run(...args) };
    } };
  } } };
}

test("editor audio uses the authenticated Worker Whisper route and retains timestamps across uploads", async (t) => {
  const signal = new AbortController().signal;
  const received = [];
  const progress = [];
  const { DB, sqlite } = workspaceDatabase(t);
  const env = { DB, AI: { async run(model, input) {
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
  assert.equal(sqlite.prepare("SELECT used FROM accounts").get().used, 2);
  assert.deepEqual(progress, [maxVideoSeconds / (maxVideoSeconds + 1), 1]);
  assert.deepEqual(chunks, [
    { text: "你好", timestamp: [0.25, 1.5] },
    { text: "你好", timestamp: [maxVideoSeconds + 0.25, maxVideoSeconds + 1] },
  ]);

  const quietCut = (maxVideoSeconds - 0.5) * 16_000;
  samples.fill(0.5, (maxVideoSeconds - 1) * 16_000);
  samples.fill(0, quietCut - 160, quietCut + 160);
  const quietChunks = await transcribeEditorAudio(samples, { language: "zh", signal });
  assert.deepEqual(received.slice(2), [maxVideoSeconds - 0.5, 1.5]);
  assert.deepEqual(quietChunks[1], { text: "你好", timestamp: [maxVideoSeconds - 0.25, maxVideoSeconds + 1] });
});

test("the Worker rejects unauthorized, cross-origin, oversized and malformed editor audio", async (t) => {
  const { DB } = workspaceDatabase(t);
  const env = { DB, AI: { run() { assert.fail("Unexpected inference call"); } } };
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

test("editor transcription refunds failed inference and blocks inference after the workspace allowance is exhausted", async (t) => {
  const { DB, sqlite } = workspaceDatabase(t);
  let calls = 0;
  const env = { DB, AI: { run() { calls++; throw new Error("Inference failed"); } } };
  const request = () => worker.fetch(new Request(`${origin}${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${token}` }, body: pcmWave(new Float32Array(32)),
  }), env);

  assert.equal((await request()).status, 502);
  const account = sqlite.prepare("SELECT subject, used FROM accounts").get();
  assert.match(account.subject, /^video:[0-9a-f]{64}$/u);
  assert.equal(account.used, 0);
  sqlite.prepare("UPDATE accounts SET used = ? WHERE subject = ?").run(limits.Free, account.subject);
  const denied = await request();
  assert.equal(denied.status, 429);
  assert.match((await denied.json()).error, /Monthly plan allowance exceeded/u);
  assert.equal(calls, 1);
});

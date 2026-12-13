import assert from "node:assert/strict";
import { test } from "node:test";
import { generateCampusDraft } from "../worker/campus-ai.js";
import worker from "../worker/index.js";

test("Workers AI writes the draft in the requested script but cannot supply citation status", async () => {
  for (const [language, input, passage, unsupported, script] of [
    ["zh-Hant", "等值分數", "可以用實物或圖示來理解等值分數。", "月球由乳酪構成。", "Traditional Chinese"],
    ["zh-Hans", "等值分数", "可以用实物或图示来理解等值分数。", "月球由奶酪构成。", "Simplified Chinese"],
  ]) {
    const draft = await generateCampusDraft({ input, language }, { run: async (model, request) => {
      assert.match(model, /llama/);
      assert.ok(request.messages[0].content.includes(script));
      assert.ok(JSON.parse(request.messages[1].content).passages.includes(passage));
      return { response: { title: `What is ${input}?`, claims: [passage, unsupported], audit: [{ status: "verified" }] } };
    } });
    assert.equal(draft.generation, "workers-ai");
    assert.equal(draft.title, input);
    assert.deepEqual(draft.audit.map(({ text, status }) => [text, status]), [[passage, "verified"], [unsupported, "unverified"]]);
  }
});

test("inference failure preserves a reviewable template draft and citation audit", async () => {
  const draft = await generateCampusDraft({ input: "等值分數" }, { run: async () => { throw new Error("unavailable"); } });
  assert.equal(draft.generation, "template");
  assert.equal(draft.audit[0].status, "verified");
});

test("only approved, valid speech requests within the allowance invoke Mandarin TTS", async () => {
  const requests = [];
  const env = {
    CAMPUS_TTS_MODEL: " @cf/example/mandarin-tts ",
    AI: { run: async (...args) => { requests.push(args); return { audio: "SUQz" }; } },
    CAMPUS_TTS_LIMIT: { limit: async ({ key }) => ({ success: key === "203.0.113.1" }) },
  };
  const send = (input, ip = "203.0.113.1") => worker.fetch(new Request("https://campus.test/api/campus/tts", {
    method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip }, body: JSON.stringify(input),
  }), env);
  const input = { text: "可以用實物或圖示來理解等值分數。", language: "zh-Hant" };
  assert.equal((await send(input)).status, 403);
  assert.equal((await send({ ...input, approved: true, text: "分".repeat(1201) })).status, 400);
  const model = env.CAMPUS_TTS_MODEL;
  delete env.CAMPUS_TTS_MODEL;
  assert.equal((await send({ ...input, approved: true })).status, 503);
  env.CAMPUS_TTS_MODEL = model;
  assert.equal((await send({ ...input, approved: true }, "203.0.113.2")).status, 429);
  assert.deepEqual(requests, []);
  const audio = await send({ ...input, approved: true });
  assert.equal(audio.status, 200);
  assert.equal(audio.headers.get("content-type"), "audio/mpeg");
  assert.equal(audio.headers.get("x-campus-tts-model"), "@cf/example/mandarin-tts");
  assert.equal(await audio.text(), "ID3");
  assert.deepEqual(requests, [["@cf/example/mandarin-tts", { prompt: input.text, lang: "zh" }]]);
});

test("ElevenLabs streams approved Mandarin MP3 and hides upstream error details", async t => {
  let upstreamStatus = 200;
  const upstream = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new URL(url).origin, "https://api.elevenlabs.io");
    assert.match(new URL(url).pathname, /^\/v1\/text-to-speech\/[A-Za-z0-9]+$/);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers["xi-api-key"], "test-key");
    assert.deepEqual(JSON.parse(init.body), { text: "等值分數。", model_id: "eleven_multilingual_v2" });
    return upstreamStatus === 200
      ? new Response("ID3", { headers: { "Content-Type": "audio/mpeg" } })
      : new Response("internal provider details", { status: upstreamStatus });
  });
  const env = {
    ELEVENLABS_API_KEY: "test-key",
    CAMPUS_TTS_LIMIT: { limit: async ({ key }) => ({ success: key === "203.0.113.1" }) },
  };
  const speak = (approved, ip = "203.0.113.1") => worker.fetch(new Request("https://campus.test/api/campus/tts", {
    method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
    body: JSON.stringify({ text: "等值分數。", language: "zh-Hant", approved }),
  }), env);
  assert.equal((await speak(false)).status, 403);
  assert.equal((await speak(true, "203.0.113.2")).status, 429);
  assert.equal(upstream.mock.callCount(), 0);
  const audio = await speak(true);
  assert.equal(audio.status, 200);
  assert.equal(audio.headers.get("content-type"), "audio/mpeg");
  assert.equal(audio.headers.get("x-campus-tts-model"), "eleven_multilingual_v2");
  assert.equal(await audio.text(), "ID3");
  upstreamStatus = 401;
  const failure = await speak(true);
  assert.equal(failure.status, 502);
  assert.deepEqual(await failure.json(), { error: "Server could not synthesize Mandarin narration" });
  assert.equal(upstream.mock.callCount(), 2);
});

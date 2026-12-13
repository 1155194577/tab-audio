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

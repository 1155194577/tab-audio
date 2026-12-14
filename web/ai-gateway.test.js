import assert from "node:assert/strict";
import { test } from "node:test";
import { aiGatewayEndpoint, aiGatewayOptions, runWorkersAI, withAIGateway } from "../worker/ai-gateway.js";
import { campusSpeechProvider } from "../worker/campus-tts.js";
import { completeEditorTurn, editorAIBackends, editorAIInput } from "../worker/video-editor-ai.js";
import { transcribeWav } from "../worker/whisper.js";

const gatewayEnv = {
  AI_GATEWAY_ID: "tab-audio",
  AI_GATEWAY_ACCOUNT_ID: "9174824ca8823e7be0176079b0ea4221",
  AI_GATEWAY_TOKEN: "fixture-aig-token",
};

test("aiGatewayOptions and withAIGateway attach gateway config only when AI_GATEWAY_ID is set", async () => {
  assert.equal(aiGatewayOptions({}), undefined);
  assert.equal(aiGatewayOptions({ AI_GATEWAY_ID: "   " }), undefined);
  assert.deepEqual(aiGatewayOptions(gatewayEnv, { skipCache: true, cacheTtl: 60, metadata: { surface: "planner" } }), {
    gateway: { id: "tab-audio", skipCache: true, cacheTtl: 60, metadata: { surface: "planner" } },
  });

  const calls = [];
  const ai = { run: async (...args) => { calls.push(args); return { ok: true }; } };
  assert.equal(withAIGateway({ AI: ai }), ai);

  const wrapped = withAIGateway({ ...gatewayEnv, AI: ai }, { metadata: { surface: "campus" } });
  await wrapped.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", { prompt: "hi" });
  await wrapped.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", { prompt: "hi" }, { gateway: { skipCache: true } });
  assert.deepEqual(calls, [
    ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", { prompt: "hi" }, { gateway: { id: "tab-audio", metadata: { surface: "campus" } } }],
    ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", { prompt: "hi" }, { gateway: { id: "tab-audio", metadata: { surface: "campus" }, skipCache: true } }],
  ]);

  calls.length = 0;
  await runWorkersAI({ AI: ai }, "@cf/test", { a: 1 });
  assert.deepEqual(calls, [["@cf/test", { a: 1 }]]);
});

test("aiGatewayEndpoint routes through Cloudflare AI Gateway only when ID, account ID, and token are configured", () => {
  const direct = "https://integrate.api.nvidia.com/v1/chat/completions";
  assert.deepEqual(aiGatewayEndpoint({}, "custom-nvidia-nim/v1/chat/completions", direct), {
    url: direct, headers: {}, viaGateway: false,
  });
  assert.deepEqual(aiGatewayEndpoint({ AI_GATEWAY_ID: "tab-audio", AI_GATEWAY_ACCOUNT_ID: "acct" }, "custom-nvidia-nim/v1/chat/completions", direct), {
    url: direct, headers: {}, viaGateway: false,
  });

  const routed = aiGatewayEndpoint(gatewayEnv, "custom-nvidia-nim/v1/chat/completions", direct, {
    cacheTtl: 120, metadata: { surface: "video-editor-ai" },
  });
  assert.equal(routed.viaGateway, true);
  assert.equal(routed.url, "https://gateway.ai.cloudflare.com/v1/9174824ca8823e7be0176079b0ea4221/tab-audio/custom-nvidia-nim/v1/chat/completions");
  assert.deepEqual(routed.headers, {
    "cf-aig-authorization": "Bearer fixture-aig-token",
    "cf-aig-max-attempts": "2",
    "cf-aig-retry-delay": "1000",
    "cf-aig-backoff": "exponential",
    "cf-aig-cache-ttl": "120",
    "cf-aig-metadata": JSON.stringify({ surface: "video-editor-ai" }),
  });
});

test("editorAIBackends routes NIM, xKiro, SiliconFlow, Vaaya, and Workers AI through AI Gateway with full fallback", async () => {
  const input = editorAIInput({ messages: [{ role: "user", content: "Hello" }], tools: [] });
  const fetched = [];
  const workerCalls = [];
  const env = {
    ...gatewayEnv,
    NVIDIA_API_KEY: "fixture-nim-key",
    XKIRO_API_KEY: "fixture-xkiro-key",
    SILICONFLOW_API_KEY: "fixture-sf-key",
    VAAYA_API_KEY: "fixture-vaaya-key",
    AI: { run: async (...args) => { workerCalls.push(args); return { response: "Workers AI via gateway" }; } },
  };
  const backends = editorAIBackends(env, {
    fetcher: async (url, init) => {
      fetched.push({ url, headers: init.headers, model: JSON.parse(init.body).model });
      return new Response(null, { status: 503 });
    },
  });
  const reply = await completeEditorTurn(backends, input);
  assert.equal(reply.choices[0].message.content, "Workers AI via gateway");
  assert.equal(fetched.length, 8);
  assert.equal(fetched[0].url, "https://gateway.ai.cloudflare.com/v1/9174824ca8823e7be0176079b0ea4221/tab-audio/custom-nvidia-nim/v1/chat/completions");
  assert.equal(fetched[0].headers["cf-aig-authorization"], "Bearer fixture-aig-token");
  assert.equal(fetched[0].headers["cf-aig-max-attempts"], "2");
  assert.equal(fetched[0].headers.Authorization, "Bearer fixture-nim-key");
  assert.equal(fetched[2].url, "https://gateway.ai.cloudflare.com/v1/9174824ca8823e7be0176079b0ea4221/tab-audio/custom-xkiro/v1/chat/completions");
  assert.equal(fetched[2].headers["cf-aig-authorization"], "Bearer fixture-aig-token");
  assert.equal(fetched[2].headers.Authorization, "Bearer fixture-xkiro-key");
  assert.deepEqual([fetched[2].model, fetched[3].model, fetched[4].model], [
    "cohere/command-a-plus", "subquadratic/subq-savant-1.4:free", "qwen/qwen3.8-max:free",
  ]);
  assert.deepEqual(backends.filter(b => b.provider === "xkiro").map(b => b.vision), [true, true, true]);
  assert.equal(fetched[5].url, "https://gateway.ai.cloudflare.com/v1/9174824ca8823e7be0176079b0ea4221/tab-audio/custom-siliconflow/v1/chat/completions");
  assert.equal(fetched[5].headers["cf-aig-authorization"], "Bearer fixture-aig-token");
  assert.equal(fetched[5].headers.Authorization, "Bearer fixture-sf-key");
  assert.deepEqual([fetched[5].model, fetched[6].model], ["Qwen/Qwen3-VL-8B-Thinking", "THUDM/GLM-4-9B-0414"]);
  assert.deepEqual(backends.filter(b => b.provider === "siliconflow").map(b => b.vision), [true, false]);
  assert.equal(fetched[7].url, "https://gateway.ai.cloudflare.com/v1/9174824ca8823e7be0176079b0ea4221/tab-audio/custom-vaaya/api/llm/v1/chat/completions");
  assert.equal(fetched[7].headers["cf-aig-authorization"], "Bearer fixture-aig-token");
  assert.equal(fetched[7].headers.Authorization, "Bearer fixture-vaaya-key");
  assert.deepEqual(workerCalls, [[
    "@cf/openai/gpt-oss-120b",
    input,
    { gateway: { id: "tab-audio", metadata: { surface: "video-editor-ai" } } },
  ]]);
});

test("campusSpeechProvider routes ElevenLabs and Workers AI TTS through AI Gateway", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, headers: init.headers });
    return new Response("ID3", { headers: { "Content-Type": "audio/mpeg" } });
  });
  const provider = campusSpeechProvider({
    ...gatewayEnv,
    ELEVENLABS_API_KEY: "fixture-el-key",
    CAMPUS_TTS_LIMIT: { limit: async () => ({ success: true }) },
  });
  const stream = await provider.speak("等值分數。");
  assert.equal(await new Response(stream).text(), "ID3");
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/gateway\.ai\.cloudflare\.com\/v1\/9174824ca8823e7be0176079b0ea4221\/tab-audio\/elevenlabs\/v1\/text-to-speech\//);
  assert.equal(calls[0].headers["cf-aig-authorization"], "Bearer fixture-aig-token");
  assert.equal(calls[0].headers["cf-aig-cache-ttl"], "86400");
  assert.equal(calls[0].headers["xi-api-key"], "fixture-el-key");

  const aiCalls = [];
  const workersProvider = campusSpeechProvider({
    ...gatewayEnv,
    CAMPUS_TTS_MODEL: "@cf/example/tts",
    CAMPUS_TTS_LIMIT: { limit: async () => ({ success: true }) },
    AI: { run: async (...args) => { aiCalls.push(args); return { audio: "SUQz" }; } },
  });
  await workersProvider.speak("等值分數。");
  assert.deepEqual(aiCalls, [[
    "@cf/example/tts",
    { prompt: "等值分數。", lang: "zh" },
    { gateway: { id: "tab-audio", metadata: { surface: "campus-tts" } } },
  ]]);
});

test("transcribeWav skips AI Gateway for ReadableStream inputs and uses it for buffered bytes", async () => {
  const aiCalls = [];
  const env = { ...gatewayEnv, AI: { run: async (...args) => { aiCalls.push(args); return { text: "ok" }; } } };
  const stream = new Blob([new Uint8Array([1, 2, 3, 4])]).stream();
  await transcribeWav(env, stream, { language: "en" });
  const wav = new Uint8Array([1, 2, 3, 4]);
  await transcribeWav(env, wav, { language: "en" });
  assert.deepEqual(aiCalls, [
    [
      "@cf/openai/whisper-large-v3-turbo",
      { audio: { body: stream, contentType: "audio/wav" }, language: "en" },
    ],
    [
      "@cf/openai/whisper-large-v3-turbo",
      { audio: { body: wav, contentType: "audio/wav" }, language: "en" },
      { gateway: { id: "tab-audio", skipCache: true, metadata: { surface: "whisper" } } },
    ],
  ]);
});

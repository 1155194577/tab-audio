import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import worker from "../worker/index.js";
import { buildOpenCodeConfig, buildOpenCodeSetupScript, handleOpenAIV1 } from "../worker/openai-v1.js";

const validKey = `ta_${"a".repeat(64)}`;
const gatewayEnv = {
  AI_GATEWAY_ID: "tab-audio",
  AI_GATEWAY_ACCOUNT_ID: "9174824ca8823e7be0176079b0ea4221",
  AI_GATEWAY_TOKEN: "fixture-aig-token",
  NVIDIA_API_KEY: "fixture-nim-key",
  XKIRO_API_KEY: "fixture-xkiro-key",
  SILICONFLOW_API_KEY: "fixture-sf-key",
  VAAYA_API_KEY: "fixture-vaaya-key",
};

async function sha256Hex(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}

async function mockDb(key = validKey, { used = 0, limit = 50, plan = "Free", writeEditLog } = {}) {
  const validDigest = await sha256Hex(key);
  let currentUsed = used;
  const createdAt = new Date().toISOString();
  const db = {
    get used() { return currentUsed; },
    events: [],
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM mcp_keys JOIN accounts") && args[0] === validDigest) {
                return { subject: "user-123", created_at: createdAt, plan, used: currentUsed, cycle: 0 };
              }
              if (sql.includes("UPDATE accounts SET used = CASE")) {
                const count = args[4];
                if (currentUsed + count > limit) return null;
                currentUsed += count;
                return { subject: "user-123", created_at: createdAt, plan, used: currentUsed, cycle: args[0] };
              }
              return null;
            },
            async run() {
              if (sql.includes("INSERT INTO edit_log")) {
                await writeEditLog?.();
                const [owner, id, surface, kind, flowId, contextId, at, data] = args;
                db.events.push({ owner, id, surface, kind, flowId, contextId, at, data: JSON.parse(data) });
              }
              if (sql.includes("UPDATE accounts SET used = MAX(0, used - ?)")) {
                currentUsed = Math.max(0, currentUsed - args[0]);
              }
              return { success: true };
            },
          };
        },
      };
    },
  };
  return db;
}

async function readBody(request, maxBytes) {
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.byteLength <= maxBytes ? bytes : null;
}

test("/v1 endpoints require a valid Tab Audio API key except opencode-setup.sh", async () => {
  const env = { ...gatewayEnv, DB: await mockDb() };

  const unauthModels = await worker.fetch(new Request("https://tab-audio.example/v1/models"), env);
  assert.equal(unauthModels.status, 401);
  const err = await unauthModels.json();
  assert.equal(err.error.type, "authentication_error");
  assert.equal(err.error.code, "invalid_api_key");

  const badKey = await worker.fetch(new Request("https://tab-audio.example/v1/opencode.json", {
    headers: { Authorization: `Bearer ta_${"b".repeat(64)}` },
  }), env);
  assert.equal(badKey.status, 401);

  const setup = await worker.fetch(new Request("https://tab-audio.example/v1/opencode-setup.sh"), env);
  assert.equal(setup.status, 200);
  assert.match(setup.headers.get("Content-Type"), /^text\/x-shellscript/);
  const script = await setup.text();
  assert.match(script, /ORIGIN='https:\/\/tab-audio\.example'/);
});

test("GET /v1/models and /v1/models/:id list auto and all configured gateway models", async () => {
  const env = { ...gatewayEnv, DB: await mockDb(), AI: { run: async () => ({ response: "ok" }) } };
  const headers = { Authorization: `Bearer ${validKey}` };

  const listRes = await worker.fetch(new Request("https://tab-audio.example/v1/models", { headers }), env);
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  assert.equal(list.object, "list");
  assert.deepEqual(list.data.map(m => m.id), [
    "auto",
    "thinkingmachines/inkling-2-mini",
    "nvidia/nemotron-3.5-super-vl-120b-a12b",
    "cohere/command-a-plus",
    "subquadratic/subq-savant-1.4:free",
    "qwen/qwen3.8-max:free",
    "Qwen/Qwen3-VL-8B-Thinking",
    "THUDM/GLM-4-9B-0414",
    "vaaya/free",
    "@cf/openai/gpt-oss-120b",
  ]);
  assert.equal(list.data[0].owned_by, "tab-audio");
  assert.equal(list.data[1].owned_by, "nvidia-nim");
  assert.equal(list.data[1].context_length, 1_048_576);

  const oneRes = await worker.fetch(new Request("https://tab-audio.example/v1/models/qwen%2Fqwen3.8-max%3Afree", { headers }), env);
  assert.equal(oneRes.status, 200);
  const one = await oneRes.json();
  assert.equal(one.id, "qwen/qwen3.8-max:free");
  assert.equal(one.vision, true);

  const missing = await worker.fetch(new Request("https://tab-audio.example/v1/models/unknown-model", { headers }), env);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "model_not_found");
});

test("POST /v1/chat/completions routes explicit model through AI Gateway with tool calls and developer role mapping", async () => {
  const fetched = [];
  const env = { ...gatewayEnv, DB: await mockDb() };
  const req = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "tab-audio/thinkingmachines/inkling-2-mini",
      messages: [
        { role: "developer", content: "You are a coding assistant." },
        { role: "user", content: "List files" },
      ],
      tools: [{
        type: "function",
        function: { name: "list_files", description: "List files", parameters: { type: "object", properties: {} } },
      }],
      tool_choice: "auto",
      max_completion_tokens: 2048,
      temperature: 0.2,
    }),
  });
  const res = await handleOpenAIV1(req, env, new URL(req.url), readBody, {
    fetcher: async (url, init) => {
      fetched.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return Response.json({
        id: "chatcmpl-nim-1",
        object: "chat.completion",
        created: 1735689600,
        model: "thinkingmachines/inkling-2-mini",
        choices: [{
          index: 0,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "call_1", type: "function", function: { name: "list_files", arguments: "{}" } }],
          },
          finish_reason: "tool_calls",
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Tab-Audio-Provider"), "nvidia-nim");
  assert.equal(res.headers.get("X-Tab-Audio-Model"), "thinkingmachines/inkling-2-mini");
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0].url, "https://gateway.ai.cloudflare.com/v1/9174824ca8823e7be0176079b0ea4221/tab-audio/custom-nvidia-nim/v1/chat/completions");
  assert.equal(fetched[0].headers["cf-aig-authorization"], "Bearer fixture-aig-token");
  assert.equal(fetched[0].headers.Authorization, "Bearer fixture-nim-key");
  assert.equal(fetched[0].body.model, "thinkingmachines/inkling-2-mini");
  assert.equal(fetched[0].body.messages[0].role, "system");
  assert.equal(fetched[0].body.max_tokens, 2048);
  assert.equal(fetched[0].body.temperature, 0.2);
  assert.equal(fetched[0].body.tool_choice, "auto");

  const body = await res.json();
  assert.equal(body.choices[0].finish_reason, "tool_calls");
  assert.equal(body.choices[0].message.tool_calls[0].function.name, "list_files");
});

test("POST /v1/chat/completions passes through upstream SSE streams when stream=true", async () => {
  const env = { ...gatewayEnv, DB: await mockDb() };
  const ssePayload = [
    'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":"Hi"},"finish_reason":null}]}\n\n',
    'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
    "data: [DONE]\n\n",
  ].join("");
  const req = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "qwen/qwen3.8-max:free", stream: true, messages: [{ role: "user", content: "Hi" }] }),
  });
  const res = await handleOpenAIV1(req, env, new URL(req.url), readBody, {
    fetcher: async () => new Response(ssePayload, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Type"), /^text\/event-stream/);
  assert.equal(res.headers.get("X-Tab-Audio-Provider"), "xkiro");
  assert.equal(await res.text(), ssePayload);
});

test("POST /v1/chat/completions auto mode falls back across providers to Workers AI and synthesizes SSE", async () => {
  const attempted = [];
  const workerCalls = [];
  const env = {
    ...gatewayEnv,
    DB: await mockDb(),
    AI: {
      run: async (...args) => {
        workerCalls.push(args);
        return { response: "Fallback answer", usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } };
      },
    },
  };
  const req = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "auto",
      stream: true,
      messages: [{ role: "user", content: "Hello" }],
    }),
  });
  const res = await handleOpenAIV1(req, env, new URL(req.url), readBody, {
    fetcher: async (_url, init) => {
      attempted.push(JSON.parse(init.body).model);
      return new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 });
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Tab-Audio-Provider"), "workers-ai");
  assert.equal(attempted.length, 8);
  assert.equal(workerCalls.length, 1);
  assert.equal(workerCalls[0][0], "@cf/openai/gpt-oss-120b");
  const [logged] = env.DB.events;
  assert.equal(env.DB.events.length, 1);
  assert.equal(logged.owner, "account:user-123");
  assert.equal(logged.surface, "openai-v1");
  assert.equal(logged.kind, "output");
  assert.equal(logged.data.source, "openai-v1");
  assert.equal(logged.data.status, 200);
  assert.equal(logged.data.requestedModel, "auto");
  assert.equal(logged.data.model, "@cf/openai/gpt-oss-120b");
  assert.equal(logged.data.provider, "workers-ai");
  assert.deepEqual(logged.data.attempts.map(({ model }) => model), attempted);
  assert.ok(logged.data.attempts.every(attempt => attempt.status === 429 && attempt.upstreamStatus === 429
    && attempt.error.endsWith("rate limited") && attempt.provider));
  const text = await res.text();
  assert.match(text, /"content":"Fallback answer"/);
  assert.match(text, /data: \[DONE\]/);
});

test("POST /v1/chat/completions auto mode prioritizes vision models for image messages", async () => {
  const attempted = [];
  const env = { ...gatewayEnv, DB: await mockDb() };
  const req = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "auto",
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "What is this?" },
          { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
        ],
      }],
    }),
  });
  const res = await handleOpenAIV1(req, env, new URL(req.url), readBody, {
    fetcher: async (_url, init) => {
      const payload = JSON.parse(init.body);
      attempted.push(payload.model);
      return Response.json({
        choices: [{ index: 0, message: { role: "assistant", content: "A tiny PNG" }, finish_reason: "stop" }],
      });
    },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(attempted, ["nvidia/nemotron-3.5-super-vl-120b-a12b"]);
});

test("GET /v1/opencode.json returns valid OpenCode provider config without echoing the API key", async () => {
  const env = { ...gatewayEnv, DB: await mockDb(), AI: { run: async () => ({}) } };
  const res = await worker.fetch(new Request("https://tab-audio.example/v1/opencode.json", {
    headers: { Authorization: `Bearer ${validKey}` },
  }), env);
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.ok(!raw.includes(validKey), "opencode.json must never echo the caller's API key");
  const cfg = JSON.parse(raw);
  assert.equal(cfg.$schema, "https://opencode.ai/config.json");
  assert.equal(cfg.model, "tab-audio/auto");
  assert.equal(cfg.provider["tab-audio"].npm, "@ai-sdk/openai-compatible");
  assert.equal(cfg.provider["tab-audio"].options.baseURL, "https://tab-audio.example/v1");
  assert.equal(cfg.provider["tab-audio"].options.apiKey, "{env:TAB_AUDIO_API_KEY}");
  assert.equal(cfg.provider["tab-audio"].models["thinkingmachines/inkling-2-mini"].limit.context, 1_048_576);
  assert.equal(cfg.provider["tab-audio"].models["nvidia/nemotron-3.5-super-vl-120b-a12b"].attachment, true);
  assert.deepEqual(cfg.provider["tab-audio"].models["nvidia/nemotron-3.5-super-vl-120b-a12b"].modalities.input, ["text", "image"]);
});

test("opencode-setup.sh merges provider into XDG_CONFIG_HOME/opencode/opencode.json with mode 0600", async () => {
  const config = buildOpenCodeConfig("http://127.0.0.1", [
    { id: "thinkingmachines/inkling-2-mini", name: "Inkling 2 Mini (NIM)", contextTokens: 1_048_576, outputTokens: 8192, vision: false },
  ]);
  let receivedAuth = null;
  const server = http.createServer((req, res) => {
    if (req.url === "/v1/opencode.json") {
      receivedAuth = req.headers.authorization;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(config));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  const xdg = mkdtempSync(join(tmpdir(), "opencode-test-"));
  const runSh = (args, env, stdin = null) => new Promise((resolve, reject) => {
    const child = spawn("sh", args, { env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => resolve({ status: code, stdout, stderr }));
    if (stdin !== null) child.stdin.end(stdin);
    else child.stdin.end();
  });
  try {
    const script = buildOpenCodeSetupScript(origin);

    // 1. Fresh install
    const fresh = await runSh(["-c", script], { ...process.env, XDG_CONFIG_HOME: xdg, TAB_AUDIO_API_KEY: validKey });
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.equal(receivedAuth, `Bearer ${validKey}`);
    const outPath = join(xdg, "opencode", "opencode.json");
    const saved = JSON.parse(readFileSync(outPath, "utf8"));
    assert.equal(saved.provider["tab-audio"].options.apiKey, validKey);
    assert.equal(saved.model, "tab-audio/auto");
    assert.equal(statSync(outPath).mode & 0o777, 0o600);

    // 2. Rejects passing key as a CLI argument
    const cliArg = await runSh(["-s", "--", validKey], { ...process.env, XDG_CONFIG_HOME: xdg, TAB_AUDIO_API_KEY: "" }, script);
    assert.notEqual(cliArg.status, 0);
    assert.match(cliArg.stderr, /command-line argument/);

    // 3. Parses JSONC (comments + trailing commas), preserves existing providers/customizations, and supports --env
    const jsonc = `{
      // Existing comment
      "$schema": "https://opencode.ai/config.json",
      "model": "other/custom",
      "instructions": ["keep ,} and ,] intact",],
      "provider": {
        "other": { "npm": "@ai-sdk/openai-compatible", "name": "Other ,}", },
        "tab-audio": {
          /* custom timeout + model override */
          "options": { "timeout": 90000, },
          "models": {
            "custom/local": { "name": "My Custom", },
          },
        },
      },
    }`;
    writeFileSync(outPath, jsonc);

    const merged = await runSh(["-s", "--", "--env"], { ...process.env, XDG_CONFIG_HOME: xdg, TAB_AUDIO_API_KEY: validKey }, script);
    assert.equal(merged.status, 0, merged.stderr);
    const saved2 = JSON.parse(readFileSync(outPath, "utf8"));
    assert.equal(saved2.provider.other.name, "Other ,}");
    assert.deepEqual(saved2.instructions, ["keep ,} and ,] intact"]);
    assert.equal(saved2.model, "other/custom");
    assert.equal(saved2.provider["tab-audio"].options.timeout, 90000);
    assert.equal(saved2.provider["tab-audio"].options.apiKey, "{env:TAB_AUDIO_API_KEY}");
    assert.equal(saved2.provider["tab-audio"].models["custom/local"].name, "My Custom");
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    rmSync(xdg, { recursive: true, force: true });
  }
});

test("POST /v1/chat/completions enforces monthly quota and refunds failed upstream turns", async () => {
  const exhaustedDb = await mockDb(validKey, { used: 50, limit: 50 });
  const exhaustedReq = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "vaaya/free", messages: [{ role: "user", content: "Hi" }] }),
  });
  const exhaustedRes = await handleOpenAIV1(exhaustedReq, { ...gatewayEnv, DB: exhaustedDb }, new URL(exhaustedReq.url), readBody);
  assert.equal(exhaustedRes.status, 429);
  assert.equal((await exhaustedRes.json()).error.code, "rate_limit_exceeded");
  assert.deepEqual(exhaustedDb.events, []);

  const refundDb = await mockDb(validKey, { used: 2, limit: 50 });
  const failReq = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "vaaya/free", messages: [{ role: "user", content: "Hi" }] }),
  });
  const failRes = await handleOpenAIV1(failReq, { ...gatewayEnv, DB: refundDb }, new URL(failReq.url), readBody, {
    fetcher: async () => new Response(JSON.stringify({ error: { message: "upstream down" } }), { status: 503 }),
  });
  assert.equal(failRes.status, 503);
  assert.equal(refundDb.used, 2);
  const [logged] = refundDb.events;
  assert.equal(logged.kind, "rejection");
  assert.equal(logged.data.status, 503);
  assert.equal(logged.data.error, "Vaaya: upstream down");
  assert.deepEqual(logged.data.attempts, [{
    provider: "vaaya", model: "vaaya/free", status: 503, upstreamStatus: 503, error: "Vaaya: upstream down",
  }]);
});

test("OpenAI v1 skips local 4xx logs but logs upstream 4xx failures", async () => {
  const DB = await mockDb();
  const env = { ...gatewayEnv, DB };
  const send = (model) => {
    const req = new Request("https://tab-audio.example/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Hi" }] }),
    });
    return handleOpenAIV1(req, env, new URL(req.url), readBody, {
      fetcher: async () => Response.json({ error: { message: "Unsupported parameter" } }, { status: 400 }),
    });
  };
  assert.equal((await send("unknown-model")).status, 404);
  assert.deepEqual(DB.events, []);
  assert.equal((await send("vaaya/free")).status, 400);
  assert.equal(DB.events.length, 1);
  assert.deepEqual(DB.events[0].data.attempts, [{
    provider: "vaaya", model: "vaaya/free", status: 400, upstreamStatus: 400, error: "Vaaya: Unsupported parameter",
  }]);
});

test("OpenAI v1 defers the 503 configuration log with the worker context", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const DB = await mockDb(validKey, { writeEditLog: () => promise });
  const req = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "Hi" }] }),
  });
  const pending = [];
  const response = await worker.fetch(req, { DB }, { waitUntil: work => pending.push(work) });
  assert.equal(response.status, 503);
  assert.equal(pending.length, 1);
  assert.deepEqual(DB.events, []);
  resolve();
  await pending[0];
  assert.equal(DB.events[0].data.status, 503);
  assert.equal(DB.events[0].data.error, "No AI Gateway models are configured");
  assert.deepEqual(DB.events[0].data.attempts, []);
});

test("OpenAI v1 logs uncategorized authentication 503s when D1 can still write", async () => {
  const DB = await mockDb();
  const prepare = DB.prepare;
  DB.prepare = sql => {
    if (sql.includes("FROM mcp_keys JOIN accounts")) throw new Error(validKey);
    return prepare(sql);
  };
  const req = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST", headers: { Authorization: `Bearer ${validKey}` },
  });
  const response = await worker.fetch(req, { DB });
  assert.equal(response.status, 503);
  assert.equal(DB.events[0].owner, "system:openai-v1");
  assert.equal(DB.events[0].data.status, 503);
  assert.equal(DB.events[0].data.stage, "authentication");
  assert.equal(DB.events[0].data.error, "Account service unavailable");
});

test("OpenAI v1 logs provider reasons without storing credentials or request content", async () => {
  const DB = await mockDb();
  const prompt = "A private prompt";
  const req = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "vaaya/free", messages: [{ role: "user", content: prompt }] }),
  });
  const upstream = `out of capacity: ${validKey} ${gatewayEnv.VAAYA_API_KEY} ${gatewayEnv.AI_GATEWAY_TOKEN}, Bearer other-bearer; Bearer "quoted-bearer"; api_key="other-api-key", https://example.com/?token=other-url-token`;
  const response = await handleOpenAIV1(req, { ...gatewayEnv, DB }, new URL(req.url), readBody, {
    fetcher: async () => Response.json({ error: { message: upstream } }, { status: 503 }),
  });
  assert.equal(response.status, 503);
  const log = JSON.stringify(DB.events);
  for (const secret of [prompt, validKey, gatewayEnv.VAAYA_API_KEY, gatewayEnv.AI_GATEWAY_TOKEN,
    "other-bearer", "quoted-bearer", "other-api-key", "other-url-token"]) assert.ok(!log.includes(secret));
  assert.match(DB.events[0].data.attempts[0].error, /out of capacity/);
});

test("OpenAI v1 returns the same response if the edit-log write fails", async () => {
  const DB = await mockDb(validKey, { writeEditLog: () => { throw new Error("D1 insert failed"); } });
  const req = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "Hi" }] }),
  });
  const response = await worker.fetch(req, { DB });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.message, "No AI Gateway models are configured");
  assert.deepEqual(DB.events, []);
});

test("POST /v1/chat/completions falls back on context-length 400 in auto mode, preserves choices/logprobs, and respects Workers AI constraints", async () => {
  const attempted = [];
  const env = { ...gatewayEnv, DB: await mockDb() };
  const ctxReq = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "auto",
      n: 2,
      logprobs: true,
      messages: [{ role: "user", content: [{ type: "text", text: "big prompt" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }] }],
    }),
  });
  const ctxRes = await handleOpenAIV1(ctxReq, env, new URL(ctxReq.url), readBody, {
    fetcher: async (_url, init) => {
      const model = JSON.parse(init.body).model;
      attempted.push(model);
      if (attempted.length === 1) {
        return Response.json({ error: { message: "This model's maximum context length is 262144 tokens" } }, { status: 400 });
      }
      return Response.json({
        choices: [
          { index: 0, message: { role: "assistant", content: "First" }, logprobs: { content: [{ token: "First", logprob: -0.1 }] }, finish_reason: "stop" },
          { index: 1, message: { role: "assistant", content: "Second" }, logprobs: { content: [{ token: "Second", logprob: -0.2 }] }, finish_reason: "stop" },
        ],
      });
    },
  });
  assert.equal(ctxRes.status, 200);
  assert.deepEqual(attempted, ["nvidia/nemotron-3.5-super-vl-120b-a12b", "cohere/command-a-plus"]);
  const multi = await ctxRes.json();
  assert.equal(multi.choices.length, 2);
  assert.equal(multi.choices[1].message.content, "Second");
  assert.equal(multi.choices[0].logprobs.content[0].logprob, -0.1);

  const aiCalls = [];
  const waiEnv = { DB: await mockDb(), AI: { run: async (...args) => { aiCalls.push(args); return { response: '{"ok":true}' }; } } };
  const waiReq = new Request("https://tab-audio.example/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${validKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "@cf/openai/gpt-oss-120b",
      messages: [{ role: "user", content: "Return JSON" }],
      tools: [{ type: "function", function: { name: "noop", description: "noop", parameters: { type: "object" } } }],
      tool_choice: "none",
      response_format: { type: "json_object" },
    }),
  });
  const waiRes = await handleOpenAIV1(waiReq, waiEnv, new URL(waiReq.url), readBody);
  assert.equal(waiRes.status, 200);
  assert.equal(aiCalls[0][1].tools, undefined);
  assert.deepEqual(aiCalls[0][1].response_format, { type: "json_object" });
});

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { billingReturnURL, checkout, updateSubscription, verifySignature } from "../worker/billing.js";
import { clientID, issuer } from "../worker/auth.js";
import worker from "../worker/index.js";
import { describeUsage, usageCycle } from "../worker/usage.js";
import { editorAISystem } from "../worker/video-editor-ai.js";
import { editorAIRequestLimit } from "./video-editor-ai.js";

test("Jev scoring reports missing configuration and does not proxy unauthenticated audio", async () => {
  const request = () => new Request("https://app.test/api/score", {
    method: "POST", headers: { "Content-Type": "audio/wav" }, body: new Uint8Array([1]),
  });
  const unavailable = await worker.fetch(request(), {});
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: "Jev scoring is not configured." });
  assert.equal((await worker.fetch(request(), { JEV_SCORER_URL: "https://scorer.test/score" })).status, 401);
});

test("monthly reset clamps to the end of short months without drifting", () => {
  const anchor = "2025-01-31T10:00:00.000Z";
  assert.deepEqual(usageCycle(anchor, new Date("2025-02-28T09:59:59Z")), {
    cycle: 0, resets_at: "2025-02-28T10:00:00.000Z",
  });
  const account = { created_at: anchor, cycle: 0, used: 49, plan: "Free" };
  const now = new Date("2025-02-28T10:00:00Z");
  assert.deepEqual(describeUsage(account, now, false), {
    plan: "Free", used: 0, limit: 50, percent: 0, resets_at: "2025-03-31T10:00:00.000Z",
    billing_enabled: false, can_manage_billing: false,
  });
  const pro = describeUsage({ ...account, cycle: 1, used: 200, plan: "Pro", stripe_customer: "cus_test" }, now, true);
  assert.equal(pro.percent, 20);
  assert.equal(pro.limit, 1000);
  assert.equal(pro.can_manage_billing, true);
});

test("Stripe signature requires the raw body, a matching v1 digest and a fresh timestamp", async () => {
  const timestamp = 1_800_000_000;
  const secret = "test-only-signing-key";
  const encode = value => new TextEncoder().encode(value).buffer;
  const payload = '{"name":"測試"}';
  const digest = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  const signature = `t=${timestamp},v1=${"0".repeat(64)},v1=${digest}`;
  const now = timestamp * 1000;
  assert.equal(await verifySignature(encode(payload), signature, secret, now), true);
  assert.equal(await verifySignature(encode(payload + " "), signature, secret, now), false);
  assert.equal(await verifySignature(encode(payload), signature, secret, now + 301_000), false);
  assert.equal(await verifySignature(encode(payload), signature, secret, now - 301_000), false);
  assert.equal(await verifySignature(encode(payload), null, secret, now), false);
});

test("the root path serves the landing page, except for auth and billing returns", async () => {
  const seen = [];
  const env = {
    ASSETS: {
      fetch: async request => {
        seen.push([request.method, request.url, request.headers.get("If-None-Match")]);
        return new Response("asset");
      },
    },
  };
  const response = await worker.fetch(new Request("https://app.test/"), env);
  assert.equal(await response.text(), "asset");
  await worker.fetch(new Request("https://app.test/", {
    method: "HEAD", headers: { "If-None-Match": '"landing"' },
  }), env);
  for (const query of ["?code=a&state=b", "?error=access_denied", "?billing=success"]) {
    await worker.fetch(new Request("https://app.test/" + query), env);
  }
  assert.deepEqual(seen, [
    ["GET", "https://app.test/landing.html", null],
    ["HEAD", "https://app.test/landing.html", '"landing"'],
    ["GET", "https://app.test/?code=a&state=b", null],
    ["GET", "https://app.test/?error=access_denied", null],
    ["GET", "https://app.test/?billing=success", null],
  ]);
});

test("account and billing routes reject unauthenticated requests; unconfigured webhook returns 503", async () => {
  for (const [path, method] of [["/api/usage", "GET"], ["/api/usage/increment", "POST"], ["/api/plan", "POST"], ["/api/video-editor-ai/chat/completions", "POST"], ["/api/billing/checkout", "POST"], ["/api/billing/portal", "POST"]]) {
    const result = await worker.fetch(new Request("https://app.test" + path, { method }), {});
    assert.equal(result.status, 401);
  }
  const result = await worker.fetch(new Request("https://app.test/api/stripe/webhook", { method: "POST" }), {});
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { error: "Billing not configured" });
});

test("AI planner and Jev scorer share monthly quota, and the planner only returns scoped cuts", async t => {
  const { privateKey, publicKey } = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: "SHA-256",
  }, true, ["sign", "verify"]);
  const jwk = { ...await crypto.subtle.exportKey("jwk", publicKey), kid: "test" };
  const encode = object => Buffer.from(JSON.stringify(object)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const jwt = `${encode({ alg: "RS256", kid: jwk.kid })}.${encode({ iss: issuer, aud: clientID, sub: "user", iat: now, exp: now + 60 })}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, Buffer.from(jwt));
  const jev = { probs: [0, 0, 0.25, 0.75, 0], expected: 2.75, rating: 3.75 };
  let scoreRedirect = false;
  const scoreUsage = [];
  const primaryNim = "thinkingmachines/inkling-2-mini";
  const secondaryNim = "nvidia/nemotron-3.5-super-vl-120b-a12b";
  const nimCalls = [];
  let nimStatus = 200;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, jwks_uri: `${issuer}/keys` });
    if (String(url) === `${issuer}/keys`) return Response.json({ keys: [jwk] });
    if (url === "https://integrate.api.nvidia.com/v1/chat/completions") {
      const { model } = JSON.parse(options.body);
      nimCalls.push(model);
      if (nimStatus !== 200) return new Response(null, { status: nimStatus });
      return Response.json({ choices: [{ message: { content: "NIM reply" } }] });
    }
    if (url.startsWith("https://scorer.test/score")) {
      const question = new URL(url).searchParams.get("question");
      scoreUsage.push([account.used, question]);
      assert.equal(options.redirect, "manual");
      assert.equal(options.headers.Authorization, "Bearer scorer-token");
      assert.equal(options.headers["X-Authgear-ID-Token"], undefined);
      const bytes = options.body instanceof Blob ? new Uint8Array(await options.body.arrayBuffer()) : options.body;
      assert.deepEqual([...bytes], [1, 2, 3]);
      if (scoreRedirect) return Response.redirect("https://elsewhere.test/score", 307);
      return Response.json(jev);
    }
    assert.equal(url, `${issuer}/oauth2/userinfo`);
    return Response.json({ sub: "user" });
  });
  const input = { goal: "Cut the filler", words: [
    { id: 12, text: "um", start: 0, end: 0.2 },
    { id: 13, text: "hello", start: 0.4, end: 0.7 },
  ] };
  const edit = { first_word: 12, last_word: 12, reason: "Filler" };
  let output = JSON.stringify({ edits: [edit] });
  let calls = 0;
  const account = { subject: "user", created_at: new Date().toISOString(), cycle: 0, used: 46, plan: "Free" };
  const env = {
    AI: { run: async (model, options) => {
      assert.equal(model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
      assert.deepEqual(JSON.parse(options.messages[1].content), input);
      assert.equal(options.response_format.type, "json_schema");
      assert.equal(account.used, 49 + calls++);
      return { response: output };
    } },
    DB: { prepare: sql => ({ bind: (...args) => ({
      first: async () => {
        if (sql.startsWith("SELECT")) return { ...account };
        assert.deepEqual(args.slice(0, 4), [0, "user", 1000, 50]);
        const count = args[4];
        if (account.used + count > 50) return null;
        account.used += count;
        return { ...account };
      },
      run: async () => {
        assert.match(sql, /^UPDATE accounts SET used = MAX/);
        assert.deepEqual(args, [2, account.subject, account.cycle]);
        account.used -= args[0];
      },
    }) }) },
  };
  const request = (body = input, padding = 0) => worker.fetch(new Request("https://app.test/api/plan", {
    method: "POST",
    headers: { Authorization: "Bearer access-token", "X-Authgear-ID-Token": `${jwt}.${Buffer.from(signature).toString("base64url")}` },
    body: JSON.stringify(body) + " ".repeat(padding),
  }), env);

  assert.equal((await request({ ...input, words: [] })).status, 400);
  assert.equal((await request(input, 128 * 1024)).status, 413);
  assert.equal(account.used, 46);
  const scoreRequest = (body = new Uint8Array([1, 2, 3])) => worker.fetch(new Request("https://app.test/api/score?question=Rate+this+clip", {
    method: "POST",
    headers: {
      Authorization: "Bearer access-token", "X-Authgear-ID-Token": `${jwt}.${Buffer.from(signature).toString("base64url")}`,
      ...(body instanceof FormData ? {} : { "Content-Type": "audio/wav" }),
    },
    body,
  }), { ...env, JEV_SCORER_URL: "https://scorer.test/score", JEV_SCORER_TOKEN: "scorer-token" });
  assert.equal((await scoreRequest(new Uint8Array())).status, 400);
  assert.equal(account.used, 46);
  const score = await scoreRequest();
  assert.equal(score.status, 200);
  assert.equal(score.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await score.json(), jev);
  scoreRedirect = true;
  const redirected = await scoreRequest();
  assert.equal(redirected.status, 502);
  assert.equal(redirected.headers.get("Location"), null);
  assert.deepEqual(await redirected.json(), { error: "Jev scorer unavailable." });
  const success = await request(input, 64 * 1024);
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { edits: [edit], usage: describeUsage(account, new Date(), false) });
  output = { edits: [{ ...edit, first_word: 11 }] };
  const invalid = await request();
  assert.equal(invalid.status, 502);
  assert.equal((await invalid.json()).usage.used, 50);
  const limited = await request();
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).used, 50);
  assert.equal(calls, 2);
  const scoreLimited = await scoreRequest();
  assert.equal(scoreLimited.status, 429);
  assert.deepEqual(await scoreLimited.json(), {
    ...describeUsage(account, new Date(), false),
    error: "Monthly allowance reached for planning and Jev scoring.",
  });
  assert.deepEqual(scoreUsage, [[47, "Rate this clip"], [48, "Rate this clip"]]);

  scoreRedirect = false;
  scoreUsage.length = 0;
  account.used = 48;
  const batch = new FormData();
  for (const field of ["take", "take", "join"]) {
    batch.append(field, new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" }), "clip.wav");
  }
  assert.equal((await scoreRequest(batch)).status, 429);
  assert.equal(account.used, 48);
  assert.deepEqual(scoreUsage, []);
  account.used = 47;
  const batchScore = await scoreRequest(batch);
  assert.equal(batchScore.status, 200);
  assert.deepEqual(await batchScore.json(), { scores: [jev, jev, jev] });
  assert.equal(account.used, 50);
  assert.deepEqual(scoreUsage.slice(0, 2), [[50, "Rate this clip"], [50, "Rate this clip"]]);
  assert.equal(scoreUsage[2][0], 50);
  assert.match(scoreUsage[2][1], /natural and continuous/);

  scoreRedirect = true;
  scoreUsage.length = 0;
  account.used = 47;
  const failedBatch = await scoreRequest(batch);
  assert.equal(failedBatch.status, 502);
  assert.deepEqual(await failedBatch.json(), { error: "Jev scorer unavailable." });
  assert.deepEqual(scoreUsage, [[50, "Rate this clip"]]);
  assert.equal(account.used, 48);

  const editorModel = "@cf/openai/gpt-oss-120b";
  const probe = { name: "report_ready", description: "Confirm readiness", parameters: { type: "object" } };
  const messages = [{ role: "user", content: "Check the timeline" }];
  const editorInput = { model: "ignored", messages, tools: [{ type: "function", function: probe }], stream: true, max_completion_tokens: 99999 };
  const editorCalls = [];
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL("../migrations/0004_edit_log.sql", import.meta.url), "utf8"));
  const writes = [];
  const ctx = { waitUntil: task => writes.push(task) };
  const writeGate = Promise.withResolvers();
  const editorDB = { prepare: sql => {
    if (sql.startsWith("UPDATE accounts SET used = MAX")) return { bind: (...params) => ({ run: async () => {
      assert.deepEqual(params, [1, account.subject, account.cycle]);
      account.used -= params[0];
    } }) };
    return sql.includes("edit_log") ? { bind: (...params) => ({
      run: async () => { await writeGate.promise; sqlite.prepare(sql).run(...params); },
      all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    }) } : env.DB.prepare(sql);
  } };
  const token = `${jwt}.${Buffer.from(signature).toString("base64url")}`;
  const editorAuth = { Authorization: "Bearer access-token", "X-Authgear-ID-Token": token };
  const modelUsage = { prompt_tokens: 30, completion_tokens: 3, total_tokens: 33 };
  const ai = { run: async (...args) => {
    editorCalls.push([account.used, ...args]);
    return editorCalls.length === 1 ? { tool_calls: [{ name: probe.name, arguments: { ok: true } }] } :
      { choices: [{ message: { content: "Ready", function_call: null, tool_calls: null }, finish_reason: "stop" }], usage: modelUsage };
  } };
  const editorRequest = (body = editorInput, padding = 0, headers = editorAuth, DB = editorDB, AI = ai, nimKey) => worker.fetch(
    new Request("https://app.test/api/video-editor-ai/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify(body) + " ".repeat(padding),
    }), { ...env, DB, AI, NVIDIA_API_KEY: nimKey }, ctx);
  assert.equal((await editorRequest(editorInput, 0, {})).status, 401);
  assert.equal(writes.length, 0);
  assert.equal((await editorRequest({ ...editorInput, messages: [{ role: "user", content: [] }] })).status, 400);
  const overBudget = await editorRequest(editorInput, editorAIRequestLimit);
  assert.equal(overBudget.status, 413);
  assert.deepEqual(await overBudget.json(), { error: "Editor AI request exceeds the model input budget" });
  assert.equal(account.used, 48);
  const reply = await editorRequest();
  assert.equal(reply.status, 200);
  const [choice] = (await reply.json()).choices;
  assert.equal(choice.finish_reason, "tool_calls");
  const call = choice.message.tool_calls[0];
  assert.ok(call.id);
  assert.deepEqual(call.function, { name: probe.name, arguments: '{"ok":true}' });
  const followUp = [...messages, choice.message, { role: "tool", tool_call_id: call.id, content: "Ready" }];
  const followUpReply = await editorRequest({ ...editorInput, messages: followUp });
  assert.equal(followUpReply.status, 200);
  assert.deepEqual((await followUpReply.json()).choices[0].message, { role: "assistant", content: "Ready" });
  assert.equal((await editorRequest()).status, 429);
  const system = { role: "system", content: editorAISystem };
  assert.deepEqual(editorCalls, [
    [49, editorModel, { messages: [system, ...messages], tools: [probe], max_tokens: 2048 }],
    [50, editorModel, { messages: [system, messages[0], { ...choice.message, content: "" }, followUp[2]], tools: [probe], max_tokens: 2048 }],
  ]);
  assert.equal(writes.length, 5);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM edit_log").get().count, 0);
  writeGate.resolve();
  await Promise.all(writes);

  const exportLog = async headers => {
    const response = await worker.fetch(new Request("https://app.test/api/edit-log.jsonl", { headers }), { DB: editorDB });
    assert.equal(response.status, 200);
    return (await response.text()).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  };
  const events = await exportLog(editorAuth);
  assert.deepEqual(events.map(event => event.data.status), [400, 413, 200, 200, 429]);
  assert.ok(events.every(event => event.surface === "video" && Number.isFinite(Date.parse(event.at)) &&
    event.data.source === "video-editor-ai" && event.data.provider === "workers-ai" &&
    event.data.model === editorModel && event.data.latencyMs >= 0));
  assert.equal(events[1].data.error, "Editor AI request exceeds the model input budget");
  assert.equal(events[2].data.prompt, "Check the timeline");
  assert.deepEqual(events[2].data.toolCalls, [call.function]);
  assert.deepEqual(events[3].data.toolResults, [followUp[2]]);
  assert.equal(events[3].data.reply, "Ready");
  assert.deepEqual(events[3].data.usage, modelUsage);
  assert.equal(events[4].data.error, "Monthly Tab Audio AI allowance reached");
  assert.deepEqual(await exportLog({ Authorization: `Bearer tv_${"a".repeat(64)}` }), []);

  account.used = 48;
  const privateDetails = "private upstream details: " + "🎞".repeat(3000);
  const modelFailure = { run: async () => { throw new Error(privateDetails); } };
  const longPrompt = "🎞".repeat(3000);
  const upstreamFailure = await editorRequest({ ...editorInput, messages: [{ role: "user", content: longPrompt }] },
    0, editorAuth, editorDB, modelFailure);
  assert.equal(upstreamFailure.status, 502);
  assert.deepEqual(await upstreamFailure.json(), { error: "Tab Audio AI could not complete this turn" });
  await writes.at(-1);
  const { data } = (await exportLog(editorAuth)).at(-1);
  assert.equal(data.error, "Tab Audio AI could not complete this turn");
  assert.match(data.prompt, / \[truncated\]$/);
  assert.ok(Buffer.byteLength(data.prompt) <= 8 * 1024 && !data.prompt.includes("\ufffd"));
  assert.match(data.upstreamError, /^private upstream details: .* \[truncated\]$/u);
  assert.ok(Buffer.byteLength(data.upstreamError) <= 8 * 1024 && !data.upstreamError.includes("\ufffd"));
  assert.equal(account.used, 49);

  const dailyError = "4006: you have used up your daily free allocation of 10,000 neurons";
  const dailyLimit = await editorRequest(editorInput, 0, editorAuth, editorDB,
    { run: async () => { throw new Error(dailyError); } });
  assert.equal(dailyLimit.status, 503);
  assert.deepEqual(await dailyLimit.json(), { error: "Tab Audio AI has reached its daily service limit. Try again after 00:00 UTC.", code: "daily_ai_capacity" });
  assert.equal(account.used, 49);
  await writes.at(-1);
  assert.equal((await exportLog(editorAuth)).at(-1).data.upstreamError, dailyError);

  const brokenLog = { prepare: sql => {
    if (sql.includes("edit_log")) throw new Error("D1 unavailable");
    return env.DB.prepare(sql);
  } };
  const warn = t.mock.method(console, "warn", () => {});
  assert.equal((await editorRequest(editorInput, 0, editorAuth, brokenLog)).status, 200);
  await writes.at(-1);
  assert.equal(warn.mock.callCount(), 1);

  account.used = 48;
  const nimRequest = () => editorRequest(editorInput, 0, editorAuth, editorDB, ai, "fixture-test-key");
  assert.equal((await nimRequest()).status, 200);
  await writes.at(-1);
  const primaryEvent = (await exportLog(editorAuth)).at(-1).data;
  assert.equal(primaryEvent.provider, "nvidia-nim");
  assert.equal(primaryEvent.model, primaryNim);
  assert.equal(primaryEvent.reply, "NIM reply");
  nimStatus = 503;
  assert.equal((await nimRequest()).status, 200);
  assert.deepEqual(nimCalls, [primaryNim, primaryNim, secondaryNim]);
  assert.equal(account.used, 50);
  await writes.at(-1);
  const fallbackEvent = (await exportLog(editorAuth)).at(-1).data;
  assert.equal(fallbackEvent.provider, "workers-ai");
  assert.equal(fallbackEvent.model, editorModel);
});

test("Stripe webhook rejects oversized declared and streamed bodies", async () => {
  const env = { STRIPE_SECRET_KEY: "test", STRIPE_PRICE_ID: "test", STRIPE_WEBHOOK_SECRET: "test" };
  const webhook = (body, headers) => worker.fetch(new Request("https://app.test/api/stripe/webhook", {
    method: "POST", body, headers, duplex: "half",
  }), env);
  assert.equal((await webhook("{}", { "Content-Length": "65537" })).status, 413);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(65536));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    },
  });
  assert.equal((await webhook(stream)).status, 413);
  const allowed = new Uint8Array(65536).fill(32);
  allowed.set(new TextEncoder().encode('{"type":"ignored.event"}'));
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", env.STRIPE_WEBHOOK_SECRET).update(`${timestamp}.`).update(allowed).digest("hex");
  assert.equal((await webhook(allowed, { "Stripe-Signature": `t=${timestamp},v1=${digest}` })).status, 200);
});

test("subscription webhooks use the live subscription, not the event snapshot", async t => {
  const writes = [];
  const env = {
    STRIPE_PRICE_ID: "price_pro",
    DB: { prepare: sql => ({ bind: (...args) => ({
      first: async () => ({ subject: "user" }),
      run: async () => writes.push(args),
    }) }) },
  };
  let liveStatus = "active";
  t.mock.method(globalThis, "fetch", async url => {
    if (url.startsWith("https://api.stripe.com/v1/subscriptions?")) return Response.json({ data: [] });
    assert.equal(url, "https://api.stripe.com/v1/subscriptions/sub_current");
    return Response.json({
      customer: "cus_current", status: liveStatus, items: { data: [{ price: { id: "price_pro" } }] },
    });
  });
  const event = (type, object) => ({ type, data: { object: { customer: "cus_current", ...object } } });
  await updateSubscription(env, event("checkout.session.completed", { mode: "subscription", subscription: "sub_current" }));
  await updateSubscription(env, event("customer.subscription.deleted", { id: "sub_current", status: "canceled" }));
  liveStatus = "canceled";
  await updateSubscription(env, event("customer.subscription.updated", { id: "sub_current", status: "active" }));
  assert.deepEqual(writes, [["Pro", "cus_current"], ["Pro", "cus_current"], ["Free", "cus_current"]]);
});

test("checkout sends a customer with a live subscription to the billing portal", async t => {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.startsWith("https://api.stripe.com/v1/subscriptions?")) {
      assert.equal(new URL(url).searchParams.get("customer"), "cus_current");
      return Response.json({ data: [{ status: "active" }] });
    }
    assert.equal(url, "https://api.stripe.com/v1/billing_portal/sessions");
    assert.equal(options.body.get("customer"), "cus_current");
    return Response.json({ url: "https://billing.stripe.com/example" });
  });
  assert.deepEqual(await checkout({}, { plan: "Free", stripe_customer: "cus_current" }, {}, "https://app.test/"),
    { portalURL: "https://billing.stripe.com/example" });
});

test("billing validates portal returns and deduplicates Checkout across editors", async t => {
  const endpoint = "https://app.test/api/billing/checkout";
  const audio = billingReturnURL(new URL(endpoint));
  const video = billingReturnURL(new URL(endpoint + "?returnTo=video-editor"));
  assert.equal(audio, "https://app.test/app");
  assert.equal(video, "https://app.test/video/editor/#/editor");
  assert.equal(billingReturnURL(new URL(endpoint + "?returnTo=https://elsewhere.test")), audio);

  t.mock.method(Date, "now", () => 120_000);
  const sessions = new Map();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.startsWith("https://api.stripe.com/v1/subscriptions?")) return Response.json({ data: [] });
    assert.equal(url, "https://api.stripe.com/v1/checkout/sessions");
    const key = options.headers["Idempotency-Key"];
    const existing = sessions.get(key);
    if (existing && existing.body.toString() !== options.body.toString()) return new Response(null, { status: 400 });
    const session = existing ?? { body: options.body, url: `https://checkout.stripe.com/example-${sessions.size}` };
    sessions.set(key, session);
    return Response.json({ url: session.url });
  });
  const upgrade = url => checkout({ STRIPE_PRICE_ID: "price_test" }, { stripe_customer: "cus_test" }, {}, url);
  const audioCheckout = await upgrade(audio);
  assert.deepEqual(await upgrade(video), audioCheckout);
  assert.equal(sessions.size, 1);
  const { body } = sessions.get("tab-audio-checkout-cus_test-2");
  assert.equal(body.get("success_url"), "https://app.test/app?billing=success");
  assert.equal(body.get("cancel_url"), "https://app.test/app?billing=cancelled");
});

test("the video editor page is cross-origin isolated for its in-browser shell", async () => {
  const env = { ASSETS: { fetch: async request => new Response("editor", { headers: { "Content-Type": "text/html", "X-Asset": new URL(request.url).pathname } }) } };
  for (const path of ["/video/editor", "/video/editor/"]) {
    const response = await worker.fetch(new Request("https://app.test" + path), env);
    assert.equal(await response.text(), "editor");
    assert.equal(response.headers.get("X-Asset"), "/video/editor/index.html");
    assert.equal(response.headers.get("Cross-Origin-Opener-Policy"), "same-origin");
    assert.equal(response.headers.get("Cross-Origin-Embedder-Policy"), "credentialless");
  }
  const landing = await worker.fetch(new Request("https://app.test/video"), env);
  assert.equal(landing.headers.get("Cross-Origin-Embedder-Policy"), null);
});

test("the editor shell proxies signed-in users to their own server sandbox with the Worker token", async t => {
  const { privateKey, publicKey } = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: "SHA-256",
  }, true, ["sign", "verify"]);
  const jwk = { ...await crypto.subtle.exportKey("jwk", publicKey), kid: "shell-test" };
  const encode = object => Buffer.from(JSON.stringify(object)).toString("base64url");
  // Skip past the Authgear key cache left by earlier tests.
  const later = Date.now() + 10 * 60_000;
  t.mock.method(Date, "now", () => later);
  const now = Math.floor(later / 1000);
  const token = async sub => {
    const jwt = `${encode({ alg: "RS256", kid: jwk.kid })}.${encode({ iss: issuer, aud: clientID, sub, iat: now, exp: now + 60 })}`;
    return `${jwt}.${Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, Buffer.from(jwt))).toString("base64url")}`;
  };
  const sandbox = [];
  let sandboxStatus = 200;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, jwks_uri: `${issuer}/keys` });
    if (String(url) === `${issuer}/keys`) return Response.json({ keys: [jwk] });
    if (String(url).startsWith("https://sandbox.test/")) {
      sandbox.push({ url: String(url), ...options });
      if (sandboxStatus === 0) throw new TypeError("connect failed");
      return Response.json({ ok: true, summary: "Exited with code 0" }, { status: sandboxStatus });
    }
    return Response.json({ sub: options.headers.Authorization.replace("Bearer access-", "") });
  });
  const env = { SHELL_SANDBOX_URL: "https://sandbox.test", SHELL_SANDBOX_TOKEN: "worker-secret", SHELL_LIMIT: { limit: async () => ({ success: true }) } };
  const call = async (path, init = {}, sub = "a") => worker.fetch(new Request(`https://app.test/api/video-editor-shell/${path}`, {
    method: "POST", ...init, headers: { ...(sub ? { Authorization: `Bearer access-${sub}`, "X-Authgear-ID-Token": await token(sub) } : {}), ...init.headers },
  }), env);

  assert.equal((await call("run", { body: "{}" }, null)).status, 401);
  assert.equal(sandbox.length, 0);
  const ran = await call("run", { body: JSON.stringify({ command: "ls" }), headers: { "Content-Type": "application/json" } });
  assert.equal(ran.status, 200);
  assert.equal(sandbox[0].url, "https://sandbox.test/v1/run");
  assert.equal(sandbox[0].headers.Authorization, "Bearer worker-secret");
  assert.match(sandbox[0].headers["X-Shell-User"], /^[0-9a-f]{32}$/);
  await call("files?path=media%2Fa.mp4", { method: "PUT", body: "abc", headers: { "Content-Length": "3" } }, "b");
  assert.equal(sandbox[1].url, "https://sandbox.test/v1/files?path=media%2Fa.mp4");
  assert.notEqual(sandbox[1].headers["X-Shell-User"], sandbox[0].headers["X-Shell-User"]);
  assert.equal((await call("files?path=out%2Fempty.txt", { method: "PUT", headers: { "Content-Length": "0" } })).status, 200);
  assert.equal(sandbox[2].url, "https://sandbox.test/v1/files?path=out%2Fempty.txt");
  assert.equal(sandbox[2].headers["Content-Length"], "0");
  assert.equal((await call("files", { method: "PUT" })).status, 411);
  assert.equal((await call("files", { method: "DELETE" })).status, 405);
  assert.equal((await call("files", { method: "PUT", headers: { "Content-Length": String(101 * 1024 * 1024) } })).status, 413);

  for (const status of [0, 401, 502]) {
    sandboxStatus = status;
    const down = await call("run", { body: "{}" });
    assert.equal(down.status, 503);
    assert.equal((await down.json()).unavailable, true);
  }
  const unconfigured = await worker.fetch(new Request("https://app.test/api/video-editor-shell/run", { method: "POST" }), {});
  assert.deepEqual(await unconfigured.json(), { error: "The server shell is not configured.", unavailable: true });
});

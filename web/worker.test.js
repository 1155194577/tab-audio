import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { checkout, updateSubscription, verifySignature } from "../worker/billing.js";
import worker from "../worker/index.js";
import { describeUsage, usageCycle } from "../worker/usage.js";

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

test("account and billing routes reject unauthenticated requests; unconfigured webhook returns 503", async () => {
  for (const [path, method] of [["/api/usage", "GET"], ["/api/usage/increment", "POST"], ["/api/billing/checkout", "POST"], ["/api/billing/portal", "POST"]]) {
    const result = await worker.fetch(new Request("https://app.test" + path, { method }), {});
    assert.equal(result.status, 401);
  }
  const result = await worker.fetch(new Request("https://app.test/api/stripe/webhook", { method: "POST" }), {});
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { error: "Billing not configured" });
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

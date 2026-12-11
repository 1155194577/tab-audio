import { authenticate } from "./auth.js";
import { billingEnabled, checkout, portal, updateSubscription, verifySignature } from "./billing.js";
import { describeUsage, ensureAccount, getAccount, increment } from "./usage.js";

const routes = {
  "/api/usage": "GET",
  "/api/usage/increment": "POST",
  "/api/billing/checkout": "POST",
  "/api/billing/portal": "POST",
  "/api/stripe/webhook": "POST",
};

const json = (body, status = 200, headers) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
const fail = (error, status, headers) => json({ error }, status, headers);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = Object.hasOwn(routes, path) && routes[path];
    if (!method) return fail("Not found", 404);
    if (request.method !== method) return fail("Method not allowed", 405, { Allow: method });
    const enabled = billingEnabled(env);
    try {
      if (path === "/api/stripe/webhook") {
        if (!enabled) return fail("Billing not configured", 503);
        const raw = await request.arrayBuffer();
        if (!await verifySignature(raw, request.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET)) {
          return fail("Invalid Stripe signature", 400);
        }
        let event;
        try { event = JSON.parse(new TextDecoder().decode(raw)); } catch { return fail("Invalid Stripe event", 400); }
        await updateSubscription(env, event);
        return json({ received: true });
      }

      const user = await authenticate(request);
      if (!user) return fail("Sign in required", 401);
      const billing = path.startsWith("/api/billing/");
      if (billing && !enabled) return fail("Billing not configured", 503);
      const now = new Date();
      const account = await getAccount(env.DB, user.sub) ?? await ensureAccount(env.DB, user.sub, now);
      const usage = row => describeUsage(row, now, enabled);
      if (path === "/api/usage") return json(usage(account));
      if (path === "/api/usage/increment") {
        const updated = await increment(env.DB, account, now);
        if (!updated) {
          return json({ ...usage(await getAccount(env.DB, user.sub)), error: "Monthly planner limit reached" }, 429);
        }
        return json(usage(updated));
      }

      const returnURL = `${url.origin}/`;
      if (path === "/api/billing/checkout") {
        if (account.plan === "Pro") return fail("Manage your subscription in the billing portal", 409);
        const session = await checkout(env, account, user, returnURL);
        return session ? json({ url: session.url }) : fail("Manage your subscription in the billing portal", 409);
      }
      if (!account.stripe_customer) return fail("No billing account yet", 409);
      const session = await portal(env, account.stripe_customer, returnURL);
      return json({ url: session.url });
    } catch {
      return fail("Account service unavailable", 503);
    }
  },
};

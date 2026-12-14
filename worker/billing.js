const stripeAPI = "https://api.stripe.com/v1";
const encoder = new TextEncoder();

export const billingEnabled = (env) => Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_PRICE_ID && env.STRIPE_WEBHOOK_SECRET);

export const billingReturnURL = url => new URL(
  url.searchParams.get("returnTo") === "video-editor" ? "/video/editor/#/editor" : "/app",
  url.origin,
).href;

async function stripe(env, path, params, idempotencyKey) {
  const headers = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const response = await fetch(stripeAPI + path, params ?
    { method: "POST", headers, body: new URLSearchParams(params) } : { headers });
  if (!response.ok) throw new Error("Stripe request failed");
  return response.json();
}

export async function checkout(env, account, user, returnURL) {
  let customer = account.stripe_customer;
  if (!customer) {
    const created = await stripe(env, "/customers", {
      "metadata[authgear_subject]": user.sub,
      ...(user.email && user.email_verified ? { email: user.email } : {}),
    }, `tab-audio-customer-${user.sub}`);
    const stored = await env.DB.prepare(`
      UPDATE accounts SET stripe_customer = COALESCE(stripe_customer, ?) WHERE subject = ? RETURNING stripe_customer
    `).bind(created.id, user.sub).first();
    customer = stored.stripe_customer;
  }
  const subscriptions = await customerSubscriptions(env, customer);
  if (subscriptions.some(sub => ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"].includes(sub.status))) {
    return { portalURL: (await portal(env, customer, returnURL)).url };
  }
  const successURL = new URL(returnURL);
  successURL.searchParams.set("billing", "success");
  const session = await stripe(env, "/checkout/sessions", {
    mode: "subscription",
    customer,
    "line_items[0][price]": env.STRIPE_PRICE_ID,
    "line_items[0][quantity]": "1",
    success_url: successURL.href,
    cancel_url: returnURL,
  }, `tab-audio-checkout-${customer}-${successURL.pathname}-${Math.floor(Date.now() / 60_000)}`);
  return { checkoutURL: session.url };
}

export function portal(env, customer, returnURL) {
  return stripe(env, "/billing_portal/sessions", { customer, return_url: returnURL });
}

async function customerSubscriptions(env, customer) {
  const params = new URLSearchParams({ customer, status: "all", limit: "100" });
  const subscriptions = [];
  while (true) {
    const page = await stripe(env, `/subscriptions?${params}`);
    subscriptions.push(...page.data);
    if (!page.has_more) return subscriptions;
    params.set("starting_after", page.data.at(-1).id);
  }
}

export async function verifySignature(body, header, secret, now = Date.now()) {
  const parts = (header ?? "").split(",").map(part => part.trim());
  const timestamps = parts.filter(part => /^t=\d+$/.test(part));
  const signatures = parts.filter(part => /^v1=[a-f\d]{64}$/i.test(part));
  if (timestamps.length !== 1 || !signatures.length) return false;
  const timestamp = timestamps[0].slice(2);
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const prefix = encoder.encode(`${timestamp}.`);
  const signed = new Uint8Array(prefix.length + body.byteLength);
  signed.set(prefix);
  signed.set(new Uint8Array(body), prefix.length);
  for (const signature of signatures) {
    const bytes = Uint8Array.from(signature.slice(3).match(/../g), part => Number.parseInt(part, 16));
    if (await crypto.subtle.verify("HMAC", key, bytes, signed)) return true;
  }
  return false;
}

export async function updateSubscription(env, event) {
  if (!["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"].includes(event.type)) return;
  const object = event.data?.object;
  if (event.type === "checkout.session.completed" && object?.mode !== "subscription") return;
  const customer = object?.customer;
  const id = event.type === "checkout.session.completed" ? object.subscription : object?.id;
  if (typeof id !== "string" || typeof customer !== "string" ||
      !await env.DB.prepare("SELECT subject FROM accounts WHERE stripe_customer = ?").bind(customer).first()) return;

  const current = await stripe(env, `/subscriptions/${encodeURIComponent(id)}`);
  if (current.customer !== customer) throw new Error("Stripe subscription customer mismatch");
  const grantsPro = sub => ["active", "trialing"].includes(sub.status) &&
    sub.items.data.some(item => item.price.id === env.STRIPE_PRICE_ID);
  const pro = grantsPro(current) ||
    (await customerSubscriptions(env, customer)).some(sub => sub.id !== id && grantsPro(sub));
  await env.DB.prepare("UPDATE accounts SET plan = ? WHERE stripe_customer = ?").bind(pro ? "Pro" : "Free", customer).run();
}

import { authenticate } from "./auth.js";
import { ensureAccount, getAccount, increment, refund } from "./usage.js";

export const comfyPath = "/api/video-editor-comfy";
const jobRoute = /^\/jobs\/([\w.-]{1,180})(?:\/outputs\/(\d{1,2}))?$/;
const maxBody = 256 * 1024;
const mediaTypes = new Set(["image/png", "video/mp4"]);

const fail = (error, status) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

export async function handleEditorComfy(request, env, url, readBody) {
  const path = url.pathname.slice(comfyPath.length);
  const submit = path === "/jobs";
  const job = jobRoute.exec(path);
  if (!submit && !job) return fail("Not found.", 404);
  if (request.method !== (submit ? "POST" : "GET")) return fail("Method not allowed.", 405);

  let user;
  try { user = await authenticate(request, env.DB); } catch { return fail("Account service unavailable.", 503); }
  if (!user) return fail("Sign in to Tab Audio to run ComfyUI.", 401);
  if (!env.COMFY_MODAL_URL || !env.COMFY_MODAL_TOKEN) return fail("ComfyUI generation is not configured.", 503);
  let upstreamURL;
  try {
    upstreamURL = new URL(path.slice(1), env.COMFY_MODAL_URL.replace(/\/$/, "") + "/");
    if (upstreamURL.protocol !== "https:" || upstreamURL.username || upstreamURL.password) throw new Error();
  } catch { return fail("ComfyUI generation is not configured.", 503); }

  let body;
  let charged;
  if (submit) {
    const raw = await readBody(request, maxBody);
    if (!raw) return fail("Workflows must be under 256 KiB.", 413);
    try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return fail("Invalid workflow JSON.", 400); }
    if (!["image", "video"].includes(body?.kind) || !body?.workflow ||
        typeof body.workflow !== "object" || Array.isArray(body.workflow) || !Object.keys(body.workflow).length) {
      return fail("Choose image or video and provide a ComfyUI API-format workflow.", 400);
    }
    try {
      const now = new Date();
      const account = await getAccount(env.DB, user.sub) ?? await ensureAccount(env.DB, user.sub, now);
      charged = await increment(env.DB, account, now);
      if (!charged) return fail("Monthly Tab Audio AI allowance reached.", 429);
    } catch { return fail("Account service unavailable.", 503); }
  }

  const owner = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("tab-audio-comfy:" + user.sub));
  const headers = {
    Authorization: `Bearer ${env.COMFY_MODAL_TOKEN}`,
    "X-Comfy-Owner": Array.from(new Uint8Array(owner), byte => byte.toString(16).padStart(2, "0")).join(""),
    ...(submit ? { "Content-Type": "application/json" } : {}),
  };
  let upstream;
  try {
    upstream = await fetch(upstreamURL, {
      method: request.method, headers, redirect: "manual",
      body: submit ? JSON.stringify({ kind: body.kind, workflow: body.workflow }) : undefined,
    });
  } catch { return fail("Could not reach ComfyUI generation.", 502); }
  if (submit && upstream.status === 400) {
    try { await refund(env.DB, charged, 1); } catch { /* Keep the charge if refunding fails. */ }
  }
  if (upstream.status === 401 || upstream.status === 403 || upstream.status >= 500 ||
      (upstream.status >= 300 && upstream.status < 400)) {
    return fail("ComfyUI generation is unavailable.", 502);
  }
  const contentType = upstream.headers.get("Content-Type")?.split(";")[0];
  const output = job?.[2] !== undefined && upstream.ok;
  if (output ? !mediaTypes.has(contentType) : contentType !== "application/json") {
    return fail("ComfyUI returned an unexpected response.", 502);
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(output ? { "Content-Disposition": "attachment" } : {}),
    },
  });
}

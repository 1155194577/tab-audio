import { runWorkersAI, withAIGateway } from "./ai-gateway.js";
import { authenticate } from "./auth.js";
import { campusAgentCard, campusMessage } from "./campus-a2a.js";
import { campusSpeechProvider, validCampusSpeech } from "./campus-tts.js";
import { billingEnabled, billingReturnURL, checkout, portal, updateSubscription, verifySignature } from "./billing.js";
import { planEdits, plannerInput } from "./planner.js";
import { describeUsage, ensureAccount, getAccount, increment, refund } from "./usage.js";
import { manageKey } from "./mcp-keys.js";
import { handleMcp } from "./mcp.js";
import { exportPath, handleEditLog } from "./edit-log.js";
import { handleVideo } from "./video-service.js";
import { accountStorage, handleMediaStorage, storagePath, sweepMediaStorage } from "./media-storage.js";
import { editorAIBackends, editorAIBodyLimit, editorAIInput, editorAIRequestBudget, completeEditorTurn, logEditorTurn } from "./video-editor-ai.js";
import { imageBytes } from "../web/video-editor-ai.js";
import { collabPath, handleVideoCollab } from "./video-editor-collab.js";
import { consumeVoiceJobs, downloadVoice } from "./voice-service.js";
import { handleTickets, ticketsPath } from "./tickets.js";
import { handleEditorShell, shellPath } from "./video-editor-shell.js";
import { comfyPath, handleEditorComfy } from "./video-editor-comfy.js";
import { handleEditorVoiceStudio, voiceStudioPath } from "./video-editor-voicestudio.js";
import { handleQASignIn } from "./qa-sign-in.js";
import { handleOpenAIV1, openAIPath } from "./openai-v1.js";

export { VideoEditorRoom } from "./video-editor-collab.js";

const routes = {
  "/api/usage": "GET",
  "/api/usage/increment": "POST",
  "/api/plan": "POST",
  "/api/billing/checkout": "POST",
  "/api/billing/portal": "POST",
  "/api/stripe/webhook": "POST",
  "/api/mcp/key": "GET, POST, DELETE",
};

const json = (body, status = 200, headers) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });

// The editor's in-browser shell (WebContainer) needs a cross-origin isolated page.
export function crossOriginIsolated(response) {
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "credentialless");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
const fail = (error, status, headers) => json({ error }, status, headers);
const maxWebhookBytes = 64 * 1024;
const maxPlannerBytes = 128 * 1024;
const maxScoreBytes = 30 * 16_000 * 2 + 4096;
const maxScoreBatchBytes = 3 * maxScoreBytes + 4096;
const joinScoreQuestion = "Rate how natural and continuous the audio sounds across the edit from 1 to 5.";

async function readBody(request, maxBytes) {
  if (Number(request.headers.get("Content-Length")) > maxBytes) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const buffer = new Uint8Array(maxBytes);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return buffer.subarray(0, size);
      if (value.byteLength > maxBytes - size) {
        void reader.cancel().catch(() => {});
        return null;
      }
      buffer.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

export default {
  queue: consumeVoiceJobs,
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(sweepMediaStorage(env));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/api/qa/redeem" || path === "/api/qa/logout") return handleQASignIn(request, env, url, readBody);
    if (path === openAIPath || path.startsWith(openAIPath + "/")) return handleOpenAIV1(request, env, url, readBody, { ctx });
    if (path === "/qa-login") return env.ASSETS.fetch(new Request(new URL("/index.html", url), request));
    if (path === "/api/score") return scoreAudio(request, env, url);
    if (path === "/api/video-editor-ai/transcribe") return transcribeClip(request, env);
    if (path === "/api/video-editor-ai/chat/completions") return editorCompletion(request, env, ctx);
    if (path.startsWith(shellPath + "/")) return handleEditorShell(request, env, url);
    if (path.startsWith(comfyPath + "/")) return handleEditorComfy(request, env, url, readBody);
    if (path.startsWith(voiceStudioPath + "/")) return handleEditorVoiceStudio(request, env, url, readBody);
    if (path === collabPath || path.startsWith(collabPath + "/")) return handleVideoCollab(request, env, url);
    if (path === "/api/edit-log" || path === exportPath) return handleEditLog(request, env, path, readBody);
    if (path === ticketsPath || path.startsWith(ticketsPath + "/")) return handleTickets(request, env, url, readBody);
    if (path === "/video") return env.ASSETS.fetch(new Request(new URL("/video.html", url), request));
    if (path === "/video/editor" || path === "/video/editor/") {
      return crossOriginIsolated(await env.ASSETS.fetch(new Request(new URL("/video/editor/index.html", url), request)));
    }
    if (path === storagePath || path.startsWith(storagePath + "/")) return handleMediaStorage(request, env, url, readBody);
    if (path === "/api/video" || path.startsWith("/api/video/")) return handleVideo(request, env, url, readBody);
    if (path === "/campus") {
      const page = new Request(new URL("/campus.html", url), request);
      if (!campusSpeechProvider(env)) return env.ASSETS.fetch(page);
      page.headers.delete("If-None-Match");
      page.headers.delete("If-Modified-Since");
      const asset = await env.ASSETS.fetch(page);
      if (!asset.ok || !asset.body) return asset;
      const response = new HTMLRewriter().on("head", { element(head) {
        head.prepend('<meta name="campus-server-tts" content="enabled">', { html: true });
      } }).transform(asset);
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store");
      headers.delete("ETag");
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
    if (path === "/.well-known/agent-card.json") {
      return request.method === "GET" ? json(campusAgentCard(url.origin)) : fail("Method not allowed", 405, { Allow: "GET" });
    }
    if (path === "/api/campus/tts") {
      if (request.method !== "POST") return fail("Method not allowed", 405, { Allow: "POST" });
      if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return fail("Use application/json", 415);
      }
      const raw = await readBody(request, 8192);
      if (!raw) return fail("Campus speech request exceeds 8 KB", 413);
      let input;
      try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); } catch { return fail("Invalid JSON", 400); }
      if (input?.approved !== true) return fail("Approve the script before narration.", 403);
      if (!validCampusSpeech(input)) return fail("Enter 1–1200 characters and choose a Chinese script.", 400);
      const provider = campusSpeechProvider(env);
      if (!provider) return fail("Server narration is not configured", 503);
      if (!(await env.CAMPUS_TTS_LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" })).success) {
        return fail("Campus speech limit reached. Try again in a minute.", 429, { "Retry-After": "60" });
      }
      try {
        const audio = await provider.speak(input.text.trim());
        return new Response(audio, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "X-Campus-TTS-Model": provider.model } });
      } catch {
        return fail("Server could not synthesize Mandarin narration", 502);
      }
    }
    if (path === "/api/campus/a2a") {
      if (request.method !== "POST") return fail("Method not allowed", 405, { Allow: "POST" });
      if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return fail("Use application/json", 415);
      }
      const raw = await readBody(request, 64 * 1024);
      if (!raw) return fail("Campus request exceeds 64 KB", 413);
      let message;
      try { message = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); }
      catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
      if (env.CAMPUS_PLAN_LIMIT && !(await env.CAMPUS_PLAN_LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" })).success) {
        return fail("Campus request limit reached. Try again in a minute.", 429, { "Retry-After": "60" });
      }
      return json(await campusMessage(message, url.origin, withAIGateway(env, { metadata: { surface: "campus" } })));
    }
    if (path === "/") {
      const editorParams = ["billing", "code", "state", "error", "error_description", "iss"];
      if (editorParams.some(key => url.searchParams.has(key))) return env.ASSETS.fetch(request);
      return env.ASSETS.fetch(new Request(new URL("/landing.html", url), request));
    }
    if (path === "/mcp" || path.startsWith("/api/voice/download/")) {
      try {
        return await (path === "/mcp" ? handleMcp(request, env, url) :
          downloadVoice(request, env, path.slice("/api/voice/download/".length)));
      } catch {
        return fail("Voice service unavailable", 503);
      }
    }
    const method = Object.hasOwn(routes, path) && routes[path];
    if (!method) return fail("Not found", 404);
    if (!method.split(", ").includes(request.method)) return fail("Method not allowed", 405, { Allow: method });
    const enabled = billingEnabled(env);
    try {
      if (path === "/api/stripe/webhook") {
        if (!enabled) return fail("Billing not configured", 503);
        const raw = await readBody(request, maxWebhookBytes);
        if (!raw) return fail("Stripe webhook body exceeds 64 KB", 413);
        if (!await verifySignature(raw, request.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET)) {
          return fail("Invalid Stripe signature", 400);
        }
        let event;
        try { event = JSON.parse(new TextDecoder().decode(raw)); } catch { return fail("Invalid Stripe event", 400); }
        await updateSubscription(env, event);
        return json({ received: true });
      }

      const user = await authenticate(request, env.DB);
      if (!user) return fail("Sign in required", 401);
      if (user.qa && path.startsWith("/api/billing/")) return fail("Billing is unavailable for QA accounts", 403);
      let input;
      if (path === "/api/plan") {
        if (!env.AI) return fail("AI planner unavailable", 503);
        const raw = await readBody(request, maxPlannerBytes);
        if (!raw) return fail("Planner request exceeds 128 KB", 413);
        try { input = plannerInput(JSON.parse(new TextDecoder().decode(raw))); } catch { /* Invalid JSON. */ }
        if (!input) return fail("Invalid planner request", 400);
      }
      const billing = path.startsWith("/api/billing/");
      if (billing && !enabled) return fail("Billing not configured", 503);
      const now = new Date();
      const account = await getAccount(env.DB, user.sub) ?? await ensureAccount(env.DB, user.sub, now);
      if (path === "/api/mcp/key") {
        const key = await manageKey(env.DB, user.sub, request.method, user.qaSessionDigest);
        return key ? json(key) : fail("Sign in required", 401);
      }
      const usage = row => describeUsage(row, now, enabled && !user.qa);
      if (path === "/api/usage") {
        return json({ ...usage(account), storage: await accountStorage(env, user.sub, account.plan, enabled && !user.qa) });
      }
      if (path === "/api/usage/increment" || path === "/api/plan") {
        const updated = await increment(env.DB, account, now);
        if (!updated) {
          return json({ ...usage(await getAccount(env.DB, user.sub)),
            error: "Monthly planner limit reached" }, 429);
        }
        const allowance = usage(updated);
        if (path === "/api/usage/increment") return json(allowance);
        try {
          return json({ edits: await planEdits(withAIGateway(env, { metadata: { surface: "planner" } }), input), usage: allowance });
        } catch {
          return json({ error: "AI planner could not return a valid plan", usage: allowance }, 502);
        }
      }

      const returnURL = billingReturnURL(url);
      if (path === "/api/billing/checkout") {
        const { checkoutURL, portalURL } = await checkout(env, account, user, returnURL);
        if (portalURL) return json({ error: "Manage your subscription in the billing portal", url: portalURL }, 409);
        return json({ url: checkoutURL });
      }
      if (!account.stripe_customer) return fail("No billing account yet", 409);
      const session = await portal(env, account.stripe_customer, returnURL);
      return json({ url: session.url });
    } catch {
      return fail("Account service unavailable", 503);
    }
  },
};

const maxTranscribeBytes = 12 * 1024 * 1024;

// Speech-to-text for one clip the editor tab mixed down to 16 kHz mono WAV.
async function transcribeClip(request, env) {
  if (request.method !== "POST") return fail("Method not allowed", 405, { Allow: "POST" });
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "audio/wav") return fail("Use audio/wav.", 415);
  let user;
  try { user = await authenticate(request, env.DB); } catch { return fail("Account service unavailable", 503); }
  if (!user) return fail("Sign in required", 401);
  if (!env.AI) return fail("Tab Audio AI is unavailable", 503);
  const wav = await readBody(request, maxTranscribeBytes);
  if (!wav) return fail("Clip exceeds the 12 MiB transcription limit.", 413);
  if (wav.length < 44) return fail("Include a mono 16 kHz PCM16 WAV.", 400);
  let charged;
  try {
    const now = new Date();
    const account = await getAccount(env.DB, user.sub) ?? await ensureAccount(env.DB, user.sub, now);
    charged = await increment(env.DB, account, now);
    if (!charged) return json({ ...describeUsage(await getAccount(env.DB, user.sub), now, billingEnabled(env)), error: "Monthly allowance reached for transcription." }, 429);
  } catch {
    return fail("Account service unavailable", 503);
  }
  try {
    const result = await runWorkersAI(env, "@cf/openai/whisper-large-v3-turbo",
      { audio: { body: wav, contentType: "audio/wav" } },
      { skipCache: true, metadata: { surface: "editor-transcribe" } });
    if (typeof result?.text !== "string") throw new Error("Unexpected transcription response");
    return json({ text: result.text, words: (result.segments ?? []).flatMap(segment => segment.words ?? [])
      .map(({ word, start, end }) => ({ text: word, start, end })) });
  } catch {
    try { await refund(env.DB, charged, 1); } catch { /* The charge stays if the refund fails. */ }
    return fail("Transcription failed. Try a shorter clip.", 502);
  }
}

async function editorCompletion(request, env, ctx) {  if (request.method !== "POST") return fail("Method not allowed", 405, { Allow: "POST" });
  const started = Date.now();
  let user, input, backend;
  const finish = (body, status = 200, upstreamError) => {
    if (user && ctx) {
      const entry = {
        started, status, input, backend, latencyMs: Date.now() - started,
        ...(status === 200 ? { reply: body } : { error: body.error, upstreamError }),
      };
      ctx.waitUntil(Promise.resolve().then(() => logEditorTurn(env.DB, user.sub, entry)).catch(() => {
        console.warn("Video editor AI edit-log write failed");
      }));
    }
    return json(body, status);
  };
  const reject = (error, status) => finish({ error }, status);
  try {
    user = await authenticate(request, env.DB);
    if (!user) return reject("Sign in required", 401);
    const backends = editorAIBackends(env);
    backend = backends[0];
    if (!backend) return reject("Tab Audio AI is unavailable", 503);
    const tooLarge = () => reject("Editor AI request exceeds the model input budget", 413);
    const raw = await readBody(request, editorAIBodyLimit(backends));
    if (!raw) return tooLarge();
    let body;
    try { body = JSON.parse(new TextDecoder().decode(raw)); input = editorAIInput(body); } catch { /* Invalid JSON. */ }
    if (!input) return reject("Invalid editor AI request", 400);
    if (raw.byteLength - imageBytes(body.messages) > editorAIRequestBudget(backends)) return tooLarge();
    const now = new Date();
    const account = await getAccount(env.DB, user.sub) ?? await ensureAccount(env.DB, user.sub, now);
    const charged = await increment(env.DB, account, now);
    if (!charged) {
      const usage = describeUsage(await getAccount(env.DB, user.sub), now, billingEnabled(env));
      return finish({ ...usage, error: "Monthly Tab Audio AI allowance reached" }, 429);
    }
    try { return finish(await completeEditorTurn(backends, input, attempted => { backend = attempted; })); }
    catch (error) {
      const upstreamError = typeof error?.message === "string" ? error.message : String(error);
      if (backend.provider === "workers-ai" && /^4006:/.test(upstreamError)) {
        try { await refund(env.DB, charged, 1); }
        catch { console.warn("Video editor AI allowance refund failed"); }
        return finish({ error: "Tab Audio AI has reached its daily service limit. Try again after 00:00 UTC.", code: "daily_ai_capacity" },
          503, upstreamError);
      }
      return finish({ error: "Tab Audio AI could not complete this turn" }, 502, upstreamError);
    }
  } catch {
    return reject("Account service unavailable", 503);
  }
}

async function scoreAudio(request, env, url) {
  if (request.method !== "POST") return fail("Method not allowed", 405, { Allow: "POST" });
  let upstream;
  try {
    upstream = new URL(env.JEV_SCORER_URL);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(upstream.hostname);
    if ((upstream.protocol !== "https:" && !(local && upstream.protocol === "http:")) ||
        upstream.username || upstream.password) throw new Error();
  } catch {
    return fail("Jev scoring is not configured.", 503);
  }
  const contentType = request.headers.get("Content-Type");
  const mediaType = contentType?.split(";")[0].trim().toLowerCase();
  const batch = mediaType === "multipart/form-data";
  if (!batch && mediaType !== "audio/wav") {
    return fail("Use audio/wav.", 415);
  }
  const question = url.searchParams.get("question");
  const scale = url.searchParams.get("scale");
  if (question?.length > 300 || scale?.length > 120) return fail("Score options are too long.", 400);
  let user;
  try {
    user = await authenticate(request, env.DB);
    if (!user) return fail("Sign in to score audio.", 401);
  } catch {
    return fail("Account service unavailable.", 503);
  }
  const wav = await readBody(request, batch ? maxScoreBatchBytes : maxScoreBytes);
  if (!wav) return fail("WAV exceeds the size limit.", 413);
  if (!wav.length) return fail("Include a mono 16 kHz PCM16 WAV.", 400);
  let clips = [wav];
  let joinIndex = -1;
  if (batch) {
    let form;
    try {
      form = await new Response(wav, { headers: { "Content-Type": contentType } }).formData();
    } catch {
      return fail("Invalid Jev scoring batch.", 400);
    }
    const takes = form.getAll("take");
    const joins = form.getAll("join");
    clips = [...takes, ...joins];
    if ((takes.length !== 0 && takes.length !== 2) || joins.length > 1 ||
        !clips.length || [...form.keys()].length !== clips.length ||
        clips.some(clip => !(clip instanceof Blob) || clip.type !== "audio/wav" || !clip.size)) {
      return fail("Invalid Jev scoring batch.", 400);
    }
    if (clips.some(clip => clip.size > maxScoreBytes)) return fail("WAV exceeds the size limit.", 413);
    if (joins.length) joinIndex = takes.length;
  }
  let charged;
  try {
    const now = new Date();
    const account = await getAccount(env.DB, user.sub) ?? await ensureAccount(env.DB, user.sub, now);
    charged = await increment(env.DB, account, now, clips.length);
    if (!charged) {
      const usage = describeUsage(await getAccount(env.DB, user.sub), now, billingEnabled(env));
      return json({ ...usage, error: "Monthly allowance reached for planning and Jev scoring." }, 429);
    }
  } catch {
    return fail("Account service unavailable.", 503);
  }
  for (const [key, value] of [["question", question], ["scale", scale]]) {
    if (value !== null) upstream.searchParams.set(key, value);
  }
  const headers = { "Content-Type": "audio/wav" };
  if (env.JEV_SCORER_TOKEN) headers.Authorization = `Bearer ${env.JEV_SCORER_TOKEN}`;
  const scores = [];
  for (const [index, clip] of clips.entries()) {
    if (index === joinIndex) upstream.searchParams.set("question", joinScoreQuestion);
    const score = await fetchJevScore(upstream, headers, clip);
    if (score instanceof Response) {
      const unsent = clips.length - index - 1;
      if (unsent) {
        try {
          await refund(env.DB, charged, unsent);
        } catch {
          return fail("Account service unavailable.", 503);
        }
      }
      return score;
    }
    scores.push(score);
  }
  return json(batch ? { scores } : scores[0]);
}

async function fetchJevScore(upstream, headers, wav) {
  try {
    const response = await fetch(upstream.href, {
      method: "POST", headers, body: wav, redirect: "manual", signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 422) return fail("Jev rejected the audio or score options.", 422);
    if (!response.ok) return fail("Jev scorer unavailable.", 502);
    const data = await readBody(response, 4096);
    if (!data) return fail("Invalid Jev score response.", 502);
    const { probs, expected, rating } = JSON.parse(new TextDecoder().decode(data));
    if (!Array.isArray(probs) || probs.length !== 5 ||
        !probs.every(p => Number.isFinite(p) && p >= 0 && p <= 1) ||
        Math.abs(probs.reduce((sum, p) => sum + p, 0) - 1) > 1e-5 ||
        !Number.isFinite(expected) || !Number.isFinite(rating)) {
      return fail("Invalid Jev score response.", 502);
    }
    return { probs, expected, rating };
  } catch {
    return fail("Jev scorer unavailable.", 502);
  }
}

import { authenticate } from "./auth.js";

export const voiceStudioPath = "/api/video-editor-voicestudio";
const maxJsonBytes = 64 * 1024;
const id = "([\\w.-]{1,120})";
const voiceRoute = new RegExp(`^/v1/voices/${id}$`);
const speechRoute = new RegExp(`^/v1/text-to-speech/${id}(?:/(?:stream|with-timestamps))?$`);
const dubbingRoute = new RegExp(`^/v1/dubbing/${id}(?:/audio/${id})?$`);
const uploads = new Set(["/v1/voices/add", "/v1/speech-to-text", "/v1/dubbing"]);
const mediaTypes = new Set([
  "application/json", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/ogg",
  "audio/pcm", "audio/basic", "video/mp4", "application/x-ndjson", "application/octet-stream",
]);
const responseHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (body, status = 200, headers) => Response.json(body, { status, headers: { ...responseHeaders, ...headers } });
const fail = (error, status, headers) => json({ error }, status, headers);
const unavailable = () => fail("VoiceStudio is unavailable.", 502);
const contentTypeOf = headers => headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();

function upstreamBase(raw) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.origin + url.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export async function handleEditorVoiceStudio(request, env, url, readBody) {
  const path = url.pathname.slice(voiceStudioPath.length);
  const base = upstreamBase(env.VOICESTUDIO_URL);
  if (path === "/status") {
    return request.method === "GET" ? json({ configured: Boolean(base) }) : fail("Method not allowed.", 405, { Allow: "GET" });
  }

  const health = path === "/health";
  const voices = path === "/v1/voices" || path === "/v2/voices" || voiceRoute.test(path);
  const speech = speechRoute.test(path);
  const multipart = uploads.has(path);
  const get = health || voices || path === "/v1/models" || dubbingRoute.test(path);
  if ((!get && !speech && !multipart) || path.split("/").some(part => part === "." || part === "..")) {
    return fail("Not found.", 404);
  }
  const post = speech || multipart;
  const { method } = request;
  if (!(method === "GET" && get || method === "POST" && post)) {
    return fail("Method not allowed.", 405, { Allow: get && post ? "GET, POST" : get ? "GET" : "POST" });
  }

  let user;
  try { user = await authenticate(request, env.DB); } catch { return fail("Account service unavailable.", 503); }
  if (!user) return fail("Sign in to Tab Audio to use VoiceStudio.", 401);
  if (!base) return fail("VoiceStudio is not configured.", 503);

  const headers = new Headers();
  if (env.VOICESTUDIO_API_KEY) headers.set("xi-api-key", env.VOICESTUDIO_API_KEY);
  let body;
  if (speech) {
    if (contentTypeOf(request.headers) !== "application/json") return fail("Use application/json.", 415);
    body = await readBody(request, maxJsonBytes);
    if (!body) return fail("Speech requests must be at most 64 KiB.", 413);
    try { JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); }
    catch { return fail("Invalid speech request JSON.", 400); }
    headers.set("Content-Type", "application/json");
  } else if (multipart && method === "POST") {
    if (contentTypeOf(request.headers) !== "multipart/form-data") return fail("Use multipart/form-data.", 415);
    headers.set("Content-Type", request.headers.get("Content-Type"));
    body = request.body;
  }

  const query = (voices && method === "GET" || speech) ? url.search : "";
  const target = new URL(base + (health ? path : "/elevenlabs" + path) + query);
  let upstream;
  try {
    upstream = await fetch(target, { method, headers, body, redirect: "manual" });
  } catch {
    return unavailable();
  }
  const type = contentTypeOf(upstream.headers);
  if (health && upstream.status === 503 && type === "application/json") {
    const startup = await upstream.json().catch(() => null);
    return startup?.status === "starting" ? json(startup, 503) : unavailable();
  }
  if (upstream.status === 401 || upstream.status === 403 || upstream.status >= 500 ||
      (upstream.status >= 300 && upstream.status < 400) || !mediaTypes.has(type)) {
    return unavailable();
  }
  return new Response(upstream.body, {
    status: upstream.status, headers: { ...responseHeaders, "Content-Type": upstream.headers.get("Content-Type") },
  });
}

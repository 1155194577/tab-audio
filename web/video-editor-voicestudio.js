export const DEFAULT_VOICESTUDIO_URL = "http://127.0.0.1:3900";
export const VOICESTUDIO_STORAGE_KEY = "tab-audio.voicestudio.config";
const managedPath = "/api/video-editor-voicestudio";
const defaultConfig = { mode: "managed", baseUrl: DEFAULT_VOICESTUDIO_URL, apiKey: "" };

export function normalizeVoiceStudioUrl(raw) {
  let url;
  try { url = new globalThis.URL(raw.trim()); } catch { throw new Error("Enter a valid HTTP or HTTPS VoiceStudio URL."); }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("VoiceStudio URL must use HTTP or HTTPS.");
  }
  if (url.username || url.password) throw new Error("VoiceStudio URL must not contain credentials.");
  const path = url.pathname.replace(/\/+$/, "").replace(/\/+(?:elevenlabs(?:\/v1)?|v1)$/, "");
  return url.origin + path;
}

function normalizeConfig(config) {
  return {
    mode: config?.mode === "local" ? "local" : "managed",
    baseUrl: normalizeVoiceStudioUrl(config?.baseUrl?.trim() || DEFAULT_VOICESTUDIO_URL),
    apiKey: typeof config?.apiKey === "string" ? config.apiKey.trim() : "",
  };
}

export function loadVoiceStudioConfig(storage) {
  try {
    return normalizeConfig(JSON.parse((storage ?? globalThis.localStorage)?.getItem(VOICESTUDIO_STORAGE_KEY) ?? "null"));
  } catch {
    return { ...defaultConfig };
  }
}

export function saveVoiceStudioConfig(config, storage) {
  try {
    const target = storage ?? globalThis.localStorage;
    if (!target) return false;
    target.setItem(VOICESTUDIO_STORAGE_KEY, JSON.stringify(normalizeConfig(config)));
    return true;
  } catch {
    return false;
  }
}

function errorMessage(data, status) {
  return [data?.detail?.message, data?.detail, data?.error].find(value => typeof value === "string" && value.trim())
    ?? `VoiceStudio request failed (HTTP ${status}).`;
}

async function request(fetchImpl, config, path, options = {}) {
  if (config?.mode !== "local") return fetchImpl(managedPath + path, { method: "GET", ...options, redirect: "manual" });
  const base = normalizeVoiceStudioUrl(config.baseUrl || DEFAULT_VOICESTUDIO_URL);
  const headers = new globalThis.Headers(options.headers);
  if (config.apiKey?.trim()) headers.set("xi-api-key", config.apiKey.trim());
  try {
    return await fetchImpl(base + (path === "/health" ? path : "/elevenlabs" + path), {
      method: "GET", ...options, headers, redirect: "manual", credentials: "omit",
    });
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    const origin = globalThis.location?.origin;
    const corsHint = `Check that VoiceStudio is running at ${base} and OMNIVOICE_ALLOWED_ORIGINS includes ${origin ?? "the page origin"}.`;
    throw Object.assign(new Error(`Could not reach VoiceStudio. ${corsHint}`, { cause: error }), { corsHint });
  }
}

async function checked(response) {
  if (!response.ok) throw new Error(errorMessage(await response.json().catch(() => null), response.status));
  return response;
}

export async function fetchVoiceStudioStatus(fetchImpl) {
  const response = await checked(await request(fetchImpl, null, "/status"));
  return { configured: (await response.json()).configured === true };
}

export async function checkVoiceStudioHealth(fetchImpl, config) {
  const empty = { ok: false, starting: false, status: null, engine: null, device: null, version: null, error: null, corsHint: null };
  try {
    const response = await request(fetchImpl, config, "/health");
    const data = await response.json().catch(() => null);
    const starting = response.status === 503 && data?.status === "starting";
    const ok = response.ok && data?.status === "ok";
    return {
      ok, starting, status: data?.status ?? null, engine: data?.engine ?? null, device: data?.device ?? null,
      version: data?.version ?? null, error: ok || starting ? null : errorMessage(data, response.status), corsHint: null,
    };
  } catch (error) {
    return { ...empty, error: error.message, corsHint: error.corsHint ?? null };
  }
}

export async function listVoiceStudioVoices(fetchImpl, config) {
  const response = await checked(await request(fetchImpl, config, "/v1/voices"));
  const { voices } = await response.json();
  if (!Array.isArray(voices)) throw new Error("VoiceStudio returned an invalid voice list.");
  return voices.map(({ voice_id, name, category, description, labels, preview_url }) =>
    ({ voice_id, name, category, description, labels, preview_url }));
}

export async function listVoiceStudioModels(fetchImpl, config) {
  const response = await checked(await request(fetchImpl, config, "/v1/models"));
  const models = await response.json();
  if (!Array.isArray(models)) throw new Error("VoiceStudio returned an invalid model list.");
  return models.map(({ model_id, name, description, can_do_text_to_speech }) =>
    ({ model_id, name, description, can_do_text_to_speech }));
}

export async function generateVoiceStudioSpeech(fetchImpl, config, { voiceId, text, modelId, languageCode, speed, outputFormat }) {
  if (!voiceId || voiceId === "." || voiceId === "..") throw new Error("Choose a VoiceStudio voice.");
  const format = encodeURIComponent(outputFormat || "mp3_44100_128");
  const response = await checked(await request(fetchImpl, config, `/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${format}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, model_id: modelId, language_code: languageCode, voice_settings: speed ? { speed } : undefined }),
  }));
  return response.blob();
}

export async function cloneVoiceStudioVoice(fetchImpl, config, { name, file, language }) {
  const body = new globalThis.FormData();
  body.append("name", name);
  body.append("files", file);
  if (language) body.append("labels", JSON.stringify({ language }));
  const response = await checked(await request(fetchImpl, config, "/v1/voices/add", { method: "POST", body }));
  const { voice_id } = await response.json();
  if (typeof voice_id !== "string" || !voice_id) throw new Error("VoiceStudio did not return a voice ID.");
  return { voice_id };
}

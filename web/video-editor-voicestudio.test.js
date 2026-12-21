import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import worker from "../worker/index.js";
import { handleEditorVoiceStudio, voiceStudioPath } from "../worker/video-editor-voicestudio.js";
import {
  DEFAULT_VOICESTUDIO_URL, VOICESTUDIO_STORAGE_KEY, checkVoiceStudioHealth, cloneVoiceStudioVoice,
  fetchVoiceStudioStatus, generateVoiceStudioSpeech, listVoiceStudioModels, listVoiceStudioVoices,
  loadVoiceStudioConfig, normalizeVoiceStudioUrl, saveVoiceStudioConfig,
} from "./video-editor-voicestudio.js";

const local = { mode: "local", baseUrl: "http://127.0.0.1:3900/studio/elevenlabs/v1/", apiKey: "local-test-key" };
const managed = { ...local, mode: "managed" };
const managedPath = "/api/video-editor-voicestudio";
const localPath = DEFAULT_VOICESTUDIO_URL + "/studio";
const audio = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "audio/mpeg" } });

test("normalizes the installation base without credentials or API suffixes", () => {
  for (const suffix of ["/", "/elevenlabs", "/elevenlabs/v1/", "/v1///"]) {
    assert.equal(normalizeVoiceStudioUrl("  https://voice.test/studio" + suffix + "  "), "https://voice.test/studio");
  }
  assert.equal(normalizeVoiceStudioUrl(DEFAULT_VOICESTUDIO_URL + "/elevenlabs"), DEFAULT_VOICESTUDIO_URL);
  assert.throws(() => normalizeVoiceStudioUrl("ftp://voice.test"), /HTTP or HTTPS/);
  assert.throws(() => normalizeVoiceStudioUrl("https://user:password@voice.test"), /credentials/);
  assert.throws(() => normalizeVoiceStudioUrl(""), /valid HTTP or HTTPS/);
});

test("configuration round-trips and unavailable or malformed storage falls back safely", () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  const defaults = { mode: "managed", baseUrl: DEFAULT_VOICESTUDIO_URL, apiKey: "" };
  assert.deepEqual(loadVoiceStudioConfig(storage), defaults);
  assert.equal(saveVoiceStudioConfig(local, storage), true);
  assert.deepEqual(JSON.parse(data.get(VOICESTUDIO_STORAGE_KEY)), { ...local, baseUrl: localPath });
  assert.deepEqual(loadVoiceStudioConfig(storage), { ...local, baseUrl: localPath });
  data.set(VOICESTUDIO_STORAGE_KEY, "invalid JSON");
  assert.deepEqual(loadVoiceStudioConfig(storage), defaults);
  const denied = () => { throw new Error("storage unavailable"); };
  assert.deepEqual(loadVoiceStudioConfig({ getItem: denied }), defaults);
  assert.equal(saveVoiceStudioConfig(local, { setItem: denied }), false);
});

test("checks managed availability and local or managed health, including startup", async () => {
  assert.deepEqual(await fetchVoiceStudioStatus(async (path, options) => {
    assert.equal(path, managedPath + "/status");
    assert.equal(options.method, "GET");
    return Response.json({ configured: true, ignored: "not returned" });
  }), { configured: true });
  const health = { status: "ok", engine: "voxcpm2", device: "cpu", version: "0.6.2" };
  assert.deepEqual(await checkVoiceStudioHealth(async (path, options) => {
    assert.equal(path, localPath + "/health");
    assert.equal(options.headers.get("xi-api-key"), local.apiKey);
    return Response.json(health);
  }, local), { ok: true, starting: false, ...health, error: null, corsHint: null });
  const starting = await checkVoiceStudioHealth(async (path, options) => {
    assert.equal(path, managedPath + "/health");
    assert.equal(new Headers(options.headers).has("xi-api-key"), false);
    return Response.json({ status: "starting", version: "0.6.2" }, { status: 503 });
  }, managed);
  assert.deepEqual(starting, {
    ok: false, starting: true, status: "starting", version: "0.6.2", device: null, engine: null, error: null, corsHint: null,
  });
  const offline = await checkVoiceStudioHealth(async () => { throw new TypeError("Failed to fetch"); }, local);
  assert.equal(offline.ok, false);
  assert.equal(offline.starting, false);
  assert.match(offline.error, /Could not reach VoiceStudio/);
  assert.ok(offline.corsHint.includes(localPath));
  assert.match(offline.corsHint, /OMNIVOICE_ALLOWED_ORIGINS.*page origin/);
  const denied = await checkVoiceStudioHealth(async () => Response.json({ error: "Sign in required" }, { status: 401 }), managed);
  assert.equal(denied.error, "Sign in required");
  assert.equal(denied.corsHint, null);
});

test("lists only the bridge voice and model fields locally and through managed fetch", async () => {
  const voice = { voice_id: "default", name: "Default", category: "premade", description: "Built in", labels: {}, preview_url: null };
  const model = { model_id: "eleven_v3", name: "v3", description: "Active", can_do_text_to_speech: true };
  for (const config of [local, managed]) {
    const prefix = config.mode === "local" ? localPath + "/elevenlabs" : managedPath;
    const fetch = async (path, options) => {
      assert.equal(new Headers(options.headers).get("xi-api-key"), config.mode === "local" ? local.apiKey : null);
      if (path === prefix + "/v1/voices") return Response.json({ voices: [{ ...voice, ignored: true }] });
      assert.equal(path, prefix + "/v1/models");
      return Response.json([{ ...model, ignored: true }]);
    };
    assert.deepEqual(await listVoiceStudioVoices(fetch, config), [voice]);
    assert.deepEqual(await listVoiceStudioModels(fetch, config), [model]);
  }
  assert.deepEqual(await listVoiceStudioVoices(async () => Response.json({ voices: [] }), local), []);
  assert.deepEqual(await listVoiceStudioModels(async () => Response.json([]), managed), []);
  await assert.rejects(listVoiceStudioModels(async () => Response.json({ models: [] }), managed), /invalid model list/);
});

test("generates an audio Blob and extracts useful upstream errors", async () => {
  const input = { voiceId: "my voice", text: "Hello", modelId: "eleven_v3", languageCode: "en", speed: 1.2, outputFormat: "wav_24000" };
  const speech = await generateVoiceStudioSpeech(async (path, options) => {
    assert.equal(path, localPath + "/elevenlabs/v1/text-to-speech/my%20voice?output_format=wav_24000");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.get("Content-Type"), "application/json");
    assert.deepEqual(JSON.parse(options.body), {
      text: "Hello", model_id: "eleven_v3", language_code: "en", voice_settings: { speed: 1.2 },
    });
    return audio();
  }, local, input);
  assert.ok(speech instanceof Blob);
  assert.equal(speech.type, "audio/mpeg");
  assert.deepEqual([...new Uint8Array(await speech.arrayBuffer())], [1, 2, 3]);
  for (const body of [{ detail: { message: "Voice missing" } }, { detail: "Voice missing" }, { error: "Voice missing" }]) {
    await assert.rejects(generateVoiceStudioSpeech(async (path, options) => {
      assert.equal(path, managedPath + "/v1/text-to-speech/default?output_format=mp3_44100_128");
      assert.deepEqual(JSON.parse(options.body), { text: "Hello" });
      return Response.json(body, { status: 404 });
    }, managed, { voiceId: "default", text: "Hello" }), { message: "Voice missing" });
  }
});

test("clones using multipart fields and returns only the voice ID", async () => {
  const file = new File(["audio"], "voice.wav", { type: "audio/wav" });
  assert.deepEqual(await cloneVoiceStudioVoice(async (path, options) => {
    assert.equal(path, localPath + "/elevenlabs/v1/voices/add");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.has("Content-Type"), false);
    assert.ok(options.body instanceof FormData);
    assert.equal(options.body.get("name"), "Narrator");
    const uploaded = options.body.get("files");
    assert.equal(uploaded.name, file.name);
    assert.equal(await uploaded.text(), "audio");
    assert.equal(options.body.get("labels"), '{"language":"en"}');
    return Response.json({ voice_id: "id", requires_verification: false });
  }, local, { name: "Narrator", file, language: "en" }), { voice_id: "id" });
  await assert.rejects(cloneVoiceStudioVoice(async (_path, options) => {
    assert.equal(options.body.has("labels"), false);
    return Response.json({});
  }, managed, { name: "Narrator", file }), /did not return a voice ID/);
});

const token = "qa_" + "a".repeat(64);
const env = {
  VOICESTUDIO_URL: "https://voice.test/studio/",
  VOICESTUDIO_API_KEY: "upstream-test-key",
  DB: { prepare(sql) {
    assert.match(sql, /FROM qa_sessions/);
    return { bind(digest) {
      assert.equal(digest, createHash("sha256").update(token).digest("hex"));
      return { first: async () => ({ 1: 1 }) };
    } };
  } },
};
function editorRequest(path, options, authenticated = true) {
  const headers = new Headers(options?.headers);
  if (authenticated) headers.set("Authorization", "Bearer " + token);
  return new Request("https://editor.test" + managedPath + path, { ...options, headers });
}

test("Worker reports configuration without secrets, and blocks unauthorized or invalid routes", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => audio());
  const status = overrides => worker.fetch(editorRequest("/status", {}, false), { ...env, ...overrides });
  assert.equal(voiceStudioPath, managedPath);
  const available = await status();
  assert.deepEqual(await available.json(), { configured: true });
  assert.equal(available.headers.get("cache-control"), "no-store");
  assert.equal(available.headers.get("x-content-type-options"), "nosniff");
  for (const base of [undefined, "", "http://voice.test", "https://user:pass@voice.test"]) {
    assert.deepEqual(await (await status({ VOICESTUDIO_URL: base })).json(), { configured: false });
  }
  const health = editorRequest("/health", {}, false);
  const rejected = await handleEditorVoiceStudio(health, env, new URL(health.url));
  assert.equal(rejected.status, 401);
  assert.equal((await worker.fetch(editorRequest("/health"), { ...env, VOICESTUDIO_URL: "" })).status, 503);
  const rawTraversal = await handleEditorVoiceStudio(editorRequest("/health"), env, {
    pathname: managedPath + "/v1/voices/../../health",
  });
  assert.equal(rawTraversal.status, 404);
  for (const path of ["/v1/voices/../../../health", "/v1/voices/%2e%2e%2fhealth", "/v1/dubbing/x/audio/en%2ffoo", "/v1/voices/" + "x".repeat(121)]) {
    assert.equal((await worker.fetch(editorRequest(path), env)).status, 404, path);
  }
  assert.equal((await worker.fetch(editorRequest("/v1/models", { method: "POST" }), env)).status, 405);
  assert.equal(upstream.mock.callCount(), 0);
});

test("Worker rejects managed cloning and dubbing without contacting VoiceStudio", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => audio());
  const upload = new FormData();
  upload.append("name", "Narrator");
  upload.append("files", new File(["reference"], "reference.wav"));
  for (const [path, options] of [
    ["/v1/voices/add", { method: "POST", body: upload }],
    ["/v1/dubbing", { method: "POST", body: upload }],
    ["/v1/dubbing/job.1"],
    ["/v1/dubbing/job.1/audio/en-US"],
  ]) {
    assert.equal((await worker.fetch(editorRequest(path, options), env)).status, 404, path);
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test("Worker proxies allowed routes with scoped headers, binary bodies, and bounded JSON", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.origin, "https://voice.test");
    assert.equal(options.headers.get("xi-api-key"), env.VOICESTUDIO_API_KEY);
    assert.equal(options.headers.has("Authorization"), false);
    assert.equal(options.redirect, "manual");
    const path = url.pathname + url.search;
    calls.push(path);
    if (options.headers.get("Content-Type") === "application/json") {
      assert.deepEqual(JSON.parse(new TextDecoder().decode(options.body)), { text: "Hello" });
      return audio();
    }
    if (options.method === "POST") {
      const upload = await new Response(options.body, { headers: options.headers }).formData();
      assert.equal(await upload.get("file").text(), "reference");
    }
    return Response.json({ success: true });
  });
  const request = (path, opts) => worker.fetch(editorRequest(path, opts), env);
  const speechPath = "/v1/text-to-speech/narrator_1/stream?output_format=mp3_44100_128";
  const headers = { "Content-Type": "application/json", "xi-api-key": "spoof" };
  assert.equal((await request(speechPath, { method: "POST", body: "x".repeat(64 * 1024 + 1), headers })).status, 413);
  assert.equal((await request(speechPath, { method: "POST", body: "not JSON", headers })).status, 400);
  const speech = await request(speechPath, { method: "POST", body: '{"text":"Hello"}', headers });
  assert.equal(speech.headers.get("content-type"), "audio/mpeg");
  assert.equal(speech.headers.get("cache-control"), "no-store");
  assert.equal(speech.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual([...new Uint8Array(await speech.arrayBuffer())], [1, 2, 3]);
  const paths = ["/v1/voices", "/v2/voices?search=narrator", "/v1/voices/narrator_1", "/v1/models"];
  for (const path of paths) assert.equal((await request(path)).status, 200);
  const upload = new FormData();
  upload.append("file", new File(["reference"], "reference.wav"));
  assert.equal((await request("/v1/speech-to-text", { method: "POST", body: upload })).status, 200);
  assert.deepEqual(calls, [speechPath, ...paths, "/v1/speech-to-text"].map(path => "/studio/elevenlabs" + path));
});

test("Worker passes through startup and compatible errors, but rejects unsafe upstream responses", async t => {
  let upstream;
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url.href, "https://voice.test/studio/health");
    return upstream;
  });
  for (const code of [302, 401, 403, 500, 503]) {
    upstream = Response.json({ error: "private upstream detail" }, { status: code });
    const response = await worker.fetch(editorRequest("/health"), env);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: "VoiceStudio is unavailable." });
  }
  upstream = new Response("<html>", { headers: { "Content-Type": "text/html" } });
  assert.equal((await worker.fetch(editorRequest("/health"), env)).status, 502);
  const startup = { status: "starting", step: "models", version: "0.6.2" };
  upstream = Response.json(startup, { status: 503 });
  const response = await worker.fetch(editorRequest("/health"), env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), startup);
  const detail = { detail: { status: "not_found", message: "Missing" } };
  upstream = Response.json(detail, { status: 404 });
  const missing = await worker.fetch(editorRequest("/health"), env);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), detail);
});

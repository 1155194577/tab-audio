import { withAIGateway } from "./ai-gateway.js";
import { ensureAccount, getAccount } from "./usage.js";
import { createVideoCues, generateVideoSlides, validVideoCues, validVideoSlides } from "./video-draft.js";
import { callVoiceTool, getVoiceTranscript, uploadVoiceFiles, VoiceAllowanceError, withCharge } from "./voice-service.js";
import { maxSeconds, readWav, VoiceError } from "./voice-wav.js";
import { transcribeWav } from "./whisper.js";

export const maxVideoFiles = 20;
export const maxOriginalBytes = 12 * 1024 * 1024;
export const videoUploadChunk = 2;
const maxChunkBytes = videoUploadChunk * (maxOriginalBytes + 44 + maxSeconds * 32_000) + 16 * 1024;
const lifetime = 7 * 86400_000;
const revisionLimit = 20;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (body, status = 200, extra) => Response.json(body, { status, headers: { ...headers, ...extra } });
const fail = (message, status, extra) => json({ error: message }, status, extra);
const notFound = () => fail("Video project or file not found.", 404);
const conflict = () => fail("The project changed in another request. Reload and try again.", 409);
const methodNotAllowed = allow => fail(`Use ${allow}.`, 405, { Allow: allow });

function writeJson(bucket, key, value, object) {
  return bucket.put(key, JSON.stringify(value), { onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: "*" } });
}

async function workspace(request) {
  const token = request.headers.get("Authorization")?.match(/^Bearer (tv_[0-9a-f]{64})$/)?.[1];
  if (!token) return null;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return `video:${Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("")}`;
}

async function readJson(request, readBody, limit) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") return null;
  const raw = await readBody(request, limit);
  if (!raw) return null;
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); } catch { return null; }
}

async function createProject(request, env, base, readBody) {
  const input = await readJson(request, readBody, 16 * 1024);
  const names = input?.names;
  if (!Array.isArray(names) || !names.length || names.length > maxVideoFiles || names.some(name =>
    typeof name !== "string" || !name.trim() || name.length > 150 || /[\u0000-\u001f]/u.test(name))) {
    return fail("Choose 1–20 files with names up to 150 characters.", 400);
  }
  const id = crypto.randomUUID();
  const project = { id, createdAt: Date.now(), files: names.map(name => ({ name })), jobs: [] };
  await writeJson(env.VOICE, `${base}/${id}/project.json`, project);
  return json({ id, files: project.files }, 201);
}

async function uploadChunk(request, env, subject, key, object, project, prefix, readBody) {
  const contentType = request.headers.get("Content-Type");
  if (!contentType?.toLowerCase().startsWith("multipart/form-data;")) return fail("Use multipart/form-data.", 415);
  const raw = await readBody(request, maxChunkBytes);
  if (!raw) return fail("Upload chunk is too large.", 413);
  let form;
  try { form = await new Response(raw, { headers: { "Content-Type": contentType } }).formData(); }
  catch { return fail("Invalid upload form.", 400); }
  const start = project.files.findIndex(file => !file.audioId && !file.error);
  const offset = form.get("offset");
  const originals = form.getAll("original");
  const waves = form.getAll("wave");
  if (start < 0 || offset !== String(start)) return conflict();
  let rejected;
  try { rejected = JSON.parse(form.get("rejected") ?? "[]"); }
  catch { return fail("Invalid rejected recordings.", 400); }
  if (!Array.isArray(rejected) || rejected.length > videoUploadChunk) return fail("Invalid rejected recordings.", 400);
  const count = originals.length + rejected.length;
  const errors = new Map();
  for (const item of rejected) {
    if (!Number.isInteger(item?.index) || item.index < 0 || item.index >= count || errors.has(item.index) ||
        typeof item.message !== "string" || !item.message.trim() || item.message.length > 200) return fail("Invalid rejected recordings.", 400);
    errors.set(item.index, item.message);
  }
  if (!count || count > videoUploadChunk || originals.length !== waves.length ||
      start + count > project.files.length || originals.some(file => !(file instanceof Blob) || !file.size || file.size > maxOriginalBytes) ||
      waves.some(file => !(file instanceof Blob) || file.size < 44 || file.size > 44 + maxSeconds * 32_000)) {
    return fail("Send up to two original files (12 MiB each) and matching 16 kHz mono WAVs (120 seconds each).", 400);
  }
  if (project.uploading > Date.now() - 300_000) return conflict();
  const reserved = await writeJson(env.VOICE, key, { ...project, uploading: Date.now() }, object);
  if (!reserved) return conflict();
  const indexes = Array.from({ length: count }, (_, i) => i).filter(i => !errors.has(i)).map(i => start + i);
  try {
    if (indexes.length) {
      const files = await Promise.all(waves.map(async (wave, i) => ({ name: project.files[indexes[i]].name, buffer: await wave.arrayBuffer() })));
      for (const { buffer } of files) {
        const { channels, rate } = readWav(buffer);
        if (channels !== 1 || rate !== 16_000) throw new VoiceError("Use 16 kHz mono WAVs for transcription.");
      }
      const account = await getAccount(env.DB, subject) ?? await ensureAccount(env.DB, subject, new Date());
      await Promise.all(originals.map((file, i) => env.VOICE.put(`${prefix}/original/${indexes[i]}`, file, { httpMetadata: { contentType: "application/octet-stream" } })));
      const batch = await uploadVoiceFiles(env, account, files);
      for (const [i, audio] of batch.audio.entries()) project.files[indexes[i]].audioId = audio.audio_id;
      project.jobs.push(batch.job_id);
    }
    for (const [index, message] of errors) project.files[start + index].error = message;
    delete project.uploading;
    if (!await writeJson(env.VOICE, key, project, reserved)) return conflict();
  } catch (error) {
    delete project.uploading;
    await writeJson(env.VOICE, key, project, reserved);
    throw error;
  }
  return json({ uploaded: originals.length }, 201);
}

async function getProject(env, subject, project, prefix) {
  const batches = await Promise.all(project.jobs.map(job_id => callVoiceTool(env, { subject }, "", "get_job_status", { job_id })));
  const byId = new Map(batches.flatMap(batch => batch.audio.map(file => [file.audio_id, file])));
  const files = await Promise.all(project.files.map(async (file, i) => {
    if (file.error) return { name: file.name, status: "rejected", error: file.error };
    const audio = byId.get(file.audioId);
    const state = audio?.status === "ready" ? await env.VOICE.get(`${prefix}/draft/${i}.json`) : null;
    const draft = await state?.json();
    return { name: file.name, status: audio?.status ?? "waiting", duration: audio?.duration, drafted: !!draft, approved: !!draft?.approved };
  }));
  return json({ id: project.id, files, expiresAt: project.createdAt + lifetime });
}

const withDraft = (words, draft) => json({ words, ...draft,
  versions: draft.versions.map(({ id, kind, createdAt }) => ({ id, kind, createdAt })),
  current: draft.versions.at(-1),
});

async function handleDraft(request, env, subject, file, duration, key, readBody) {
  const transcript = await getVoiceTranscript(env, { subject }, file.audioId);
  const words = transcript.words;
  const object = await env.VOICE.get(key);
  const draft = await object?.json();
  if (request.method === "GET") return draft ? withDraft(words, draft) : notFound();
  if (request.method !== "POST") return methodNotAllowed("GET, POST");
  const input = await readJson(request, readBody, 1024 * 1024);
  if (!input) return fail("Invalid review request.", 400);
  if (input.action === "draft") {
    if (draft) return withDraft(words, draft);
    const initial = await generateVideoSlides(withAIGateway(env, { metadata: { surface: "video-slides" } }), words, file.name);
    const state = { approved: false, revision: 1, versions: [{ ...initial, cues: createVideoCues(words), id: 1,
      kind: "Draft", createdAt: Date.now() }] };
    if (!await writeJson(env.VOICE, key, state)) return conflict();
    return withDraft(words, state);
  }
  if (!draft) return notFound();
  if (input.revision !== draft.revision) return conflict();
  const current = draft.versions.at(-1);
  let version;
  if (input.action === "edit") {
    if (!validVideoSlides(input.slides, words) || !validVideoCues(input.cues, duration)) {
      return fail("Use ordered, non-overlapping slide word ranges, supported layouts, and subtitles of at most two 42-character lines.", 400);
    }
    version = { slides: input.slides.map(({ firstWord, lastWord, title, bullets, notes, layout }) =>
      ({ firstWord, lastWord, title, bullets, notes, ...(layout === undefined ? {} : { layout }) })),
      cues: input.cues.map(({ text, start, end }) => ({ text, start, end })), generation: current.generation, kind: "Edit" };
  } else if (input.action === "revise") {
    if (typeof input.feedback !== "string" || !input.feedback.trim() || input.feedback.length > 1500) {
      return fail("Enter feedback of up to 1,500 characters.", 400);
    }
    const revised = await generateVideoSlides(withAIGateway(env, { metadata: { surface: "video-slides" } }), words, file.name, current.slides, input.feedback.trim());
    if (revised.generation !== "workers-ai") return fail("AI could not revise the slides. Your saved version is unchanged; try again or edit manually.", 502);
    version = { ...revised, cues: current.cues, kind: "Revision" };
  } else if (input.action === "restore") {
    const saved = draft.versions.find(({ id }) => id === input.version);
    if (!saved || saved.id === current.id) return fail("Select an earlier version.", 400);
    version = { ...saved, kind: `Restored version ${saved.id}` };
  } else if (input.action === "approval" && typeof input.approved === "boolean") {
    draft.approved = input.approved;
  } else return fail("Unknown review action.", 400);
  draft.revision++;
  if (version) {
    draft.versions = [...draft.versions.slice(1 - revisionLimit), { ...version, id: draft.revision, createdAt: Date.now() }];
    draft.approved = false;
  }
  if (!await writeJson(env.VOICE, key, draft, object)) return conflict();
  return withDraft(words, draft);
}

async function transcribeVideo(request, env, url, readBody, subject) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "audio/wav") {
    return fail("Use audio/wav.", 415);
  }
  const language = url.searchParams.get("language");
  if (language !== null && !/^[a-z]{2}$/u.test(language)) return fail("Invalid transcription language.", 400);
  if (!env.AI) return fail("Video transcription unavailable.", 503);
  const raw = await readBody(request, 44 + maxSeconds * 32_000);
  if (!raw) return fail("Transcription audio exceeds the upload limit.", 413);
  let duration;
  try {
    const wav = readWav(raw.slice().buffer);
    if (wav.channels !== 1 || wav.rate !== 16_000 || wav.duration > maxSeconds) {
      return fail("Use up to two minutes of mono 16 kHz PCM WAV per request.", 400);
    }
    duration = wav.duration;
  } catch (error) {
    if (!(error instanceof VoiceError || error instanceof RangeError)) throw error;
    return fail("Invalid PCM WAV audio.", 400);
  }
  try {
    const account = await getAccount(env.DB, subject) ?? await ensureAccount(env.DB, subject, new Date());
    const chunks = await withCharge(env, account, 1, async () => {
      const result = await transcribeWav(env, new Blob([raw]).stream(), language ? { language } : {});
      if (typeof result?.text !== "string") throw new Error("Invalid inference response");
      const chunks = (Array.isArray(result.segments) ? result.segments : []).flatMap(segment => {
        const text = typeof segment?.text === "string" ? segment.text.trim() : "";
        const start = Math.max(0, segment?.start);
        const end = Math.min(duration, segment?.end);
        return text && Number.isFinite(segment.start) && Number.isFinite(segment.end) && end > start ?
          [{ text, timestamp: [start, end] }] : [];
      });
      if (!chunks.length && result.text.trim()) throw new VoiceError("Transcription did not return usable timestamps.");
      return chunks;
    });
    return json({ chunks });
  } catch (error) {
    if (error instanceof VoiceAllowanceError) return fail(error.message, 429);
    return fail(error instanceof VoiceError ? error.message : "Video transcription failed. Try again.", 502);
  }
}

export async function handleVideo(request, env, url, readBody) {
  if (request.headers.has("Origin") && request.headers.get("Origin") !== url.origin) return fail("Origin not allowed.", 403);
  const subject = await workspace(request);
  if (!subject) return fail("A video workspace token is required.", 401);
  const transcribe = url.pathname === "/api/video/transcribe";
  if (!env.DB || (!transcribe && !env.VOICE)) return fail("Video workspace unavailable.", 503);
  if (request.method === "POST" && env.VIDEO_LIMIT && !(await env.VIDEO_LIMIT.limit({
    key: request.headers.get("CF-Connecting-IP") ?? "unknown",
  })).success) return fail("Video request limit reached. Try again in a minute.", 429, { "Retry-After": "60" });
  if (transcribe) return transcribeVideo(request, env, url, readBody, subject);
  const base = `voice/video/${subject.slice(6)}`;
  const [, , , id, segment, action, extra] = url.pathname.split("/");
  try {
    if (!id && url.pathname === "/api/video") return request.method === "POST" ? await createProject(request, env, base, readBody) : methodNotAllowed("POST");
    if (!uuid.test(id ?? "") || extra !== undefined) return notFound();
    const prefix = `${base}/${id}`;
    const key = `${prefix}/project.json`;
    const object = await env.VOICE.get(key);
    const project = await object?.json();
    if (!project || project.createdAt < Date.now() - lifetime) return notFound();
    if (segment === undefined) return request.method === "GET" ? await getProject(env, subject, project, prefix) : methodNotAllowed("GET");
    if (segment === "upload" && action === undefined) return request.method === "POST" ?
      await uploadChunk(request, env, subject, key, object, project, prefix, readBody) : methodNotAllowed("POST");
    if (!/^\d{1,2}$/u.test(segment)) return notFound();
    const index = Number(segment);
    const file = project.files[index];
    if (!file?.audioId) return notFound();
    if (action === "original") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      const original = await env.VOICE.get(`${prefix}/original/${index}`);
      return original ? new Response(original.body, { headers: { ...headers, "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment" } }) : notFound();
    }
    if (action !== "draft") return notFound();
    const audio = await callVoiceTool(env, { subject }, "", "get_audio", { audio_id: file.audioId });
    if (audio.status !== "ready") return fail("Wait for transcription to finish.", 409);
    return await handleDraft(request, env, subject, file, audio.duration, `${prefix}/draft/${index}.json`, readBody);
  } catch (error) {
    return error instanceof VoiceError ? fail(error.message, 400) : fail("Video workspace unavailable. Try again.", 503);
  }
}

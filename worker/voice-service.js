import { increment, refund, usageCycle } from "./usage.js";
import { alignTranscript, proposeCuts } from "./voice-transcript.js";
import { maxBatchBytes, maxFileBytes, maxSeconds, readWav, renderWavs, VoiceError } from "./voice-wav.js";
import { transcribeWav } from "./whisper.js";

const source = id => `voice/source/${id}.wav`;
const transcriptKey = id => `voice/transcript/${id}.json`;
const rendered = id => `voice/render/${id}.wav`;
const sevenDays = 7 * 86400_000;
const cutoff = () => Date.now() - sevenDays;

export class VoiceAllowanceError extends VoiceError {}

export async function withCharge(env, account, count, operation) {
  const charged = await increment(env.DB, account, new Date(), count);
  if (!charged) {
    throw new VoiceAllowanceError("Monthly plan allowance exceeded. Check Plan & billing.");
  }
  try {
    return await operation(charged);
  } catch (error) {
    await refund(env.DB, charged, count);
    throw error;
  }
}

function decodeWav(data) {
  let buffer;
  try {
    buffer = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), c => c.charCodeAt(0));
  } catch {
    throw new VoiceError("Audio must contain raw base64, not a URL, file path, or data URI.");
  }
  return buffer.buffer;
}

export async function uploadVoiceFiles(env, account, files, glossary = []) {
  const decoded = files.map(({ name, buffer }) => {
    if (buffer.byteLength > maxFileBytes) throw new VoiceError("Each WAV must be at most 8 MiB.");
    const { duration } = readWav(buffer);
    if (duration > maxSeconds) throw new VoiceError("Each WAV must be at most 120 seconds.");
    return { id: crypto.randomUUID(), name, buffer, duration };
  });
  if (decoded.reduce((sum, file) => sum + file.buffer.byteLength, 0) > maxBatchBytes) {
    throw new VoiceError("A batch must be at most 16 MiB decoded.");
  }
  return withCharge(env, account, decoded.length, async charged => {
    const batchId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO voice_batches (id, subject, created_at, cycle) VALUES (?, ?, ?, ?)")
        .bind(batchId, account.subject, Date.now(), charged.cycle),
      ...decoded.map(file => env.DB.prepare("INSERT INTO voice_audio (id, batch_id, name, duration, status) VALUES (?, ?, ?, ?, 'queued')")
        .bind(file.id, batchId, file.name, file.duration)),
    ]);
    try {
      await Promise.all(decoded.map(file => env.VOICE.put(source(file.id), file.buffer)));
      await env.VOICE_JOBS.sendBatch(decoded.map(file => ({ body: { id: file.id, duration: file.duration, glossary } })));
    } catch {
      await env.DB.prepare("UPDATE voice_audio SET status = 'failed' WHERE batch_id = ? AND status = 'queued'").bind(batchId).run();
      throw new VoiceError("Could not queue transcription. Check list_audio for the failed batch.");
    }
    return { job_id: batchId, status: "queued", audio: decoded.map(file => ({ audio_id: file.id, name: file.name })) };
  });
}

async function failJob(env, id) {
  // Refund the cycle that was actually charged at upload time. `accounts.cycle`
  // only moves on the next upload, so recomputing it here would refund a
  // different cycle after a monthly rollover.
  const row = await env.DB.prepare(
    "SELECT b.subject, b.cycle, a.created_at FROM voice_audio v JOIN voice_batches b ON b.id = v.batch_id JOIN accounts a ON a.subject = b.subject WHERE v.id = ?",
  ).bind(id).first();
  if (!row) return;
  const cycle = row.cycle ?? usageCycle(row.created_at, new Date()).cycle;
  // One batch is one D1 transaction: the status flip and the refund commit
  // together, and `changes()` makes the refund run only when the flip
  // actually happened, so a redelivery cannot refund twice.
  await env.DB.batch([
    env.DB.prepare("UPDATE voice_audio SET status = 'failed', refunded = 1 WHERE id = ? AND status IN ('queued', 'processing') AND refunded = 0")
      .bind(id),
    env.DB.prepare("UPDATE accounts SET used = MAX(0, used - 1) WHERE changes() = 1 AND subject = ? AND cycle = ?")
      .bind(row.subject, cycle),
  ]);
}

export async function consumeVoiceJobs(batch, env) {
  for (const message of batch.messages) {
    const { id, glossary, duration } = message.body;
    try {
      const row = await env.DB.prepare("UPDATE voice_audio SET status = 'processing' WHERE id = ? AND status IN ('queued', 'processing') RETURNING id")
        .bind(id).first();
      if (row) {
        const wav = await env.VOICE.get(source(id));
        if (!wav) throw new VoiceError("Source audio not found.");
        const options = {};
        if (glossary.length) options.initial_prompt = `Expected terms and names: ${glossary.join(", ")}.`;
        const result = await transcribeWav(env, wav.body, options);
        if (typeof result?.text !== "string") throw new VoiceError("Unexpected transcription response.");
        const aligned = alignTranscript(result, duration, glossary);
        await env.VOICE.put(transcriptKey(id), JSON.stringify(aligned), {
          onlyIf: new Headers({ "If-None-Match": "*" }),
        });
        // A duplicate delivery may already have failed (and refunded) this job; the saved
        // transcript still wins, so re-charge that refund and publish it.
        await env.DB.batch([
          env.DB.prepare("UPDATE accounts SET used = used + 1 WHERE (subject, cycle) = (SELECT b.subject, COALESCE(b.cycle, a.cycle) FROM voice_audio v JOIN voice_batches b ON b.id = v.batch_id JOIN accounts a ON a.subject = b.subject WHERE v.id = ? AND v.status = 'failed' AND v.refunded = 1)")
            .bind(id),
          env.DB.prepare("UPDATE voice_audio SET status = 'ready', refunded = 0 WHERE id = ? AND status IN ('processing', 'failed')").bind(id),
        ]);
      }
      message.ack();
    } catch (error) {
      if (message.attempts < 3 && !(error instanceof VoiceError)) {
        message.retry({ delaySeconds: 30 });
      } else {
        await failJob(env, id);
        message.ack();
      }
    }
  }
}

async function list(env, account, { offset = 0, limit = 20 }) {
  const { results } = await env.DB.prepare(
    "SELECT a.id AS audio_id, a.batch_id AS job_id, a.name, a.duration, a.status FROM voice_audio a JOIN voice_batches b ON b.id = a.batch_id WHERE b.subject = ? AND b.created_at > ? ORDER BY b.created_at DESC, a.id LIMIT ? OFFSET ?",
  ).bind(account.subject, cutoff(), limit + 1, offset).all();
  return { audio: results.slice(0, limit), next_offset: results.length > limit ? offset + limit : null };
}

async function status(env, account, { job_id }) {
  const { results: audio } = await env.DB.prepare(
    "SELECT a.id AS audio_id, a.name, a.duration, a.status FROM voice_audio a JOIN voice_batches b ON b.id = a.batch_id WHERE b.id = ? AND b.subject = ? AND b.created_at > ? ORDER BY a.rowid",
  ).bind(job_id, account.subject, cutoff()).all();
  if (!audio.length) throw new VoiceError("Job not found.");
  const state = audio.every(file => file.status === "ready") ? "ready" :
    audio.every(file => file.status === "failed") ? "failed" :
    audio.every(file => ["failed", "ready"].includes(file.status)) ? "partial" :
    audio.every(file => file.status === "queued") ? "queued" : "processing";
  return { job_id, status: state, audio };
}

async function getAudio(env, account, id) {
  const row = await env.DB.prepare(
    "SELECT a.id AS audio_id, a.batch_id AS job_id, a.name, a.duration, a.status FROM voice_audio a JOIN voice_batches b ON b.id = a.batch_id WHERE a.id = ? AND b.subject = ? AND b.created_at > ?",
  ).bind(id, account.subject, cutoff()).first();
  if (!row) throw new VoiceError("Audio not found.");
  return row;
}

async function getTranscript(env, row) {
  if (row.status !== "ready") throw new VoiceError("Transcript not ready. Check get_job_status.");
  const object = await env.VOICE.get(transcriptKey(row.audio_id));
  if (!object) throw new VoiceError("Transcript not found.");
  return object.json();
}

export async function getVoiceTranscript(env, account, id) {
  return getTranscript(env, await getAudio(env, account, id));
}

async function loadWav(env, row) {
  const object = await env.VOICE.get(source(row.audio_id));
  if (!object) throw new VoiceError("Source WAV not found.");
  return readWav(await object.arrayBuffer());
}

async function output(env, account, origin, wav) {
  return withCharge(env, account, 1, async () => {
    const id = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    const expires = Date.now() + 15 * 60_000;
    await env.VOICE.put(rendered(id), wav.buffer);
    await env.DB.prepare("INSERT INTO voice_downloads (id, subject, expires_at) VALUES (?, ?, ?)")
      .bind(id, account.subject, expires).run();
    return { download_url: `${origin}/api/voice/download/${id}`, expires_at: new Date(expires).toISOString(), duration: wav.duration };
  });
}

export async function downloadVoice(request, env, id) {
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { ...headers, Allow: "GET" } });
  if (!/^[0-9a-f-]{72}$/.test(id)) return new Response(null, { status: 404, headers });
  const row = await env.DB.prepare("SELECT id FROM voice_downloads WHERE id = ? AND expires_at > ?").bind(id, Date.now()).first();
  const object = row && await env.VOICE.get(rendered(id));
  return object ? new Response(object.body, { headers: {
    ...headers, "Content-Type": "audio/wav", "Content-Disposition": 'attachment; filename="tab-audio-edited.wav"',
  } }) : new Response(null, { status: 404, headers });
}

export async function callVoiceTool(env, account, origin, name, args) {
  if (name === "upload_audio_batch") return uploadVoiceFiles(env, account,
    args.files.map(({ name, wav_base64 }) => ({ name, buffer: decodeWav(wav_base64) })), args.glossary);
  if (name === "get_job_status") return status(env, account, args);
  if (name === "list_audio") return list(env, account, args);
  if (name === "merge_audio") {
    const rows = await Promise.all(args.audio_ids.map(id => getAudio(env, account, id)));
    const clips = await Promise.all(rows.map(row => loadWav(env, row)));
    return output(env, account, origin, renderWavs(clips));
  }
  const row = await getAudio(env, account, args.audio_id);
  if (name === "get_audio") return row;
  if (name === "get_transcript") {
    const { words, pauses, ...metadata } = await getTranscript(env, row);
    const { after_word_id = 0, limit = 100 } = args;
    if (after_word_id > words.length) throw new VoiceError("Unknown cursor word ID.");
    const end = after_word_id + limit;
    return { ...metadata, words: words.slice(after_word_id, end),
      pauses: pauses.filter(p => p.after_word_id === null ? end >= words.length : p.after_word_id > after_word_id && p.after_word_id <= end),
      next_after_word_id: end < words.length ? end : null };
  }
  if (name === "propose_cuts") {
    const { pause_seconds = 0.75, keep_seconds = 0.25, protect_word_ids = [] } = args;
    if (keep_seconds >= pause_seconds) throw new VoiceError("keep_seconds must be less than pause_seconds.");
    const edits = proposeCuts(await getTranscript(env, row), args.kinds, pause_seconds, keep_seconds, protect_word_ids);
    const offset = args.offset ?? 0;
    return { audio_id: row.audio_id, edits: edits.slice(offset, offset + 100), next_offset: offset + 100 < edits.length ? offset + 100 : null,
      note: "Review all cuts before rendering. Transcription can omit fillers and misalign words." };
  }
  let cuts = args.cuts;
  if (name === "cut_words") {
    const { words } = await getTranscript(env, row);
    cuts = args.ranges.map(range => {
      const start = words[range.first_word_id - 1], end = words[range.last_word_id - 1];
      if (!start || !end || end.id < start.id) throw new VoiceError("Use valid first and last word IDs in ascending order.");
      return { start: start.start, end: end.end };
    });
  }
  return output(env, account, origin, renderWavs([await loadWav(env, row)], cuts));
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../worker/index.js";
import { manageKey } from "../worker/mcp-keys.js";
import { proposeCuts } from "../worker/voice-transcript.js";
import { readWav, renderWavs } from "../worker/voice-wav.js";

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  for (const name of ["0001_accounts", "0002_voice_mcp", "0003_voice_refund_cycle"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), "utf8"));
  }
  const objects = new Map();
  const jobs = [];
  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { bind(...values) {
        const args = sql.includes("?1") ? [Object.fromEntries(values.map((value, i) => [String(i + 1), value]))] : values;
        return { first: async () => statement.get(...args), run: async () => statement.run(...args),
          all: async () => ({ results: statement.all(...args) }) };
      } };
    },
    batch: statements => Promise.all(statements.map(statement => statement.run())),
  };
  const VOICE = {
    put: async (key, value, options) => {
      if (options?.onlyIf.get("If-None-Match") === "*" && objects.has(key)) return null;
      return objects.set(key, new Response(value));
    },
    get: async key => objects.get(key)?.clone(),
  };
  const env = {
    DB, VOICE, VOICE_JOBS: { sendBatch: async items => jobs.push(...items) },
    AI: { run: async (model, options) => {
      assert.equal(model, "@cf/openai/whisper-large-v3-turbo");
      assert.match(options.initial_prompt, /Authgear/);
      assert.equal(options.audio.contentType, "audio/wav");
      return { text: "Um, Authgear works.", segments: [{ avg_logprob: -0.2, words: [
        { word: "Um,", start: 0.1, end: 0.2 },
        { word: "Authgear", start: 0.19, end: 0.4, probability: 0.9 },
        { word: "works.", start: 1.4, end: 1.7 },
      ] }] };
    } },
  };
  return { sqlite, jobs, env };
}

const origin = "https://app.test";
const wav = renderWavs([{ channels: 1, rate: 8000, samples: new Int16Array(16000).fill(400), duration: 2 }]).buffer;
const base64 = Buffer.from(wav).toString("base64");

function client(env, key, room = "") {
  return (method, params, { id = 1, ...headers } = {}) => worker.fetch(new Request(origin + "/mcp" + (room ? `?room=${room}` : ""), {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: id === false ? undefined : id, method, params }),
  }), env);
}

async function result(response) {
  assert.equal(response.status, 200);
  const { result, error } = await response.json();
  assert.equal(error, undefined);
  return result;
}

test("MCP sends a captured frame as JPEG content and keeps frame stats as structured text", async () => {
  const { env, sqlite } = fixture();
  sqlite.exec(readFileSync(new URL("../migrations/0004_edit_log.sql", import.meta.url), "utf8"));
  sqlite.prepare("INSERT INTO accounts (subject, created_at, used) VALUES (?, ?, ?)").run("editor", new Date().toISOString(), 0);
  const { key } = await manageKey(env.DB, "editor", "POST");
  const roomId = "r_" + "a".repeat(32);
  env.VIDEO_COLLAB_ROOMS = { getByName: name => {
    assert.equal(name, roomId);
    return { fetch: async request => {
      assert.equal((await request.json()).tool, "capture_frame");
      return Response.json({ result: { frames: [{ time: 2 }], image: { dataUrl: "data:image/jpeg;base64,/9j/", mimeType: "image/jpeg" } } });
    } };
  } };
  const capture = await result(await client(env, key, roomId)("tools/call", { name: "capture_frame", arguments: { time: 2 } }));
  assert.deepEqual(capture.structuredContent, { result: { frames: [{ time: 2 }] } });
  assert.deepEqual(capture.content, [
    { type: "text", text: JSON.stringify(capture.structuredContent) },
    { type: "image", data: "/9j/", mimeType: "image/jpeg" },
  ]);
  sqlite.close();
});

test("MCP reports failed video edit operations without hiding the batch results", async () => {
  const { env, sqlite } = fixture();
  sqlite.exec(readFileSync(new URL("../migrations/0004_edit_log.sql", import.meta.url), "utf8"));
  sqlite.prepare("INSERT INTO accounts (subject, created_at, used) VALUES (?, ?, ?)").run("editor", new Date().toISOString(), 0);
  const { key } = await manageKey(env.DB, "editor", "POST");
  const send = client(env, key, "r_" + "a".repeat(32));
  const operations = [
    { action: "volume", clipId: "c1", volume: 0.5 },
    { action: "delete", clipId: "c2" },
  ];
  for (const deletionAllowed of [false, true]) {
    const body = { result: { results: [
      { name: "set_clip_volume", ok: true },
      { name: "remove_clip", ok: deletionAllowed, ...(deletionAllowed ? {} : { error: "The user did not allow this delete." }) },
    ] } };
    env.VIDEO_COLLAB_ROOMS = { getByName: () => ({ fetch: async request => {
      const { tool, calls } = await request.json();
      assert.equal(tool, "run_tools");
      assert.deepEqual(calls.map(call => call.name), ["set_clip_volume", "remove_clip"]);
      return Response.json(body);
    } }) };
    const edit = await result(await send("tools/call", { name: "edit_timeline", arguments: { operations } }));
    assert.equal(edit.isError, deletionAllowed ? undefined : true);
    assert.deepEqual(edit.structuredContent, body);
    assert.deepEqual(edit.content, [{ type: "text", text: JSON.stringify(body) }]);
  }
  sqlite.close();
});

test("MCP batch queues, isolates sources, aligns words, proposes and renders cuts, and charges the shared plan", async () => {
  const { env, sqlite, jobs } = fixture();
  const create = sqlite.prepare("INSERT INTO accounts (subject, created_at, used) VALUES (?, ?, ?)");
  create.run("editor", new Date().toISOString(), 47);
  create.run("other", new Date().toISOString(), 0);
  const { key } = await manageKey(env.DB, "editor", "POST");
  const own = client(env, key);
  const other = client(env, (await manageKey(env.DB, "other", "POST")).key);
  const tool = async (send, name, args) => result(await send("tools/call", { name, arguments: args }));

  assert.equal((await own("initialize", { protocolVersion: "2025-11-25" }, { Origin: "https://wrong.test" })).status, 403);
  assert.equal((await client(env, "")("tools/list")).status, 401);
  assert.deepEqual((await result(await own("initialize", { protocolVersion: "2025-03-26" }))).capabilities, { tools: {}, prompts: {} });
  assert.equal((await own("notifications/initialized", {}, { id: false })).status, 202);
  const list = await result(await own("tools/list"));
  assert.equal(list.tools.filter(({ name }) => !name.startsWith("campus_")).length, 16);
  assert.deepEqual(list.tools.filter(({ name }) => name.startsWith("campus_")).map(({ name }) => name), [
    "campus_search_curriculum", "campus_generate_storyboard", "campus_adapt_platform",
    "campus_broadcast", "campus_render_vertical", "campus_produce",
  ]);
  const draft = (await tool(own, "campus_generate_storyboard", { input: "等值分數" })).structuredContent;
  assert.equal(draft.audit[0].status, "verified");
  const edition = (await tool(own, "campus_adapt_platform", { storyboard: draft, platform: "bilibili" })).structuredContent;
  assert.equal((await tool(own, "campus_broadcast", { edition, approved: false })).isError, true);
  assert.equal((await tool(own, "campus_render_vertical", { broadcast: { edition } })).isError, true);
  const broadcast = (await tool(own, "campus_broadcast", { edition, presenter: "indigo", approved: true })).structuredContent;
  const render = (await tool(own, "campus_render_vertical", { broadcast })).structuredContent;
  assert.deepEqual([render.width, render.height, render.edition.seconds, render.presenter], [720, 1280, 135, "indigo"]);
  assert.equal((await result(await own("prompts/list"))).prompts.length, 4);
  const names = Array.from({ length: 2 }, (_, i) => ({ name: `part${i + 1}.wav`, wav_base64: base64 }));
  const { structuredContent: batch } = await tool(own, "upload_audio_batch", { files: names, glossary: ["Authgear"] });
  assert.equal(jobs.length, 2);
  assert.equal((await tool(other, "get_job_status", { job_id: batch.job_id })).isError, true);
  const { audio_id } = batch.audio[0];
  assert.equal((await tool(other, "get_audio", { audio_id })).isError, true);
  assert.equal((await tool(own, "get_job_status", { job_id: batch.job_id })).structuredContent.status, "queued");
  let acks = 0;
  await worker.queue({ messages: jobs.map(job => ({ body: job.body, attempts: 1,
    retry: () => assert.fail("unexpected retry"), ack: () => acks++ })) }, env);
  assert.equal(acks, 2);
  assert.equal((await tool(own, "get_job_status", { job_id: batch.job_id })).structuredContent.status, "ready");
  const transcript = (await tool(own, "get_transcript", { audio_id })).structuredContent;
  assert.deepEqual(transcript.glossary, ["Authgear"]);
  assert.deepEqual(transcript.words.map(({ id, start, confidence_source }) => [id, start, confidence_source]),
    [[1, 0.1, "segment_estimate"], [2, 0.2, "word"], [3, 1.4, "segment_estimate"]]);
  assert.ok(transcript.pauses.some(pause => pause.before_word_id === 2 && pause.after_word_id === 3));
  const { edits } = (await tool(own, "propose_cuts", { audio_id, kinds: ["fillers", "pauses"] })).structuredContent;
  assert.equal(edits[0].first_word_id, 1);
  assert.match(edits[1].reason, /Gap between/);
  const cut = (await tool(own, "cut_words", { audio_id, ranges: [{ first_word_id: 1, last_word_id: 1 }] })).structuredContent;
  const downloaded = await worker.fetch(new Request(cut.download_url), env);
  assert.equal(downloaded.headers.get("Content-Type"), "audio/wav");
  assert.equal(readWav(await downloaded.arrayBuffer()).duration, 1.892);
  assert.equal(sqlite.prepare("SELECT used FROM accounts WHERE subject = 'editor'").get().used, 50);
  assert.match((await tool(own, "upload_audio_batch", { files: names })).content[0].text, /allowance exceeded/);
  sqlite.exec("UPDATE voice_downloads SET expires_at = 1");
  assert.equal((await worker.fetch(new Request(cut.download_url), env)).status, 404);
  const rotated = await manageKey(env.DB, "editor", "POST");
  assert.notEqual(rotated.key, key);
  assert.equal((await own("tools/list")).status, 401);
  await manageKey(env.DB, "editor", "DELETE");
  assert.equal((await client(env, rotated.key)("tools/list")).status, 401);
  sqlite.close();
});

test("propose_cuts mirrors the desktop detector: retakes, extended fillers, contextual patterns", () => {
  const words = [
    { id: 1, text: "So,", start: 0.0, end: 0.3, confidence: null },
    { id: 2, text: "like,", start: 0.31, end: 0.5, confidence: 0.9 },
    { id: 3, text: "this", start: 0.51, end: 0.8, confidence: null },
    { id: 4, text: "like", start: 1.0, end: 1.2, confidence: null },
    { id: 5, text: "this", start: 1.21, end: 1.5, confidence: null },
    { id: 6, text: "er", start: 1.6, end: 1.7, confidence: 0.8 },
    { id: 7, text: "Fine.", start: 1.71, end: 1.95, confidence: null },
    { id: 8, text: "you", start: 1.96, end: 2.06, confidence: null },
    { id: 9, text: "know,", start: 2.07, end: 2.2, confidence: null },
  ];
  const transcript = { words, pauses: [] };
  const retake = { audio_id: "a", edits: proposeCuts(transcript, ["retakes"], 0.75, 0.25, []) }.edits;
  assert.deepEqual(retake.map(edit => [edit.first_word_id, edit.last_word_id]), [[2, 3]]);
  assert.match(retake[0].reason, /retake/);
  assert.equal(retake[0].end, 1.0, "removes through the second attempt's start");

  const both = proposeCuts(transcript, ["fillers", "retakes"], 0.75, 0.25, []);
  assert.deepEqual(both.map(edit => [edit.first_word_id, edit.last_word_id, edit.reason]),
    [[2, 3, both[0].reason], [6, 6, both[1].reason], [8, 9, both[2].reason]],
    "retake takes precedence over the 'like' filler pattern");

  const fillers = proposeCuts(transcript, ["fillers"], 0.75, 0.25, []);
  assert.deepEqual(fillers.map(edit => edit.first_word_id), [6, 8], "'er' recognized; retake halves skipped");
  assert.equal(fillers[1].last_word_id, 9, "'you know,' removed as one edit");

  const pauses = proposeCuts({ words, pauses: [{ start: 1.5, end: 1.6 }] }, ["pauses"], 0.05, 0.0, []);
  assert.equal(pauses.length, 1);
  assert.match(pauses[0].reason, /Gap between/);

  const protectedFillers = proposeCuts(transcript, ["fillers"], 0.75, 0.25, [6]);
  assert.deepEqual(protectedFillers.map(edit => edit.first_word_id), [8]);

  assert.deepEqual(proposeCuts(transcript, ["retakes"], 0.75, 0.25, [2]), [], "a protected word blocks the retake");

  const cjk = ["我们", "今天", "去", "公园"].map((text, index) => ({ id: index + 1, text, start: index * 0.5, end: index * 0.5 + 0.4, confidence: null }));
  assert.deepEqual(proposeCuts({ words: cjk, pauses: [] }, ["retakes"], 0.75, 0.25, []).map(edit => edit.first_word_id), [],
    "distinct non-Latin words are not treated as empty, identical tokens");
});

test("WAV edits merge overlapping ranges, support ordered joins, and reject total deletion", () => {
  const clip = readWav(wav);
  assert.equal(renderWavs([clip], [{ start: 0.1, end: 0.4 }, { start: 0.15, end: 0.5 }]).duration, 1.592);
  const next = { ...clip, samples: new Int16Array(clip.samples.length).fill(-400) };
  const merged = readWav(renderWavs([next, clip]).buffer);
  assert.equal(merged.duration, 3.992);
  assert.equal(merged.samples[0], -400);
  assert.equal(merged.samples.at(-1), 400);
  assert.throws(() => renderWavs([clip], [{ start: 0, end: 2 }]), /entire clip/);
});

test("failed source storage, queue submission, and download registration do not spend credits", async () => {
  const { env, sqlite } = fixture();
  sqlite.prepare("INSERT INTO accounts (subject, created_at, used) VALUES (?, ?, 10)").run("editor", new Date().toISOString());
  const own = client(env, (await manageKey(env.DB, "editor", "POST")).key);
  const call = async (name, args) => result(await own("tools/call", { name, arguments: args }));
  const upload = () => call("upload_audio_batch", { files: [{ name: "part.wav", wav_base64: base64 }] });
  const used = () => sqlite.prepare("SELECT used FROM accounts WHERE subject = 'editor'").get().used;
  const put = env.VOICE.put, sendBatch = env.VOICE_JOBS.sendBatch;
  env.VOICE.put = async () => { throw new Error("R2 write failed"); };
  assert.equal((await upload()).isError, true);
  assert.equal(used(), 10, "R2 write failure");
  env.VOICE.put = put;
  env.VOICE_JOBS.sendBatch = async () => { throw new Error("Queue unavailable"); };
  assert.equal((await upload()).isError, true);
  assert.equal(used(), 10, "queue failure");
  env.VOICE_JOBS.sendBatch = sendBatch;
  const { structuredContent: batch } = await upload();
  assert.equal(used(), 11);
  sqlite.exec("CREATE TRIGGER fail_download BEFORE INSERT ON voice_downloads BEGIN SELECT RAISE(ABORT, 'D1 write failed'); END");
  assert.equal((await call("cut_audio", { audio_id: batch.audio[0].audio_id, cuts: [{ start: 0, end: 0.1 }] })).isError, true);
  assert.equal(used(), 11, "download registration failure");
  sqlite.close();
});

test("a transcription that ultimately fails refunds the uploaded credit, but retries and ready jobs do not", async () => {
  const { env, sqlite, jobs } = fixture();
  sqlite.prepare("INSERT INTO accounts (subject, created_at, used) VALUES (?, ?, 10)").run("editor", new Date().toISOString());
  const own = client(env, (await manageKey(env.DB, "editor", "POST")).key);
  const call = async (name, args) => result(await own("tools/call", { name, arguments: args }));
  const used = () => sqlite.prepare("SELECT used FROM accounts WHERE subject = 'editor'").get().used;
  const status = id => sqlite.prepare("SELECT status FROM voice_audio WHERE id = ?").get(id).status;
  const upload = async (glossary = []) => (await call("upload_audio_batch", { files: [{ name: "part.wav", wav_base64: base64 }], glossary })).structuredContent;
  const deliver = (job, attempts, { retry, ack }) => worker.queue({ messages: [{ body: job.body, attempts, retry, ack }] }, env);
  const transcribe = env.AI.run;

  const { audio: [first] } = await upload();
  assert.equal(used(), 11);
  env.AI.run = async () => { throw new Error("transcription unavailable"); };
  let retries = 0, acks = 0;
  await deliver(jobs[0], 1, { retry: () => retries++, ack: () => assert.fail("unexpected ack") });
  assert.equal(retries, 1);
  assert.equal(used(), 11, "retry does not refund");
  await deliver(jobs[0], 3, { retry: () => assert.fail("unexpected retry"), ack: () => acks++ });
  assert.equal(acks, 1);
  assert.equal(status(first.audio_id), "failed");
  assert.equal(used(), 10, "final failure refunds");
  await deliver(jobs[0], 3, { retry: () => assert.fail("unexpected retry"), ack: () => acks++ });
  assert.equal(used(), 10, "an already-failed job is not refunded twice");

  env.AI.run = transcribe;
  const { audio: [second] } = await upload(["Authgear"]);
  assert.equal(used(), 11);
  await deliver(jobs[1], 1, { retry: () => assert.fail("unexpected retry"), ack: () => acks++ });
  assert.equal(status(second.audio_id), "ready");
  env.AI.run = async () => { throw new Error("transcription unavailable"); };
  await deliver(jobs[1], 3, { retry: () => assert.fail("unexpected retry"), ack: () => acks++ });
  assert.equal(used(), 11, "an already-ready job is not refunded");
  sqlite.close();
});

test("a failed job refunds the cycle it was charged in, not the account's current cycle", async () => {
  const { env, sqlite, jobs } = fixture();
  const created = new Date();
  created.setUTCMonth(created.getUTCMonth() - 2);
  sqlite.prepare("INSERT INTO accounts (subject, created_at, used) VALUES (?, ?, 0)").run("editor", created.toISOString());
  const own = client(env, (await manageKey(env.DB, "editor", "POST")).key);
  const call = async (name, args) => result(await own("tools/call", { name, arguments: args }));
  const used = () => sqlite.prepare("SELECT used FROM accounts WHERE subject = 'editor'").get().used;
  const { audio: [first] } = (await call("upload_audio_batch", { files: [{ name: "part.wav", wav_base64: base64 }] })).structuredContent;
  const { cycle } = sqlite.prepare("SELECT cycle FROM voice_batches WHERE id = (SELECT batch_id FROM voice_audio WHERE id = ?)").get(first.audio_id);
  assert.equal(used(), 1);
  // A newer upload has already moved the account to the next cycle.
  sqlite.prepare("UPDATE accounts SET cycle = ?, used = 4").run(cycle + 1);
  env.AI.run = async () => { throw new Error("transcription unavailable"); };
  await worker.queue({ messages: [{ body: jobs[0].body, attempts: 3, retry: () => assert.fail("unexpected retry"), ack: () => {} }] }, env);
  assert.equal(used(), 4, "the refund must not touch the newer cycle");
  assert.equal(sqlite.prepare("SELECT refunded FROM voice_audio WHERE id = ?").get(first.audio_id).refunded, 1);
  sqlite.close();
});

test("a transcript saved after a duplicate delivery failed the job is still published and re-charged", async () => {
  const { env, sqlite, jobs } = fixture();
  sqlite.prepare("INSERT INTO accounts (subject, created_at) VALUES (?, ?)").run("editor", new Date().toISOString());
  const own = client(env, (await manageKey(env.DB, "editor", "POST")).key);
  const call = async (name, args) => result(await own("tools/call", { name, arguments: args }));
  const used = () => sqlite.prepare("SELECT used FROM accounts WHERE subject = 'editor'").get().used;
  const { audio: [first] } = (await call("upload_audio_batch", { files: [{ name: "part.wav", wav_base64: base64 }], glossary: ["Authgear"] })).structuredContent;
  assert.equal(used(), 1);
  const transcribe = env.AI.run;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  env.AI.run = async (...args) => { await gate; return transcribe(...args); };
  const slow = worker.queue({ messages: [{ body: jobs[0].body, attempts: 1, retry: () => assert.fail("unexpected retry"), ack: () => {} }] }, env);
  await new Promise(resolve => setTimeout(resolve, 10));
  env.AI.run = async () => { throw new Error("transcription unavailable"); };
  await worker.queue({ messages: [{ body: jobs[0].body, attempts: 3, retry: () => assert.fail("unexpected retry"), ack: () => {} }] }, env);
  assert.equal(used(), 0, "the failed duplicate refunds");
  release();
  await slow;
  const row = sqlite.prepare("SELECT status, refunded FROM voice_audio WHERE id = ?").get(first.audio_id);
  assert.deepEqual({ ...row }, { status: "ready", refunded: 0 });
  assert.equal(used(), 1, "publishing the transcript re-charges the refund");
  sqlite.close();
});

test("overlapping queue deliveries cannot change published word IDs", async () => {
  const { env, sqlite, jobs } = fixture();
  sqlite.prepare("INSERT INTO accounts (subject, created_at) VALUES (?, ?)").run("editor", new Date().toISOString());
  const own = client(env, (await manageKey(env.DB, "editor", "POST")).key);
  const call = async (name, args) => result(await own("tools/call", { name, arguments: args }));
  const { structuredContent: batch } = await call("upload_audio_batch", { files: [{ name: "part.wav", wav_base64: base64 }] });
  const { audio_id } = batch.audio[0];
  const firstStarted = Promise.withResolvers(), firstResult = Promise.withResolvers();
  let runs = 0, acks = 0;
  const alignment = (word, start) => ({ text: word, segments: [{ words: [{ word, start, end: start + 0.2 }] }] });
  env.AI.run = async () => {
    if (++runs === 1) {
      firstStarted.resolve();
      return firstResult.promise;
    }
    return alignment("original", 0.1);
  };
  const delivery = () => worker.queue({ messages: [{ body: jobs[0].body, attempts: 1,
    retry: () => assert.fail("unexpected retry"), ack: () => acks++ }] }, env);
  const slow = delivery();
  await firstStarted.promise;
  await delivery();
  const read = async () => (await call("get_transcript", { audio_id })).structuredContent.words;
  const published = await read();
  assert.equal(published[0].text, "original");
  firstResult.resolve(alignment("different", 0.6));
  await slow;
  await delivery();
  assert.deepEqual(await read(), published);
  assert.equal(runs, 2);
  assert.equal(acks, 3);
  sqlite.close();
});

test("accepts extensible 16-bit PCM WAVs but rejects non-PCM subformats", () => {
  const extensible = Buffer.alloc(wav.byteLength + 24);
  Buffer.from(wav).copy(extensible, 0, 0, 36);
  Buffer.from(wav).copy(extensible, 60, 36);
  extensible.writeUInt32LE(extensible.length - 8, 4);
  extensible.writeUInt32LE(40, 16);
  extensible.writeUInt16LE(0xfffe, 20);
  extensible.writeUInt16LE(22, 36);
  extensible.writeUInt16LE(16, 38);
  extensible.writeUInt32LE(4, 40);
  Buffer.from("0100000000001000800000aa00389b71", "hex").copy(extensible, 44);
  assert.deepEqual(readWav(extensible.buffer), readWav(wav));
  extensible[44] = 3;
  assert.throws(() => readWav(extensible.buffer), /Only 16-bit PCM/);
});

test("supports legacy JSON-RPC batches and returns no response for notifications", async () => {
  const { env, sqlite } = fixture();
  sqlite.prepare("INSERT INTO accounts (subject, created_at) VALUES (?, ?)").run("editor", new Date().toISOString());
  const { key } = await manageKey(env.DB, "editor", "POST");
  const send = (messages, version) => worker.fetch(new Request(origin + "/mcp", { method: "POST", headers: {
    "Content-Type": "application/json", Authorization: `Bearer ${key}`,
    ...(version && { "MCP-Protocol-Version": version }),
  }, body: JSON.stringify(messages) }), env);
  const notification = { jsonrpc: "2.0", method: "notifications/initialized" };
  const ping = { jsonrpc: "2.0", method: "ping", id: 2 };
  const batch = [notification, ping, false, { jsonrpc: "2.0", method: "tools/list", id: "tools" }];
  const response = await send(batch, "2025-03-26");
  assert.equal(response.status, 200);
  const [pong, invalid, discovery] = await response.json();
  assert.deepEqual(pong, { jsonrpc: "2.0", id: 2, result: {} });
  assert.equal(invalid.error.code, -32600);
  assert.equal(discovery.id, "tools");
  assert.equal(discovery.result.tools.length, 22);
  const accepted = await send([notification, notification]);
  assert.equal(accepted.status, 202);
  assert.equal(await accepted.text(), "");
  assert.equal((await send([], "2025-03-26")).status, 400);
  assert.equal((await send([ping], "2025-06-18")).status, 400);
  sqlite.close();
});

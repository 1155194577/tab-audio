import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { clientID, issuer } from "../worker/auth.js";
import worker, { VideoEditorRoom } from "../worker/index.js";
import { storageLimits, storagePartSize, sweepMediaStorage } from "../worker/media-storage.js";

const origin = "https://tab-audio.test";
const day = 86400_000;

function database() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of ["0001_accounts.sql", "0005_media_storage.sql"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
  }
  const statement = (sql, params = []) => ({
    bind: (...next) => statement(sql, next),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } }),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
  });
  return { sqlite, DB: { prepare: sql => statement(sql), batch: async list => Promise.all(list.map(item => item.run())) } };
}

function bucket() {
  const objects = new Map();
  const uploads = new Map();
  const metadata = new Map();
  let next = 0;
  const handle = (key, uploadId) => ({
    uploadId,
    async uploadPart(partNumber, data) {
      const upload = uploads.get(uploadId);
      if (!upload) throw new Error("aborted");
      upload.parts.set(partNumber, new Uint8Array(data));
      return { partNumber, etag: `etag-${partNumber}` };
    },
    async complete(parts) {
      const upload = uploads.get(uploadId);
      if (!upload) throw new Error("aborted");
      const chunks = parts.map(part => upload.parts.get(part.partNumber));
      const data = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
      let offset = 0;
      for (const chunk of chunks) data.set(chunk, offset), offset += chunk.byteLength;
      objects.set(key, data);
      metadata.set(key, upload.customMetadata);
      uploads.delete(uploadId);
      return { size: data.byteLength };
    },
    async abort() { uploads.delete(uploadId); },
  });
  return {
    objects, uploads,
    async createMultipartUpload(key, options) {
      const uploadId = `u${++next}`;
      uploads.set(uploadId, { key, parts: new Map(), customMetadata: options?.customMetadata });
      return handle(key, uploadId);
    },
    resumeMultipartUpload: (key, uploadId) => handle(key, uploadId),
    async put(key, data) { objects.set(key, new Uint8Array(data)); },
    async head(key) { return objects.has(key) ? { size: objects.get(key).byteLength, customMetadata: metadata.get(key) } : null; },
    async get(key) {
      const data = objects.get(key);
      return data ? { size: data.byteLength, body: new Blob([data]).stream(), json: async () => JSON.parse(new TextDecoder().decode(data)) } : null;
    },
    async delete(key) { objects.delete(key); },
  };
}

function rooms(env) {
  const all = new Map();
  return { getByName(name) {
    if (!all.has(name)) {
      const values = new Map();
      let pending = Promise.resolve();
      all.set(name, new VideoEditorRoom({
        storage: { get: async key => structuredClone(values.get(key)), put: async (key, value) => { values.set(key, structuredClone(value)); } },
        blockConcurrencyWhile(callback) { const result = pending.then(callback); pending = result.catch(() => {}); return result; },
      }, env));
    }
    return all.get(name);
  } };
}

async function signer(t) {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const { privateKey, publicKey } = await crypto.subtle.generateKey({
    ...algorithm, modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1),
  }, true, ["sign", "verify"]);
  const jwk = { ...await crypto.subtle.exportKey("jwk", publicKey), kid: "fixture" };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, jwks_uri: `${issuer}/keys` });
    if (String(url) === `${issuer}/keys`) return Response.json({ keys: [jwk] });
    return Response.json({ sub: options.headers.Authorization.slice(7) });
  });
  return async sub => {
    const now = Math.floor(Date.now() / 1000);
    const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = `${encode({ alg: "RS256", kid: jwk.kid })}.${encode({ iss: issuer, aud: clientID, sub, iat: now, exp: now + 60 })}`;
    const sig = await crypto.subtle.sign(algorithm, privateKey, Buffer.from(claims));
    return { Authorization: `Bearer ${sub}`, "X-Authgear-ID-Token": `${claims}.${Buffer.from(sig).toString("base64url")}` };
  };
}

test("cloud storage enforces plan caps, uploads in parts, expires Free raw video and shares media with rooms", async t => {
  const headersFor = await signer(t);
  const { sqlite, DB } = database();
  const VOICE = bucket();
  const env = { DB, VOICE };
  env.VIDEO_COLLAB_ROOMS = rooms(env);
  const call = (path, { method = "GET", headers = {}, body, json } = {}) => worker.fetch(new Request(origin + "/api/media-storage" + path, {
    method, headers: { ...headers, ...(json && { "Content-Type": "application/json" }) }, body: json ? JSON.stringify(json) : body,
  }), env);
  const alice = await headersFor("alice");
  const bob = await headersFor("bob");

  assert.equal((await call("")).status, 401);
  assert.equal((await call("", { headers: { ...alice, Origin: "https://elsewhere.test" } })).status, 403);
  const empty = await (await call("", { headers: alice })).json();
  assert.equal(empty.plan, "Free");
  assert.equal(empty.limit, storageLimits.Free);
  assert.equal(empty.used, 0);
  assert.equal(empty.raw_video_days, 30);
  const usage = await (await worker.fetch(new Request(origin + "/api/usage", { headers: alice }), env)).json();
  assert.equal(usage.storage.limit, storageLimits.Free);

  const project = { id: "p1", name: "Launch", modifiedAt: 10, timeline: { tracks: [] }, mediaLibrary: { items: [] } };
  assert.equal((await call("/projects/p1", { method: "PUT", headers: alice, json: { ...project, id: "other" } })).status, 400);
  assert.equal((await call("/projects/p1", { method: "PUT", headers: alice, json: project })).status, 200);
  assert.equal((await call("/projects/p1", { method: "PUT", headers: alice, json: { ...project, modifiedAt: 5 } })).status, 409);

  const bytes = new Uint8Array(storagePartSize + 5).map((_, i) => i % 251);
  const fingerprint = "a".repeat(64);
  const started = await call("/projects/p1/media/m1", { method: "POST", headers: alice,
    json: { name: "clip.mp4", type: "video/mp4", size: bytes.byteLength, fingerprint } });
  assert.equal(started.status, 201);
  const upload = await started.json();
  assert.equal(upload.parts, 2);
  assert.ok(upload.expiresAt > Date.now() + 29 * day);
  assert.equal((await call(`/objects/${upload.objectId}`, { headers: alice })).status, 409);
  assert.equal((await call(`/objects/${upload.objectId}/parts/1`, { method: "PUT", headers: alice, body: bytes.slice(0, 10) })).status, 400);
  const parts = [];
  for (let part = 1; part <= 2; part++) {
    const response = await call(`/objects/${upload.objectId}/parts/${part}`, { method: "PUT", headers: alice,
      body: bytes.slice((part - 1) * storagePartSize, part * storagePartSize) });
    assert.equal(response.status, 200);
    parts.push(await response.json());
  }
  assert.equal((await call(`/objects/${upload.objectId}/parts/1`, { method: "PUT", headers: bob, body: bytes.slice(0, storagePartSize) })).status, 404);
  assert.equal((await call(`/objects/${upload.objectId}/complete`, { method: "POST", headers: alice, json: { parts } })).status, 200);
  const download = await call(`/objects/${upload.objectId}`, { headers: alice });
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), bytes);
  assert.equal((await call(`/objects/${upload.objectId}`, { headers: bob })).status, 404);

  const again = await (await call("/projects/p1/media/m1", { method: "POST", headers: alice,
    json: { name: "clip.mp4", type: "video/mp4", size: bytes.byteLength, fingerprint } })).json();
  assert.equal(again.status, "ready");

  const synced = await (await call("/projects/p1", { headers: alice })).json();
  assert.equal(synced.project.name, "Launch");
  assert.equal(synced.media.length, 1);
  assert.equal(synced.media[0].mediaId, "m1");
  const listed = await (await call("/projects", { headers: alice })).json();
  assert.equal(listed.projects.length, 1);
  assert.equal(listed.projects[0].media, 1);
  assert.equal(listed.projects[0].incomplete, false);

  const used = (await (await call("", { headers: alice })).json()).used;
  assert.ok(used > bytes.byteLength);
  const full = await call("/projects/p1/media/big", { method: "POST", headers: alice,
    json: { name: "big.mov", type: "video/quicktime", size: storageLimits.Free - used + 1 } });
  assert.equal(full.status, 413);
  assert.match((await full.json()).error, /upgrade to Pro/);
  const fits = await call("/projects/p1/media/big", { method: "POST", headers: alice,
    json: { name: "big.mov", type: "video/quicktime", size: storageLimits.Free - used } });
  assert.equal(fits.status, 201);
  assert.equal((await call("/projects/p1/media/audio", { method: "POST", headers: alice,
    json: { name: "voice.mp3", type: "audio/mpeg", size: 1 } })).status, 413);
  await call(`/objects/${(await fits.json()).objectId}`, { method: "DELETE", headers: alice });
  assert.equal(VOICE.uploads.size, 0);

  sqlite.prepare("UPDATE accounts SET plan = 'Pro' WHERE subject = 'alice'").run();
  const pro = await call("/projects/p1/media/big", { method: "POST", headers: alice,
    json: { name: "big.mov", type: "video/quicktime", size: 2 * storageLimits.Free } });
  assert.equal(pro.status, 201);
  assert.equal((await pro.json()).expiresAt, null);
  sqlite.prepare("UPDATE accounts SET plan = 'Free' WHERE subject = 'alice'").run();

  const room = await (await worker.fetch(new Request(origin + "/api/video-editor-collab/rooms", { method: "POST", headers: alice }), env)).json();
  assert.equal((await call(`/rooms/${room.roomId}/media`, { method: "POST", headers: alice,
    json: { key: room.viewerKey, projectId: "p1" } })).status, 403);
  const shared = await call(`/rooms/${room.roomId}/media`, { method: "POST", headers: alice, json: { key: room.editorKey, projectId: "p1" } });
  assert.deepEqual((await shared.json()).shared.map(item => item.mediaId), ["m1"]);
  const roomHeaders = key => ({ ...bob, "X-Collab-Room": room.roomId, "X-Collab-Key": key });
  assert.equal((await call(`/rooms/${room.roomId}/media`, { headers: roomHeaders("wrong") })).status, 403);
  const roomMedia = await (await call(`/rooms/${room.roomId}/media`, { headers: roomHeaders(room.viewerKey) })).json();
  assert.equal(roomMedia.media[0].objectId, upload.objectId);
  const fetched = await call(`/objects/${upload.objectId}`, { headers: roomHeaders(room.viewerKey) });
  assert.equal(fetched.status, 200);
  assert.equal((await fetched.arrayBuffer()).byteLength, bytes.byteLength);

  const before = (await (await call("", { headers: alice })).json()).used;
  sqlite.prepare("UPDATE media_objects SET created_at = ? WHERE media_id = 'm1'").run(Date.now() - 31 * day);
  assert.equal((await call(`/objects/${upload.objectId}`, { headers: alice })).status, 404);
  assert.equal((await call(`/objects/${upload.objectId}`, { headers: roomHeaders(room.viewerKey) })).status, 404);
  assert.equal((await (await call("/projects/p1", { headers: alice })).json()).media.length, 0);
  assert.equal((await (await call("", { headers: alice })).json()).used, before - bytes.byteLength);
  sqlite.prepare("UPDATE media_objects SET created_at = ? WHERE media_id = 'big'").run(Date.now() - 2 * day);
  assert.equal(await sweepMediaStorage(env), 2);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM media_objects").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM media_shares").get().n, 0);
  assert.equal([...VOICE.objects.keys()].filter(key => key.includes("/media/")).length, 0);

  const orphan = await (await call("/projects/p9/media/x", { method: "POST", headers: alice,
    json: { name: "x.mp3", type: "audio/mpeg", size: 3 } })).json();
  const orphanPart = await (await call(`/objects/${orphan.objectId}/parts/1`, { method: "PUT", headers: alice, body: new Uint8Array(3) })).json();
  await call(`/objects/${orphan.objectId}/complete`, { method: "POST", headers: alice, json: { parts: [orphanPart] } });
  const unfinished = (await (await call("/projects", { headers: alice })).json()).projects.find(item => item.projectId === "p9");
  assert.deepEqual([unfinished.incomplete, unfinished.size], [true, 3]);
  assert.equal((await call("/projects/p9", { method: "DELETE", headers: alice })).status, 200);

  const small = await (await call("/projects/p1/media/m3", { method: "POST", headers: alice,
    json: { name: "a.mp3", type: "audio/mpeg", size: 3, fingerprint } })).json();
  const part = await (await call(`/objects/${small.objectId}/parts/1`, { method: "PUT", headers: alice, body: new Uint8Array(3) })).json();
  assert.equal((await call(`/objects/${small.objectId}/complete`, { method: "POST", headers: alice, json: { parts: [part] } })).status, 200);
  await call(`/rooms/${room.roomId}/media`, { method: "POST", headers: alice, json: { key: room.editorKey, projectId: "p1" } });
  assert.equal((await (await call(`/rooms/${room.roomId}/media`, { headers: roomHeaders(room.viewerKey) })).json()).media.length, 1);
  for (const replacement of [{}, { fingerprint: "b".repeat(64) }]) {
    const replaced = await (await call("/projects/p1/media/m3", { method: "POST", headers: alice,
      json: { name: "a.mp3", type: "audio/mpeg", size: 3, ...replacement } })).json();
    assert.equal(replaced.status, "pending");
  }
  assert.equal((await (await call(`/rooms/${room.roomId}/media`, { headers: roomHeaders(room.viewerKey) })).json()).media.length, 0);

  assert.equal((await call("/projects/p1", { method: "DELETE", headers: alice })).status, 200);
  assert.equal((await (await call("", { headers: alice })).json()).used, 0);
  sqlite.close();
});

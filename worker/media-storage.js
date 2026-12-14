import { authenticate } from "./auth.js";
import { billingEnabled } from "./billing.js";
import { ensureAccount, getAccount } from "./usage.js";

export const storagePath = "/api/media-storage";
export const storageLimits = { Free: 500_000_000, Pro: 20_000_000_000 };
export const freeRawVideoDays = 30;
export const storagePartSize = 16 * 1024 * 1024;
const day = 86400_000;
const maxProjectBytes = 8 * 1024 * 1024;
const maxParts = 10_000;
const maxShares = 200;
const pendingLifetime = day;
const idPattern = /^[A-Za-z0-9_.:-]{1,128}$/;
const objectPattern = /^o_[a-f0-9]{32}$/;
const roomPattern = /^r_[a-f0-9]{32}$/;
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (body, status = 200, extra) => Response.json(body, { status, headers: { ...headers, ...extra } });
const fail = (error, status, extra) => json({ error }, status, extra);
const notFound = () => fail("Stored file not found.", 404);
const methodNotAllowed = allow => fail(`Use ${allow}.`, 405, { Allow: allow });
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
const randomId = () => `o_${hex(crypto.getRandomValues(new Uint8Array(16)))}`;
const sha256 = async text => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
const formatBytes = bytes => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(bytes % 1e9 ? 1 : 0)} GB` : `${Math.ceil(bytes / 1e6)} MB`;

export const storageKind = type => /^video\//i.test(type) ? "raw_video" : "media";
export const rawVideoCutoff = now => now - freeRawVideoDays * day;
const prefixFor = async subject => `media/${await sha256(subject)}`;
const objectKey = async (subject, projectId, mediaId) => `${await prefixFor(subject)}/${projectId}/${mediaId ? `media/${mediaId}` : "project.json"}`;
const expiresAt = (row, plan) => plan === "Free" && row.kind === "raw_video" ? row.created_at + freeRawVideoDays * day : null;
const expired = (row, plan, now) => {
  const until = expiresAt(row, plan);
  return until !== null && until <= now;
};

// Bytes counted against the cap: ready files plus uploads reserved in the last day,
// excluding Free raw video past its 30-day expiry (the daily sweep deletes it).
const usedSql = `
  SELECT COALESCE(SUM(size), 0) FROM media_objects
  WHERE subject = ?1 AND (status = 'ready' OR created_at > ?2)
    AND NOT (?3 = 'Free' AND kind = 'raw_video' AND created_at <= ?4)
    AND NOT (project_id = ?5 AND media_id = ?6)`;

async function usedBytes(env, subject, plan, now) {
  const row = await env.DB.prepare(usedSql.replace("SELECT COALESCE(SUM(size), 0)", "SELECT COALESCE(SUM(size), 0) AS used"))
    .bind(subject, now - pendingLifetime, plan, rawVideoCutoff(now), "", "\u0000").first();
  return row?.used ?? 0;
}

export function describeStorage(plan, used, enabled) {
  const limit = storageLimits[plan] ?? storageLimits.Free;
  return {
    plan, used, limit, percent: Math.min(100, Math.floor(100 * used / limit)),
    raw_video_days: plan === "Free" ? freeRawVideoDays : null, part_size: storagePartSize, billing_enabled: enabled,
  };
}

/** Storage summary for the account panel; null until the media storage migration is applied. */
export async function accountStorage(env, subject, plan, enabled) {
  try {
    return describeStorage(plan, await usedBytes(env, subject, plan, Date.now()), enabled);
  } catch {
    return null;
  }
}

function fullMessage(plan, used, size) {
  const limit = storageLimits[plan];
  return `Not enough cloud storage: ${formatBytes(used)} of ${formatBytes(limit)} used, and this file needs ${formatBytes(size)}.` +
    (plan === "Free" ? " Delete synced files or upgrade to Pro for 20 GB." : " Delete synced files to make room.");
}

// Reserve the bytes and replace any earlier copy of the same file in one statement, so concurrent uploads cannot exceed the cap.
async function reserve(env, subject, plan, now, { projectId, mediaId, name, type, kind, size, status, uploadId }) {
  const id = randomId();
  const row = await env.DB.prepare(`
    INSERT INTO media_objects (id, subject, project_id, media_id, name, type, kind, size, status, upload_id, created_at, modified_at)
    SELECT ?7, ?1, ?5, ?6, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14
    WHERE (${usedSql.replace(/\s+/g, " ").trim()}) + ?11 <= ?15
    ON CONFLICT (subject, project_id, media_id) DO UPDATE SET
      id = excluded.id, name = excluded.name, type = excluded.type, kind = excluded.kind, size = excluded.size,
      status = excluded.status, upload_id = excluded.upload_id, created_at = excluded.created_at, modified_at = excluded.modified_at
    RETURNING id
  `).bind(subject, now - pendingLifetime, plan, rawVideoCutoff(now), projectId, mediaId, id, name, type, kind, size, status,
    uploadId ?? null, now, storageLimits[plan]).first();
  return row?.id ?? null;
}

async function verifyRoomKey(env, roomId, key) {
  if (!env.VIDEO_COLLAB_ROOMS || !roomPattern.test(roomId ?? "") || typeof key !== "string" || !key || key.length > 128) return null;
  const response = await env.VIDEO_COLLAB_ROOMS.getByName(roomId).fetch(new Request("https://room/verify-key", {
    method: "POST", body: JSON.stringify({ key }),
  }));
  return response.ok ? (await response.json()).role ?? null : null;
}

async function readJson(request, readBody, limit) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") return undefined;
  const raw = await readBody(request, limit);
  if (!raw) return null;
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); } catch { return undefined; }
}

async function deleteRows(env, rows) {
  if (!rows.length) return;
  for (const row of rows) {
    const key = await objectKey(row.subject, row.project_id, row.media_id);
    if (row.status === "pending" && row.upload_id) {
      try { await env.VOICE.resumeMultipartUpload(key, row.upload_id).abort(); } catch { /* Already completed or aborted. */ }
    }
    await env.VOICE.delete(key);
  }
  await env.DB.batch(rows.flatMap(row => [
    env.DB.prepare("DELETE FROM media_objects WHERE id = ?").bind(row.id),
    env.DB.prepare("DELETE FROM media_shares WHERE subject = ? AND project_id = ? AND media_id = ?")
      .bind(row.subject, row.project_id, row.media_id),
  ]));
}

function publicObject(row, plan) {
  return { objectId: row.id, mediaId: row.media_id, name: row.name, type: row.type, size: row.size,
    kind: row.kind, createdAt: row.created_at, expiresAt: expiresAt(row, plan) };
}

async function saveProject(request, env, readBody, subject, plan, now, projectId) {
  const raw = await readBody(request, maxProjectBytes);
  if (!raw) return fail("Project data exceeds 8 MB.", 413);
  let project;
  try { project = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); } catch { return fail("Invalid project JSON.", 400); }
  if (project?.id !== projectId || typeof project.name !== "string" || !project.timeline || !project.mediaLibrary) {
    return fail("Send an OpenReel project whose id matches the URL.", 400);
  }
  const modifiedAt = Number.isFinite(project.modifiedAt) ? project.modifiedAt : now;
  const stored = await env.DB.prepare("SELECT modified_at FROM media_objects WHERE subject = ? AND project_id = ? AND media_id = ''")
    .bind(subject, projectId).first();
  if (stored && stored.modified_at > modifiedAt) return fail("A newer copy of this project is already synced. Open it from the cloud first.", 409);
  const name = project.name.slice(0, 200) || "Untitled project";
  const id = await reserve(env, subject, plan, now, { projectId, mediaId: "", name, type: "application/json", kind: "project",
    size: raw.byteLength, status: "ready" });
  if (!id) return fail(fullMessage(plan, await usedBytes(env, subject, plan, now), raw.byteLength), 413);
  await env.DB.prepare("UPDATE media_objects SET modified_at = ? WHERE id = ?").bind(modifiedAt, id).run();
  await env.VOICE.put(await objectKey(subject, projectId, ""), raw, { httpMetadata: { contentType: "application/json" } });
  return json({ projectId, modifiedAt, size: raw.byteLength });
}

async function startUpload(request, env, readBody, subject, plan, now, projectId, mediaId) {
  const input = await readJson(request, readBody, 4096);
  if (input === null) return fail("Upload request exceeds 4 KB.", 413);
  const { name, type, size, fingerprint } = input ?? {};
  if (typeof name !== "string" || !name.trim() || name.length > 200 || /[\u0000-\u001f]/u.test(name) ||
      typeof type !== "string" || type.length > 100 || /[\u0000-\u001f]/u.test(type) ||
      !Number.isSafeInteger(size) || size <= 0 || size > storagePartSize * maxParts ||
      (fingerprint !== undefined && !/^[0-9a-f]{64}$/.test(fingerprint))) {
    return fail("Send the file name, MIME type and size in bytes.", 400);
  }
  const existing = await env.DB.prepare("SELECT * FROM media_objects WHERE subject = ? AND project_id = ? AND media_id = ?")
    .bind(subject, projectId, mediaId).first();
  const key = await objectKey(subject, projectId, mediaId);
  if (fingerprint && existing?.status === "ready" && existing.size === size && !expired(existing, plan, now) &&
      (await env.VOICE.head(key))?.customMetadata?.fingerprint === fingerprint) {
    return json({ objectId: existing.id, status: "ready", partSize: storagePartSize, expiresAt: expiresAt(existing, plan) });
  }
  const used = await usedBytes(env, subject, plan, now) - (existing ? existing.size : 0);
  if (used + size > storageLimits[plan]) return fail(fullMessage(plan, used, size), 413);
  const upload = await env.VOICE.createMultipartUpload(key, { httpMetadata: { contentType: type || "application/octet-stream" },
    ...(fingerprint && { customMetadata: { fingerprint } }) });
  const kind = storageKind(type);
  const id = await reserve(env, subject, plan, now, { projectId, mediaId, name: name.trim(), type, kind, size, status: "pending", uploadId: upload.uploadId });
  if (!id) {
    await upload.abort().catch(() => {});
    return fail(fullMessage(plan, used, size), 413);
  }
  if (existing) {
    await env.DB.prepare("DELETE FROM media_shares WHERE subject = ? AND project_id = ? AND media_id = ?")
      .bind(subject, projectId, mediaId).run();
  }
  if (existing?.status === "pending" && existing.upload_id) {
    await env.VOICE.resumeMultipartUpload(key, existing.upload_id).abort().catch(() => {});
  }
  const row = { kind, created_at: now };
  return json({ objectId: id, status: "pending", partSize: storagePartSize, parts: Math.ceil(size / storagePartSize),
    expiresAt: expiresAt(row, plan) }, 201);
}

async function uploadPart(request, env, readBody, row, part) {
  const parts = Math.ceil(row.size / storagePartSize);
  if (!Number.isInteger(part) || part < 1 || part > parts) return fail("Invalid part number.", 400);
  const expected = part < parts ? storagePartSize : row.size - (parts - 1) * storagePartSize;
  const raw = await readBody(request, expected);
  if (!raw || raw.byteLength !== expected) return fail(`Part ${part} must be ${expected} bytes.`, 400);
  const upload = env.VOICE.resumeMultipartUpload(await objectKey(row.subject, row.project_id, row.media_id), row.upload_id);
  const uploaded = await upload.uploadPart(part, raw);
  return json({ partNumber: uploaded.partNumber, etag: uploaded.etag });
}

async function completeUpload(request, env, readBody, row) {
  const input = await readJson(request, readBody, 256 * 1024);
  const parts = input?.parts;
  const count = Math.ceil(row.size / storagePartSize);
  if (!Array.isArray(parts) || parts.length !== count ||
      parts.some((part, i) => part?.partNumber !== i + 1 || typeof part.etag !== "string" || part.etag.length > 200)) {
    return fail("Send every uploaded part number with its etag.", 400);
  }
  const key = await objectKey(row.subject, row.project_id, row.media_id);
  let object;
  try {
    object = await env.VOICE.resumeMultipartUpload(key, row.upload_id).complete(parts.map(({ partNumber, etag }) => ({ partNumber, etag })));
  } catch {
    return fail("Could not finish the upload. Upload the file again.", 409);
  }
  if (object.size !== row.size) {
    await env.VOICE.delete(key);
    await deleteRows(env, [{ ...row, status: "ready" }]);
    return fail("The uploaded file size did not match.", 400);
  }
  const done = await env.DB.prepare("UPDATE media_objects SET status = 'ready', upload_id = NULL WHERE id = ? AND status = 'pending'")
    .bind(row.id).run();
  if (!done.meta?.changes) return fail("This upload was replaced or deleted.", 409);
  return json({ objectId: row.id, status: "ready", size: row.size });
}

async function streamObject(env, row) {
  const object = await env.VOICE.get(await objectKey(row.subject, row.project_id, row.media_id));
  if (!object) return notFound();
  return new Response(object.body, { headers: { ...headers, "Content-Type": row.type || "application/octet-stream",
    "Content-Length": String(object.size), "Content-Disposition": "attachment" } });
}

async function shareWithRoom(request, env, readBody, subject, plan, now, roomId) {
  const input = await readJson(request, readBody, 64 * 1024);
  const { key, projectId, mediaIds } = input ?? {};
  if (!idPattern.test(projectId ?? "") || (mediaIds !== undefined && (!Array.isArray(mediaIds) || mediaIds.length > maxShares ||
      mediaIds.some(id => !idPattern.test(id ?? ""))))) return fail("Send the room key, project id and optional media ids.", 400);
  if (await verifyRoomKey(env, roomId, key) !== "editor") return fail("Use the room's editor link to share media.", 403);
  const { results } = await env.DB.prepare(`SELECT * FROM media_objects WHERE subject = ? AND project_id = ? AND media_id != ''
    AND status = 'ready' LIMIT ${maxShares}`).bind(subject, projectId).all();
  const wanted = mediaIds ? new Set(mediaIds) : null;
  const rows = results.filter(row => !expired(row, plan, now) && (!wanted || wanted.has(row.media_id)));
  if (rows.length) {
    await env.DB.batch(rows.map(row => env.DB.prepare(`INSERT OR IGNORE INTO media_shares (room_id, subject, project_id, media_id, created_at)
      VALUES (?, ?, ?, ?, ?)`).bind(roomId, subject, projectId, row.media_id, now)));
  }
  return json({ shared: rows.map(row => publicObject(row, plan)) });
}

const sharedSql = `SELECT o.*, a.plan AS owner_plan FROM media_shares s
  JOIN media_objects o ON o.subject = s.subject AND o.project_id = s.project_id AND o.media_id = s.media_id
  JOIN accounts a ON a.subject = o.subject
  WHERE s.room_id = ? AND o.status = 'ready'`;

async function roomAccess(request, env, roomId) {
  return Boolean(await verifyRoomKey(env, roomId, request.headers.get("X-Collab-Key")));
}

export async function handleMediaStorage(request, env, url, readBody) {
  if (request.headers.has("Origin") && request.headers.get("Origin") !== url.origin) return fail("Origin not allowed.", 403);
  if (!env.DB || !env.VOICE) return fail("Cloud storage unavailable.", 503);
  const segments = url.pathname.slice(storagePath.length).split("/").filter(Boolean);
  try {
    const user = await authenticate(request);
    if (!user) return fail("Sign in to Tab Audio to use cloud storage.", 401);
    const now = Date.now();
    const account = await getAccount(env.DB, user.sub) ?? await ensureAccount(env.DB, user.sub, new Date(now));
    const plan = account.plan;
    const subject = user.sub;
    const [section, id, sub, extra, more] = segments;
    const method = request.method;

    if (!section) {
      if (method !== "GET") return methodNotAllowed("GET");
      return json(describeStorage(plan, await usedBytes(env, subject, plan, now), billingEnabled(env)));
    }

    if (section === "projects") {
      if (!id) {
        if (method !== "GET") return methodNotAllowed("GET");
        const { results } = await env.DB.prepare(`SELECT p.project_id, p.name, p.size, p.modified_at,
          (SELECT COUNT(*) FROM media_objects m WHERE m.subject = p.subject AND m.project_id = p.project_id AND m.media_id != '' AND m.status = 'ready') AS media,
          (SELECT COALESCE(SUM(size), 0) FROM media_objects m WHERE m.subject = p.subject AND m.project_id = p.project_id AND m.media_id != '' AND m.status = 'ready') AS media_bytes
          FROM media_objects p WHERE p.subject = ? AND p.media_id = '' AND p.status = 'ready' ORDER BY p.modified_at DESC LIMIT 200`).bind(subject).all();
        return json({ projects: results.map(row => ({ projectId: row.project_id, name: row.name, modifiedAt: row.modified_at,
          size: row.size + row.media_bytes, media: row.media })) });
      }
      if (!idPattern.test(id) || more !== undefined) return notFound();
      if (sub === undefined) {
        if (method === "PUT") return await saveProject(request, env, readBody, subject, plan, now, id);
        if (method === "DELETE") {
          const { results } = await env.DB.prepare("SELECT * FROM media_objects WHERE subject = ? AND project_id = ?").bind(subject, id).all();
          await deleteRows(env, results);
          return json({ deleted: results.length });
        }
        if (method !== "GET") return methodNotAllowed("GET, PUT, DELETE");
        const { results } = await env.DB.prepare("SELECT * FROM media_objects WHERE subject = ? AND project_id = ? AND status = 'ready'")
          .bind(subject, id).all();
        const projectRow = results.find(row => row.media_id === "");
        if (!projectRow) return notFound();
        const object = await env.VOICE.get(await objectKey(subject, id, ""));
        if (!object) return notFound();
        return json({ project: await object.json(), modifiedAt: projectRow.modified_at,
          media: results.filter(row => row.media_id && !expired(row, plan, now)).map(row => publicObject(row, plan)) });
      }
      if (sub === "media" && extra && idPattern.test(extra)) {
        return method === "POST" ? await startUpload(request, env, readBody, subject, plan, now, id, extra) : methodNotAllowed("POST");
      }
      return notFound();
    }

    if (section === "objects") {
      if (!objectPattern.test(id ?? "")) return notFound();
      const roomId = request.headers.get("X-Collab-Room");
      if (roomId && sub === undefined && method === "GET") {
        if (!await roomAccess(request, env, roomId)) return fail("Join the collaboration room to load its media.", 403);
        const row = await env.DB.prepare(`${sharedSql} AND o.id = ?`).bind(roomId, id).first();
        return row && !expired(row, row.owner_plan, now) ? await streamObject(env, row) : notFound();
      }
      const row = await env.DB.prepare("SELECT * FROM media_objects WHERE id = ? AND subject = ?").bind(id, subject).first();
      if (!row || (row.status === "ready" && expired(row, plan, now))) return notFound();
      if (sub === undefined) {
        if (method === "DELETE") {
          await deleteRows(env, [row]);
          return json({ deleted: 1 });
        }
        if (method !== "GET") return methodNotAllowed("GET, DELETE");
        return row.status === "ready" ? await streamObject(env, row) : fail("This upload has not finished.", 409);
      }
      if (row.status !== "pending" || row.created_at <= now - pendingLifetime) return fail("This upload is no longer open. Start it again.", 409);
      if (sub === "parts" && /^\d{1,5}$/u.test(extra ?? "") && more === undefined) {
        return method === "PUT" ? await uploadPart(request, env, readBody, row, Number(extra)) : methodNotAllowed("PUT");
      }
      if (sub === "complete" && extra === undefined) {
        return method === "POST" ? await completeUpload(request, env, readBody, row) : methodNotAllowed("POST");
      }
      return notFound();
    }

    if (section === "rooms" && roomPattern.test(id ?? "") && sub === "media" && extra === undefined) {
      if (method === "POST") return await shareWithRoom(request, env, readBody, subject, plan, now, id);
      if (method !== "GET") return methodNotAllowed("GET, POST");
      if (!await roomAccess(request, env, id)) return fail("Join the collaboration room to load its media.", 403);
      const { results } = await env.DB.prepare(`${sharedSql} LIMIT 1000`).bind(id).all();
      return json({ media: results.filter(row => !expired(row, row.owner_plan, now)).map(row => publicObject(row, row.owner_plan)) });
    }
    return notFound();
  } catch {
    return fail("Cloud storage unavailable. Try again.", 503);
  }
}

// Daily cron: delete Free raw video past 30 days and abandoned multipart uploads.
export async function sweepMediaStorage(env, now = Date.now()) {
  if (!env.DB || !env.VOICE) return 0;
  let deleted = 0;
  for (let round = 0; round < 20; round++) {
    const { results } = await env.DB.prepare(`SELECT o.* FROM media_objects o LEFT JOIN accounts a ON a.subject = o.subject
      WHERE (o.kind = 'raw_video' AND COALESCE(a.plan, 'Free') = 'Free' AND o.created_at <= ?)
         OR (o.status = 'pending' AND o.created_at <= ?)
      LIMIT 100`).bind(rawVideoCutoff(now), now - pendingLifetime).all();
    if (!results.length) break;
    await deleteRows(env, results);
    deleted += results.length;
  }
  return deleted;
}

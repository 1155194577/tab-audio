import { authenticate } from "./auth.js";

const eventsPath = "/api/edit-log";
export const exportPath = "/api/edit-log.jsonl";
const surfaces = new Set(["audio", "video", "campus"]);
const kinds = new Set(["input", "output", "edit", "approval", "rejection", "upload", "action"]);
const identifier = /^[a-z0-9][a-z0-9:._-]{0,127}$/i;
const maxBytes = 512 * 1024;
const workspaceHistoryLimit = 1000;

async function ownerFor(request, db) {
  const workspace = /^Bearer (tv_[0-9a-f]{64})$/.exec(request.headers.get("Authorization") ?? "");
  if (workspace) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(workspace[1]));
    return "workspace:" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }
  const user = await authenticate(request, db);
  return user && `account:${user.sub}`;
}

function valid(event) {
  return event && surfaces.has(event.surface) && kinds.has(event.kind) &&
    [event.id, event.flowId, ...(event.contextId == null ? [] : [event.contextId])]
      .every(value => typeof value === "string" && identifier.test(value)) &&
    Object.hasOwn(event, "data") && typeof event.at === "string" && Number.isFinite(Date.parse(event.at));
}

function exportEvents(db, owner) {
  const statement = db.prepare(`SELECT sequence, event_id AS id, surface, kind, flow_id AS flowId,
    context_id AS contextId, occurred_at AS at, data FROM edit_log
    WHERE owner = ? AND sequence > ? ORDER BY sequence LIMIT 32`);
  const encoder = new TextEncoder();
  let cursor = 0;
  return new Response(new ReadableStream({
    async pull(controller) {
      const { results } = await statement.bind(owner, cursor).all();
      if (!results.length) return controller.close();
      for (const { sequence, data, ...event } of results) {
        controller.enqueue(encoder.encode(JSON.stringify({ ...event, data: JSON.parse(data) }) + "\n"));
        cursor = sequence;
      }
      if (results.length < 32) controller.close();
    },
  }), { headers: {
    "Cache-Control": "no-store",
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Content-Disposition": 'attachment; filename="tab-audio-edit-log.jsonl"',
  } });
}

export function insertEditLogEvent(db, owner, event) {
  return db.prepare(`INSERT INTO edit_log (owner, event_id, surface, kind, flow_id, context_id, occurred_at, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (owner, event_id) DO NOTHING`)
    .bind(owner, event.id, event.surface, event.kind, event.flowId, event.contextId ?? null, event.at, JSON.stringify(event.data));
}

export async function handleEditLog(request, env, path, readBody) {
  const fail = (error, status, headers) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store", ...headers } });
  const method = path === eventsPath ? "POST" : "GET";
  if (request.method !== method) return fail("Method not allowed", 405, { Allow: method });
  if (request.headers.has("Origin") && request.headers.get("Origin") !== new URL(request.url).origin) {
    return fail("Origin not allowed", 403);
  }
  try {
    const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (env.EDIT_LOG_LIMIT && !(await env.EDIT_LOG_LIMIT.limit({ key })).success) {
      return fail("Edit-log rate limit reached", 429, { "Retry-After": "60" });
    }
    const owner = await ownerFor(request, env.DB);
    if (!owner) return fail("Sign in or provide a workspace token", 401);
    if (path === exportPath) return exportEvents(env.DB, owner);
    if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return fail("Use application/json", 415);
    }
    const raw = await readBody(request, maxBytes);
    if (!raw) return fail("Edit-log event exceeds 512 KB", 413);
    let event;
    try { event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); }
    catch { return fail("Invalid JSON", 400); }
    if (!valid(event)) return fail("Invalid edit-log event", 400);
    const insert = insertEditLogEvent(env.DB, owner, event);
    if (owner.startsWith("workspace:")) {
      const trim = env.DB.prepare(`DELETE FROM edit_log WHERE owner = ? AND sequence < (
        SELECT sequence FROM edit_log WHERE owner = ? ORDER BY sequence DESC LIMIT 1 OFFSET ?
      )`).bind(owner, owner, workspaceHistoryLimit - 1);
      await env.DB.batch([insert, trim]);
    } else {
      await insert.run();
    }
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  } catch {
    return fail("Edit log unavailable", 503);
  }
}

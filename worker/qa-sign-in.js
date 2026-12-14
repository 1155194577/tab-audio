export const qaSubject = "qa:devin";

const encoder = new TextEncoder();
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
const digest = async value => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
const sessionPattern = /^qa_[a-f0-9]{64}$/;
const grantPattern = /^qag_[a-f0-9]{64}$/;
const sessionLifetime = 2 * 60 * 60;
const json = (body, status, headers) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
const fail = (error, status, headers) => json({ error }, status, headers);

export async function authenticateQA(db, token) {
  if (!db || !sessionPattern.test(token)) return null;
  const sessionDigest = await digest(token);
  const row = await db.prepare("SELECT 1 FROM qa_sessions WHERE digest = ? AND revoked = 0 AND expires_at > unixepoch()")
    .bind(sessionDigest).first();
  return row ? { sub: qaSubject, name: "QA tester", qa: true, qaSessionDigest: sessionDigest } : null;
}

export async function handleQASignIn(request, env, url, readBody) {
  if (request.method !== "POST") return fail("Method not allowed", 405, { Allow: "POST" });
  if (request.headers.get("Origin") !== url.origin) return fail("Origin not allowed", 403);
  if (url.search) return fail("Do not use URL parameters", 400);
  if (!env.DB || !env.QA_SIGN_IN_LIMIT) return fail("QA sign-in unavailable", 503);
  try {
    if (!(await env.QA_SIGN_IN_LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" })).success) {
      return fail("Too many QA sign-in requests", 429, { "Retry-After": "60" });
    }
    if (url.pathname === "/api/qa/logout") {
      const token = request.headers.get("Authorization")?.match(/^Bearer (qa_[a-f0-9]{64})$/i)?.[1];
      if (!token || !sessionPattern.test(token)) return fail("QA sign-in required", 401);
      await env.DB.prepare("UPDATE qa_sessions SET revoked = 1 WHERE digest = ? AND revoked = 0")
        .bind(await digest(token)).run();
      return json({ signedOut: true }, 200);
    }
    if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return fail("Use application/json", 415);
    }
    const raw = await readBody(request, 256);
    if (!raw) return fail("QA sign-in request is too large", 413);
    let input;
    try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); }
    catch { return fail("Invalid JSON", 400); }
    if (!input || Object.keys(input).length !== 1 || typeof input.grant !== "string" || !grantPattern.test(input.grant)) {
      return fail("Invalid QA grant", 400);
    }
    const grant = await digest(input.grant);
    const token = "qa_" + hex(crypto.getRandomValues(new Uint8Array(32)));
    const [issued] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO qa_sessions (digest, expires_at)
        SELECT ?, unixepoch() + ? FROM qa_grants WHERE digest = ? AND expires_at > unixepoch()
        RETURNING expires_at`).bind(await digest(token), sessionLifetime, grant),
      env.DB.prepare("DELETE FROM qa_grants WHERE digest = ?").bind(grant),
    ]);
    if (!issued.results.length) return fail("QA grant is invalid, expired, or already used", 401);
    return json({ token, expiresAt: issued.results[0].expires_at }, 200);
  } catch {
    return fail("QA sign-in unavailable", 503);
  }
}

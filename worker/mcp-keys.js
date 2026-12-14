import { qaSubject } from "./qa-sign-in.js";

async function digest(key) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
}

export async function authenticateMcp(db, request) {
  const key = request.headers.get("Authorization")?.match(/^Bearer (ta_[0-9a-f]{64})$/i)?.[1];
  if (!key) return null;
  const keyDigest = await digest(key);
  const account = await db.prepare("SELECT accounts.* FROM mcp_keys JOIN accounts USING (subject) WHERE digest = ?")
    .bind(keyDigest).first();
  if (account?.subject !== qaSubject) return account;
  const active = await db.prepare(`SELECT 1 FROM mcp_keys JOIN qa_sessions ON qa_sessions.digest = qa_session_digest
    WHERE mcp_keys.digest = ? AND subject = ? AND revoked = 0 AND expires_at > unixepoch()`)
    .bind(keyDigest, qaSubject).first();
  return active ? account : null;
}

export async function manageKey(db, subject, method, qaSessionDigest) {
  if (method === "DELETE") {
    await db.prepare("DELETE FROM mcp_keys WHERE subject = ?").bind(subject).run();
    return { active: false };
  }
  if (method === "GET") {
    if (subject === qaSubject) {
      const active = await db.prepare(`SELECT 1 FROM mcp_keys JOIN qa_sessions ON qa_sessions.digest = qa_session_digest
        WHERE subject = ? AND revoked = 0 AND expires_at > unixepoch()`).bind(subject).first();
      return { active: !!active };
    }
    return { active: !!await db.prepare("SELECT 1 FROM mcp_keys WHERE subject = ?").bind(subject).first() };
  }
  const random = () => crypto.randomUUID().replaceAll("-", "");
  const key = `ta_${random()}${random()}`;
  if (subject === qaSubject) {
    if (!qaSessionDigest) return null;
    const issued = await db.prepare(`INSERT INTO mcp_keys (subject, digest, qa_session_digest)
      SELECT ?, ?, digest FROM qa_sessions WHERE digest = ? AND revoked = 0 AND expires_at > unixepoch()
      ON CONFLICT(subject) DO UPDATE SET digest = excluded.digest, qa_session_digest = excluded.qa_session_digest
      RETURNING subject`).bind(subject, await digest(key), qaSessionDigest).first();
    return issued ? { active: true, key } : null;
  }
  await db.prepare("INSERT INTO mcp_keys (subject, digest) VALUES (?, ?) ON CONFLICT(subject) DO UPDATE SET digest = excluded.digest")
    .bind(subject, await digest(key)).run();
  return { active: true, key };
}

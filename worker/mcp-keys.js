async function digest(key) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
}

export async function authenticateMcp(db, request) {
  const key = request.headers.get("Authorization")?.match(/^Bearer (ta_[0-9a-f]{64})$/i)?.[1];
  if (!key) return null;
  return db.prepare("SELECT accounts.* FROM mcp_keys JOIN accounts USING (subject) WHERE digest = ?")
    .bind(await digest(key)).first();
}

export async function manageKey(db, subject, method) {
  if (method === "DELETE") {
    await db.prepare("DELETE FROM mcp_keys WHERE subject = ?").bind(subject).run();
    return { active: false };
  }
  if (method === "GET") {
    return { active: !!await db.prepare("SELECT 1 FROM mcp_keys WHERE subject = ?").bind(subject).first() };
  }
  const random = () => crypto.randomUUID().replaceAll("-", "");
  const key = `ta_${random()}${random()}`;
  await db.prepare("INSERT INTO mcp_keys (subject, digest) VALUES (?, ?) ON CONFLICT(subject) DO UPDATE SET digest = excluded.digest")
    .bind(subject, await digest(key)).run();
  return { active: true, key };
}

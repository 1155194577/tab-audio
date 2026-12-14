export const ticketsPath = "/api/tickets";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const kinds = new Set(["issue", "feature"]);
const pages = new Set(["/app", "/video", "/video/editor"]);
const screenshotLimit = 5 * 1024 * 1024;
const pageSize = 25;
const syncInterval = 5 * 60_000;
const fields = "id, kind, title, description, page, status, contact, screenshot_key, github_repo, github_number, github_url, github_checked_at, created_at, updated_at";
const json = (body, status = 200, headers) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", ...headers },
});
const fail = (error, status, headers) => json({ error }, status, headers);

async function ticketOwner(request) {
  const token = request.headers.get("Authorization")?.match(/^Bearer (tv_[0-9a-f]{64})$/)?.[1];
  if (!token) return null;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
}

function publicTicket(row, detail = false) {
  return {
    id: row.id, kind: row.kind, title: row.title, page: row.page, status: row.status,
    githubUrl: row.github_url ?? null, hasScreenshot: Boolean(row.screenshot_key),
    createdAt: row.created_at, updatedAt: row.updated_at,
    ...(detail && { description: row.description, contact: row.contact ?? null }),
  };
}

function screenshotMatches(type, bytes) {
  const starts = (...signature) => signature.every((byte, index) => bytes[index] === byte);
  switch (type) {
    case "image/png": return starts(137, 80, 78, 71, 13, 10, 26, 10);
    case "image/jpeg": return starts(255, 216, 255);
    case "image/webp": return starts(82, 73, 70, 70) && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80;
    default: return false;
  }
}

function githubFetch(env, repo, suffix, options) {
  return fetch(`https://api.github.com/repos/${repo}/issues${suffix}`, {
    ...options, redirect: "manual", signal: AbortSignal.timeout(3000),
    headers: {
      Accept: "application/vnd.github+json", "Content-Type": "application/json",
      "User-Agent": "tab-audio-tickets", Authorization: `Bearer ${env.GITHUB_ISSUES_TOKEN}`,
    },
  });
}

async function mirrorTicket(env, owner, row) {
  const repo = env.GITHUB_ISSUES_REPO || "1155194577/tab-audio";
  if (!env.GITHUB_ISSUES_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return;
  try {
    const fence = "`".repeat(Math.max(2, ...Array.from(row.description.matchAll(/`+/g), match => match[0].length)) + 1);
    const response = await githubFetch(env, repo, "", { method: "POST", body: JSON.stringify({
      title: `[${row.kind === "issue" ? "Issue" : "Feature"}] ${row.title}`,
      body: `Tab Audio ticket: ${row.id}\n\nPage: ${row.page}\n\n${fence}\n${row.description}\n${fence}`,
    }) });
    if (!response.ok) return;
    const { number } = await response.json();
    if (!Number.isSafeInteger(number) || number <= 0) return;
    const url = `https://github.com/${repo}/issues/${number}`;
    await env.DB.prepare("UPDATE tickets SET github_repo = ?, github_number = ?, github_url = ?, github_checked_at = ? WHERE owner = ? AND id = ?")
      .bind(repo, number, url, Date.now(), owner, row.id).run();
    row.github_url = url;
  } catch { /* Ticket creation does not depend on GitHub. */ }
}

async function syncTicket(env, owner, row, now) {
  if (!env.GITHUB_ISSUES_TOKEN || !row.github_number || row.github_checked_at > now - syncInterval) return;
  try {
    const claim = await env.DB.prepare("UPDATE tickets SET github_checked_at = ? WHERE owner = ? AND id = ? AND github_checked_at <= ?")
      .bind(now, owner, row.id, now - syncInterval).run();
    if (!claim.meta.changes) return;
    const response = await githubFetch(env, row.github_repo, `/${row.github_number}`);
    if (!response.ok) return;
    const { state } = await response.json();
    if (state !== "closed" || row.status === "done" || row.status === "wontfix") return;
    const result = await env.DB.prepare("UPDATE tickets SET status = 'done', updated_at = ? WHERE owner = ? AND id = ? AND status = ?")
      .bind(now, owner, row.id, row.status).run();
    if (result.meta.changes) {
      row.status = "done";
      row.updated_at = now;
    }
  } catch { /* Keep the last stored status if GitHub is unavailable. */ }
}

async function createTicket(request, env, owner, readBody) {
  const contentType = request.headers.get("Content-Type");
  if (!contentType?.toLowerCase().startsWith("multipart/form-data;")) return fail("Use multipart/form-data.", 415);
  const raw = await readBody(request, screenshotLimit + 64 * 1024);
  if (!raw) return fail("Ticket upload exceeds the size limit.", 413);
  let form;
  try { form = await new Response(raw, { headers: { "Content-Type": contentType } }).formData(); }
  catch { return fail("Invalid ticket form.", 400); }
  const field = name => {
    const value = form.get(name);
    return typeof value === "string" ? value.trim() : null;
  };
  const kind = field("kind");
  const page = field("page");
  const title = field("title")?.replaceAll("\r\n", "\n");
  const description = field("description")?.replaceAll("\r\n", "\n");
  const contact = form.has("contact") ? field("contact") : "";
  if (!kinds.has(kind) || !pages.has(page) || !title || title.length > 120 ||
      /[\u0000-\u001f]/u.test(title) || !description || description.length > 4000 ||
      contact == null || contact.length > 254 || (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(contact))) {
    return fail("Choose a ticket type, add a title (up to 120 characters) and description (up to 4,000 characters), and check any email address.", 400);
  }
  const id = crypto.randomUUID();
  const screenshot = form.get("screenshot");
  let screenshotKey = null;
  if (screenshot !== null) {
    if (!(screenshot instanceof Blob) || !screenshot.size) return fail("Choose a nonempty screenshot.", 400);
    if (screenshot.size > screenshotLimit) return fail("Screenshots must be no larger than 5 MiB.", 413);
    if (!screenshotMatches(screenshot.type, new Uint8Array(await screenshot.slice(0, 12).arrayBuffer()))) {
      return fail("Use a PNG, JPEG, or WebP screenshot.", 415);
    }
    if (!env.VOICE) return fail("Screenshot storage is unavailable. Try again without an attachment.", 503);
    screenshotKey = `tickets/${id}/screenshot`;
    await env.VOICE.put(screenshotKey, await screenshot.arrayBuffer(), { httpMetadata: { contentType: screenshot.type } });
  }
  const now = Date.now();
  try {
    await env.DB.prepare(`INSERT INTO tickets (id, owner, kind, page, title, description, contact, screenshot_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, owner, kind, page, title, description, contact || null, screenshotKey, now, now).run();
  } catch (error) {
    if (screenshotKey) await env.VOICE.delete(screenshotKey).catch(() => {});
    throw error;
  }
  const row = { id, kind, page, title, description, contact: contact || null, screenshot_key: screenshotKey,
    status: "open", created_at: now, updated_at: now };
  await mirrorTicket(env, owner, row);
  return json(publicTicket(row, true), 201);
}

async function listTickets(env, owner, cursor) {
  if (cursor !== null && !uuid.test(cursor)) return fail("Invalid ticket cursor.", 400);
  const before = cursor === null ? "" : " AND (created_at, id) < (SELECT created_at, id FROM tickets WHERE owner = ? AND id = ?)";
  const { results } = await env.DB.prepare(
    `SELECT ${fields} FROM tickets WHERE owner = ?${before} ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).bind(owner, ...(cursor === null ? [] : [owner, cursor]), pageSize + 1).all();
  const rows = results.slice(0, pageSize);
  const now = Date.now();
  if (env.GITHUB_ISSUES_TOKEN) {
    await Promise.all(rows.filter(row => row.github_number && row.github_checked_at <= now - syncInterval)
      .slice(0, 5).map(row => syncTicket(env, owner, row, now)));
  }
  return json({ tickets: rows.map(row => publicTicket(row)), nextCursor: results.length > pageSize ? rows.at(-1).id : null });
}

export async function handleTickets(request, env, url, readBody) {
  const single = /^\/api\/tickets\/([^/]+)(\/screenshot)?$/.exec(url.pathname);
  const collection = url.pathname === ticketsPath;
  const notFound = () => fail("Ticket not found.", 404);
  if (!collection && (!single || !uuid.test(single[1]))) return notFound();
  if (request.method !== "GET" && !(collection && request.method === "POST")) {
    return fail("Method not allowed.", 405, { Allow: collection ? "GET, POST" : "GET" });
  }
  if (request.headers.has("Origin") && request.headers.get("Origin") !== url.origin) return fail("Origin not allowed.", 403);
  try {
    const owner = await ticketOwner(request);
    if (!owner) return fail("A workspace token is required.", 401);
    if (request.method === "POST") {
      const key = request.headers.get("CF-Connecting-IP") ?? owner;
      if (env.TICKET_CREATE_LIMIT && !(await env.TICKET_CREATE_LIMIT.limit({ key })).success) {
        return fail("Too many tickets. Try again in a minute.", 429, { "Retry-After": "60" });
      }
      return await createTicket(request, env, owner, readBody);
    }
    if (collection) return await listTickets(env, owner, url.searchParams.get("before"));
    const row = await env.DB.prepare(`SELECT ${fields} FROM tickets WHERE owner = ? AND id = ?`).bind(owner, single[1]).first();
    if (!row) return notFound();
    if (single[2]) {
      const screenshot = row.screenshot_key && await env.VOICE?.get(row.screenshot_key);
      if (!screenshot) return notFound();
      return new Response(screenshot.body, { headers: {
        "Content-Type": screenshot.httpMetadata.contentType, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
      } });
    }
    await syncTicket(env, owner, row, Date.now());
    return json(publicTicket(row, true));
  } catch {
    return fail("Tickets are temporarily unavailable.", 503);
  }
}

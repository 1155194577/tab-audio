import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../worker/index.js";

const origin = "https://tab-audio.test";
const owner = `tv_${"a".repeat(64)}`;
const other = `tv_${"b".repeat(64)}`;
const png = new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], "screenshot.png", { type: "image/png" });
const migration = readFileSync(new URL("../migrations/0006_tickets.sql", import.meta.url), "utf8");

function setup(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(migration);
  const objects = new Map();
  const env = {
    DB: { prepare: sql => ({ bind: (...args) => {
      const statement = sqlite.prepare(sql);
      return {
        run: async () => ({ meta: statement.run(...args) }),
        all: async () => ({ results: statement.all(...args) }),
        first: async () => statement.get(...args) ?? null,
      };
    } }) },
    VOICE: {
      put: async (key, body, { httpMetadata }) => objects.set(key, { body, httpMetadata }),
      get: async key => objects.get(key),
      delete: async key => objects.delete(key),
    },
  };
  function request(path = "", { token = owner, body, headers = {} } = {}) {
    return worker.fetch(new Request(`${origin}/api/tickets${path}`, {
      method: body ? "POST" : "GET", body,
      headers: { ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    }), env);
  }
  return { env, sqlite, request };
}

function form(fields = {}) {
  const body = new FormData();
  for (const [key, value] of Object.entries({
    title: " Labeled export ", kind: "feature", description: "Description", page: "/video/editor",
    contact: "private@example.com", ...fields,
  })) body.set(key, value);
  return body;
}

test("creates tickets without GitHub and scopes listing, details and screenshots to the workspace", async t => {
  const { request, sqlite } = setup(t);
  const created = await request("", { body: form({ screenshot: png }) });
  assert.equal(created.status, 201);
  const ticket = await created.json();
  assert.equal(ticket.title, "Labeled export");
  assert.equal(ticket.status, "open");
  assert.equal(ticket.githubUrl, null);
  assert.equal(ticket.hasScreenshot, true);
  assert.equal(ticket.contact, "private@example.com");
  const record = sqlite.prepare("SELECT owner, screenshot_key FROM tickets").get();
  assert.match(record.owner, /^[a-f0-9]{64}$/);
  assert.equal(record.screenshot_key, `tickets/${ticket.id}/screenshot`);

  assert.equal((await request("", { token: null })).status, 401);
  assert.deepEqual(await (await request("", { token: other })).json(), { tickets: [], nextCursor: null });
  assert.equal((await request(`/${ticket.id}`, { token: other })).status, 404);
  assert.equal((await request(`/${ticket.id}/screenshot`, { token: other })).status, 404);
  const { tickets } = await (await request()).json();
  assert.equal(tickets[0].id, ticket.id);
  assert.equal(Object.hasOwn(tickets[0], "contact"), false);
  assert.deepEqual(await (await request(`/${ticket.id}`)).json(), ticket);
  const screenshot = await request(`/${ticket.id}/screenshot`);
  assert.equal(screenshot.headers.get("content-type"), "image/png");
  assert.deepEqual(await screenshot.arrayBuffer(), await png.arrayBuffer());
});

test("counts multipart line endings as one character and stores normalized descriptions", async t => {
  const { request, sqlite } = setup(t);
  const description = "abc\n".repeat(999) + "abcd";
  const response = await request("", { body: form({ description }) });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).description, description);
  assert.equal(sqlite.prepare("SELECT description FROM tickets").get().description, description);
  assert.equal((await request("", { body: form({ description: description + "e" }) })).status, 400);
  assert.equal((await request("", { body: form({ title: "Two\nlines" }) })).status, 400);
});

test("rejects invalid fields, invalid screenshots, cross-origin and rate-limited submissions", async t => {
  const { request, env, sqlite } = setup(t);
  assert.equal((await request("", { body: form({ kind: "bug" }) })).status, 400);
  assert.equal((await request("", { body: form({ page: "/" }) })).status, 400);
  assert.equal((await request("", { body: form({ title: "x".repeat(121) }) })).status, 400);
  assert.equal((await request("", { body: form({ screenshot: new File(["not PNG"], "bad.png", { type: "image/png" }) }) })).status, 415);
  assert.equal((await request("", { body: form({ screenshot: new File([new Uint8Array(5 * 1024 * 1024 + 1)], "large.png", { type: "image/png" }) }) })).status, 413);
  assert.equal((await request("", { body: form(), headers: { Origin: "https://other.test" } })).status, 403);
  env.TICKET_CREATE_LIMIT = { limit: async ({ key }) => {
    assert.equal(key, "192.0.2.7");
    return { success: false };
  } };
  const limited = await request("", { body: form(), headers: { "CF-Connecting-IP": "192.0.2.7" } });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM tickets").get().count, 0);
});

test("tracks GitHub closures and keeps contact information and attachments private", async t => {
  const { request, env, sqlite } = setup(t);
  env.GITHUB_ISSUES_TOKEN = "test-key";
  env.GITHUB_ISSUES_REPO = "test-org/feedback";
  const github = t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.method === "POST") {
      assert.equal(url, "https://api.github.com/repos/test-org/feedback/issues");
      const issue = JSON.parse(options.body);
      assert.equal(issue.title, "[Feature] Labeled export");
      assert.match(issue.body, /Description/);
      assert.doesNotMatch(options.body, /private@example.com|screenshot/);
      return Response.json({ number: 42 });
    }
    assert.equal(url, "https://api.github.com/repos/test-org/feedback/issues/42");
    return Response.json({ state: "closed" });
  });
  const created = await (await request("", { body: form({ screenshot: png }) })).json();
  assert.equal(created.githubUrl, "https://github.com/test-org/feedback/issues/42");
  sqlite.exec("UPDATE tickets SET github_checked_at = 0");
  const { tickets } = await (await request()).json();
  assert.equal(tickets[0].status, "done");
  assert.equal((await (await request(`/${created.id}`)).json()).status, "done");
  assert.equal(github.mock.callCount(), 2);
});

test("GitHub failure does not prevent creation and pagination uses an owned cursor", async t => {
  const { request, env, sqlite } = setup(t);
  env.GITHUB_ISSUES_TOKEN = "test-key";
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const created = await request("", { body: form({ kind: "issue", page: "/app" }) });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).githubUrl, null);

  const row = sqlite.prepare("SELECT owner FROM tickets").get();
  const insert = sqlite.prepare("INSERT INTO tickets (id, owner, kind, title, description, page, created_at, updated_at) VALUES (?, ?, 'issue', 'Example', 'Details', '/video', ?, ?)");
  for (let index = 0; index < 25; index++) insert.run(crypto.randomUUID(), row.owner, index, index);
  const first = await (await request()).json();
  assert.equal(first.tickets.length, 25);
  const second = await (await request(`?before=${first.nextCursor}`)).json();
  assert.equal(second.tickets.length, 1);
  assert.equal(second.nextCursor, null);
  assert.deepEqual(await (await request(`?before=${first.nextCursor}`, { token: other })).json(), { tickets: [], nextCursor: null });
});

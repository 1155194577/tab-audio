import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { manageKey } from "../worker/mcp-keys.js";
import worker from "../worker/index.js";
import { clearQASession, qaAccountRequest, readQASession, restoreQASession, saveQASession } from "./qa-session.js";

const origin = "https://app.test";
const sha256 = value => createHash("sha256").update(value).digest("hex");
const grant = char => "qag_" + char.repeat(64);

function database(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  for (const file of ["0001_accounts.sql", "0002_voice_mcp.sql", "0007_qa_sign_in.sql", "0008_qa_mcp_session.sql"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
  }
  return {
    sqlite,
    DB: {
      prepare(sql) {
        return { bind(...params) {
          const statement = sqlite.prepare(sql);
          return {
            first: async () => statement.get(...params),
            run: async () => statement.run(...params),
            execute: () => ({ results: statement.all(...params) }),
          };
        } };
      },
      async batch(queries) {
        sqlite.exec("BEGIN");
        try {
          const results = queries.map(query => query.execute());
          sqlite.exec("COMMIT");
          return results;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
    },
  };
}

test("QA grant redemption is single-use and authenticates only the reserved account", async t => {
  const { sqlite, DB } = database(t);
  const keys = [];
  const env = { DB, QA_SIGN_IN_LIMIT: { limit: async ({ key }) => (keys.push(key), { success: true }) } };
  const execute = (path, init) => worker.fetch(new Request(origin + path, init), env);
  const redeem = (body, headers = {}, path = "/api/qa/redeem") => execute(path, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.1", ...headers },
    body: JSON.stringify(body),
  });
  const issue = (value, offset) => sqlite.prepare("INSERT INTO qa_grants VALUES (?, unixepoch() + ?)").run(sha256(value), offset);
  issue(grant("a"), 600);
  issue(grant("b"), -1);
  assert.equal((await redeem({ grant: grant("a"), subject: "other" })).status, 400);
  assert.equal((await redeem({ grant: grant("a") }, { Origin: "https://elsewhere.test" })).status, 403);
  assert.equal((await redeem({ grant: grant("a") }, {}, "/api/qa/redeem?grant=ignored")).status, 400);
  assert.equal((await redeem({ grant: grant("b") })).status, 401);
  assert.equal((await redeem({ grant: grant("c") })).status, 401);
  const responses = await Promise.all([redeem({ grant: grant("a") }), redeem({ grant: grant("a") })]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 401]);
  const issued = responses.find(response => response.ok);
  assert.equal(issued.headers.get("Cache-Control"), "no-store");
  const { token, expiresAt } = await issued.json();
  assert.match(token, /^qa_[a-f0-9]{64}$/);
  assert.ok(Math.abs(expiresAt - Date.now() / 1000 - 7200) < 3);
  assert.equal(sqlite.prepare("SELECT digest FROM qa_sessions").get().digest, sha256(token));
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM qa_grants").get().n, 0);
  assert.ok(keys.every(key => key === "192.0.2.1"));

  const headers = { Authorization: `Bearer ${token}` };
  const usage = await execute("/api/usage", { headers });
  assert.equal(usage.status, 200);
  assert.equal((await usage.json()).plan, "Free");
  assert.equal(sqlite.prepare("SELECT subject FROM accounts").get().subject, "qa:devin");
  assert.equal((await execute("/api/billing/checkout", { method: "POST", headers })).status, 403);
  assert.equal((await execute("/api/usage", { headers: { Authorization: `Bearer qa_${"f".repeat(64)}` } })).status, 401);
  assert.equal((await execute("/api/usage", { headers: { Authorization: `Bearer ${grant("a")}` } })).status, 401);

  sqlite.exec("UPDATE qa_sessions SET expires_at = unixepoch()");
  assert.equal((await execute("/api/usage", { headers })).status, 401);
  sqlite.exec("UPDATE qa_sessions SET expires_at = unixepoch() + 60");
  assert.equal((await execute("/api/qa/logout", { method: "POST", headers })).status, 403);
  assert.equal((await execute("/api/qa/logout", { method: "POST", headers: { ...headers, Origin: origin } })).status, 200);
  assert.equal((await execute("/api/usage", { headers })).status, 401);
  assert.deepEqual(sqlite.prepare("SELECT event FROM qa_audit ORDER BY id").all().map(row => row.event),
    ["grant_issued", "grant_issued", "session_issued", "session_revoked"]);
});

test("a restored QA session does not mask the regular account when missing, expired or revoked", async () => {
  const session = { token: "qa_" + "a".repeat(64), expiresAt: 2 };
  const usage = { plan: "Free", used: 0, limit: 50 };
  let cleared = 0;
  const clear = () => cleared++;
  const loadUsage = received => {
    assert.equal(received, session);
    return Response.json(usage);
  };
  const unexpected = () => assert.fail("Should not make a request without a current QA session");
  assert.equal(await restoreQASession(null, unexpected, clear, 1), null);
  assert.deepEqual(await restoreQASession(session, loadUsage, clear, 1),
    { profile: { name: "QA tester", qa: true }, initialUsage: usage });
  assert.deepEqual(await restoreQASession(session, () => new Response(null, { status: 503 }), clear, 1), { failed: true });
  assert.equal(cleared, 0);
  assert.equal(await restoreQASession(session, unexpected, clear, 2), null);
  assert.equal(await restoreQASession(session, () => new Response(null, { status: 401 }), clear, 1), null);
  assert.equal(cleared, 2);
});

test("the Free plan starts at 50 usable credits and hosted editor AI needs no provider key", async t => {
  const { sqlite, DB } = database(t);
  const grantValue = grant("a");
  sqlite.prepare("INSERT INTO qa_grants VALUES (?, unixepoch() + 600)").run(sha256(grantValue));
  const env = {
    DB, QA_SIGN_IN_LIMIT: { limit: async () => ({ success: true }) },
    AI: { run: async () => ({ response: "Ready" }) },
  };
  const execute = (path, init) => worker.fetch(new Request(origin + path, init), env);
  const signedIn = await execute("/api/qa/redeem", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.1" },
    body: JSON.stringify({ grant: grantValue }),
  });
  assert.equal(signedIn.status, 200);
  const { token } = await signedIn.json();
  const headers = { Authorization: `Bearer ${token}` };
  const getUsage = async () => {
    const response = await execute("/api/usage", { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  const { plan, limit, used } = await getUsage();
  assert.deepEqual({ plan, limit, used }, { plan: "Free", limit: 50, used: 0 });
  const completion = await execute("/api/video-editor-ai/chat/completions", {
    method: "POST", headers, body: JSON.stringify({ messages: [{ role: "user", content: "Ready?" }], tools: [] }),
  });
  assert.equal(completion.status, 200);
  assert.equal((await completion.json()).choices[0].message.content, "Ready");
  assert.equal((await getUsage()).used, 1);
});

test("QA redemption fails closed without the limiter and respects its decision", async () => {
  const request = () => new Request(origin + "/api/qa/redeem", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ grant: grant("a") }),
  });
  assert.equal((await worker.fetch(request(), { DB: {} })).status, 503);
  const result = await worker.fetch(request(), { DB: {}, QA_SIGN_IN_LIMIT: { limit: async () => ({ success: false }) } });
  assert.equal(result.status, 429);
  assert.equal(result.headers.get("Retry-After"), "60");
});

test("QA MCP keys are only valid while the issuing QA session is active", async t => {
  const { sqlite, DB } = database(t);
  const env = { DB, QA_SIGN_IN_LIMIT: { limit: async () => ({ success: true }) } };
  const execute = (path, init) => worker.fetch(new Request(origin + path, init), env);
  const session = "qa_" + "a".repeat(64);
  const issuingDigest = sha256(session);
  const insert = sqlite.prepare("INSERT INTO qa_sessions (digest, expires_at) VALUES (?, unixepoch() + 600)");
  insert.run(issuingDigest);
  const headers = { Origin: origin, Authorization: `Bearer ${session}` };
  const issue = await execute("/api/mcp/key", { method: "POST", headers });
  assert.equal(issue.status, 200);
  const { key } = await issue.json();
  const call = () => execute("/mcp", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal((await call()).status, 200);
  const updateExpiry = sqlite.prepare("UPDATE qa_sessions SET expires_at = unixepoch() + ? WHERE digest = ?");
  updateExpiry.run(-1, issuingDigest);
  assert.equal((await call()).status, 401);
  updateExpiry.run(600, issuingDigest);
  assert.equal((await execute("/api/qa/logout", { method: "POST", headers })).status, 200);
  insert.run(sha256("qa_" + "b".repeat(64)));
  assert.equal((await call()).status, 401);
  assert.equal(await manageKey(DB, "qa:devin", "POST", issuingDigest), null);
});

test("browser QA tokens stay in their session store and are never sent cross-origin or via redirects", () => {
  const store = () => {
    const map = new Map();
    return { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key) };
  };
  const tab = store();
  const session = { token: "qa_" + "1".repeat(64), expiresAt: 2_000_000_000 };
  saveQASession(tab, { ...session, grant: grant("a") });
  assert.deepEqual(readQASession(() => tab), session);
  assert.equal(readQASession(store), null);
  assert.equal(readQASession(() => { throw new Error("Storage unavailable"); }), null);
  const [url, options] = qaAccountRequest(origin, "/api/usage", { headers: { "X-Authgear-ID-Token": "other" } }, session);
  assert.equal(url.href, origin + "/api/usage");
  assert.equal(options.headers.get("Authorization"), `Bearer ${session.token}`);
  assert.equal(options.headers.has("X-Authgear-ID-Token"), false);
  assert.equal(options.redirect, "error");
  assert.equal(options.credentials, "omit");
  assert.throws(() => qaAccountRequest(origin, "//other.test", {}, session), /only for Tab Audio/);
  clearQASession(tab);
  assert.equal(readQASession(() => tab), null);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../worker/index.js";
import { createEditLog } from "./edit-log.js";

test("edit-log routes persist linked, idempotent events and export only the requesting workspace", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0004_edit_log.sql", import.meta.url), "utf8"));
  const DB = { batch: async statements => {
    for (const statement of statements) await statement.run();
  }, prepare: sql => ({ bind: (...params) => ({
    run: async () => sqlite.prepare(sql).run(...params),
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
  }) }) };
  const call = (path, method, key, event, headers = {}) => worker.fetch(new Request("https://test.example" + path, {
    method,
    headers: {
      ...(key && { Authorization: `Bearer tv_${key.repeat(64)}` }),
      ...(event && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: event && JSON.stringify(event),
  }), { DB });
  const read = async key => {
    const response = await call("/api/edit-log.jsonl", "GET", key);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "application/x-ndjson; charset=utf-8");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    return (await response.text()).split("\n").filter(Boolean).map(line => JSON.parse(line));
  };
  const at = "2026-01-01T00:00:00.000Z";
  const entries = Array.from({ length: 36 }, (_, n) => ({
    id: `event-${n}`, flowId: `job-${Math.floor(n / 4)}`, contextId: "project", at,
    surface: ["audio", "campus", "video"][Math.floor(n / 4) % 3],
    kind: ["input", "output", "edit", "approval"][n % 4], data: { text: `第 ${n} 行\nSecond line` },
  }));
  for (const event of [...entries, entries[0]]) assert.equal((await call("/api/edit-log", "POST", "a", event)).status, 204);
  assert.equal((await call("/api/edit-log", "POST", "b", entries[0])).status, 204);
  assert.equal((await call("/api/edit-log", "POST", "a", { ...entries[0], surface: "unknown" })).status, 400);
  assert.equal((await call("/api/edit-log", "POST", "a", { ...entries[0], data: "z".repeat(512 * 1024) })).status, 413);
  assert.equal((await call("/api/edit-log", "POST", null, entries[0])).status, 401);
  assert.equal((await call("/api/edit-log.jsonl", "GET", null)).status, 401);
  assert.equal((await call("/api/edit-log.jsonl", "GET", "a", undefined, { Origin: "https://other.example" })).status, 403);
  assert.deepEqual(await read("a"), entries);
  assert.deepEqual(await read("b"), [entries[0]]);
  assert.deepEqual(await read("c"), []);
  const { owner } = sqlite.prepare("SELECT owner FROM edit_log ORDER BY sequence LIMIT 1").get();
  const seed = sqlite.prepare(`INSERT INTO edit_log (owner,event_id,surface,kind,flow_id,occurred_at,data)
    VALUES (?, ?, 'audio', 'input', 'seed', ?, 'null')`);
  for (let i = entries.length; i < 1000; i++) seed.run(owner, `seed-${i}`, at);
  const latest = { ...entries[0], id: "latest" };
  assert.equal((await call("/api/edit-log", "POST", "a", latest)).status, 204);
  const retained = await read("a");
  assert.equal(retained.length, 1000);
  assert.equal(retained[0].id, entries[1].id);
  assert.deepEqual(retained.at(-1), latest);
  assert.deepEqual(await read("b"), [entries[0]]);
  sqlite.close();
});

test("client coalesces drafts and exports even after a logging request fails", async () => {
  const sent = [];
  const log = createEditLog("campus", async (path, options) => {
    if (path === "/api/edit-log.jsonl") return new Response("export\n");
    const event = JSON.parse(options.body);
    sent.push(event);
    if (event.kind === "edit") throw new Error("Offline");
    return new Response(null, { status: 204 });
  });
  log.draft("script", "edit", "lesson", { value: "first" });
  log.draft("script", "edit", "lesson", { value: "last" });
  log.record("approval", "lesson", { script: "last" });
  assert.equal(await (await log.export()).text(), "export\n");
  assert.deepEqual(sent.map(({ kind, flowId, data }) => ({ kind, flowId, data })), [
    { kind: "edit", flowId: "lesson", data: { field: "script", value: "last" } },
    { kind: "approval", flowId: "lesson", data: { script: "last" } },
  ]);
});

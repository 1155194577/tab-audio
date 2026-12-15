import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../worker/index.js";
import { comfyExamples, comfyOutput, parseComfyWorkflow, runComfyWorkflow } from "./video-editor-comfy.js";

test("the workflow editor accepts API graphs and rejects normal canvas exports", () => {
  assert.deepEqual(parseComfyWorkflow(JSON.stringify(comfyExamples.image)), comfyExamples.image);
  assert.deepEqual(parseComfyWorkflow(JSON.stringify(comfyExamples.video)), comfyExamples.video);
  assert.throws(() => parseComfyWorkflow('{"nodes":[],"links":[]}'), /API Format/);
});

test("partial and rejected workflows report skipped output nodes", async () => {
  const warning = "Skipped output nodes 7 (node 2: Invalid model selection).";
  const { signal } = new AbortController();
  const outputs = [{ name: "ComfyUI.png", type: "image/png" }];
  const run = result => runComfyWorkflow(async (_path, options) => Response.json(
    options.method === "POST" ? { job: "fc-MOCK.1234567890.sig" } : { ...result, node_errors: [warning] },
  ), "image", comfyExamples.image, signal, 0);
  const partial = await run({ status: "completed", outputs });
  assert.deepEqual(partial.outputs, outputs);
  assert.deepEqual(partial.warnings, [warning]);
  await assert.rejects(run({ status: "failed", error: "ComfyUI rejected the workflow." }), {
    message: "ComfyUI rejected the workflow. " + warning,
  });
});

test("signed-in workflow goes from submit to polling to an importable media File via the Worker", async t => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  for (const migration of ["0001_accounts.sql", "0002_voice_mcp.sql", "0007_qa_sign_in.sql", "0008_qa_mcp_session.sql"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), "utf8"));
  }
  const token = "qa_" + "a".repeat(64);
  const digest = createHash("sha256").update(token).digest("hex");
  sqlite.prepare("INSERT INTO qa_sessions (digest, expires_at) VALUES (?, unixepoch() + 600)").run(digest);
  const env = {
    COMFY_MODAL_URL: "https://modal.test",
    COMFY_MODAL_TOKEN: "test-only",
    DB: {
      prepare(sql) {
        return { bind(...params) {
          const stmt = sqlite.prepare(sql);
          return { first: async () => stmt.get(...params), run: async () => stmt.run(...params) };
        } };
      },
    },
  };
  const calls = [];
  let polls = 0;
  let rejection;
  const output = { name: "ComfyUI_00001_.png", type: "image/png" };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.origin, "https://modal.test");
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers.Authorization, "Bearer test-only");
    assert.match(options.headers["X-Comfy-Owner"], /^[a-f0-9]{64}$/);
    const path = url.pathname;
    calls.push(path);
    if (path === "/jobs") {
      const { kind, workflow } = JSON.parse(options.body);
      assert.equal(options.method, "POST");
      if (kind === "video") return Response.json({ error: "Unsupported node" }, { status: rejection ?? 400 });
      assert.deepEqual(workflow, comfyExamples.image);
      return Response.json({ job: "fc-MOCK.1234567890.sig" }, { status: 202 });
    }
    if (path.endsWith("/outputs/0")) {
      return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "Content-Type": output.type } });
    }
    return Response.json(++polls === 1 ? { status: "running" } : { status: "completed", outputs: [output] });
  });
  const request = (path, options, authorization = token) => worker.fetch(new Request("https://editor.test" + path, {
    ...options, headers: { ...options?.headers, Authorization: "Bearer " + authorization, "X-Comfy-Owner": "spoofed" },
  }), env);
  assert.equal((await request("/api/video-editor-comfy/jobs", { method: "POST" }, "bad")).status, 401);
  assert.deepEqual(calls, []);
  const { signal } = new AbortController();
  const { job, outputs } = await runComfyWorkflow(request, "image", comfyExamples.image, signal, 0);
  const file = await comfyOutput(request, job, 0, outputs[0], signal);
  assert.equal(file.name, output.name);
  assert.equal(file.type, output.type);
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [137, 80, 78, 71]);
  assert.deepEqual(calls, ["/jobs", "/jobs/" + job, "/jobs/" + job, "/jobs/" + job + "/outputs/0"]);
  assert.equal(sqlite.prepare("SELECT used FROM accounts").get().used, 1);
  await assert.rejects(runComfyWorkflow(request, "video", comfyExamples.video, signal, 0), /Unsupported node/);
  assert.equal(sqlite.prepare("SELECT used FROM accounts").get().used, 1);
  for (const [status, message] of [
    [401, /generation is unavailable/],
    [403, /generation is unavailable/],
    [404, /Unsupported node/],
    [503, /generation is unavailable/],
  ]) {
    rejection = status;
    await assert.rejects(runComfyWorkflow(request, "video", comfyExamples.video, signal, 0), message);
    assert.equal(sqlite.prepare("SELECT used FROM accounts").get().used, 1, `HTTP ${status} must refund the reserved credit`);
  }
});

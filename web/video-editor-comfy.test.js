import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../worker/index.js";
import {
  addComfyNode, autoLayoutComfyGraph, bezierWirePath, COMFY_NODE_SPECS, connectComfyNodes,
  deleteComfyNode, disconnectComfyInput, extractComfyEdges, getNodeInputPorts, getNodeLayout,
  updateComfyInput,
} from "./comfy-graph.js";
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

test("autoLayoutComfyGraph orders starter workflows left-to-right without overlapping nodes", () => {
  for (const [label, graph] of Object.entries(comfyExamples)) {
    const positions = autoLayoutComfyGraph(graph);
    const edges = extractComfyEdges(graph);
    assert.ok(edges.length > 0, `${label} starter must have edges`);
    for (const edge of edges) {
      assert.ok(positions[edge.fromId].x < positions[edge.toId].x,
        `${label}: ${edge.fromId} must be left of ${edge.toId}`);
    }
    const boxes = Object.entries(graph).map(([id, node]) => {
      const layout = getNodeLayout(id, node, graph);
      return { id, x: positions[id].x, y: positions[id].y, w: layout.width, h: layout.height };
    });
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        assert.equal(overlaps, false, `${label}: nodes ${a.id} and ${b.id} must not overlap`);
      }
    }
  }
  const cyclic = {
    "1": { class_type: "ModelSamplingSD3", inputs: { model: ["2", 0], shift: 5 } },
    "2": { class_type: "ModelSamplingSD3", inputs: { model: ["1", 0], shift: 3 } },
  };
  const cyclicPos = autoLayoutComfyGraph(cyclic);
  assert.ok(Number.isFinite(cyclicPos["1"].x) && Number.isFinite(cyclicPos["2"].x));
});

test("graph mutations connect, disconnect, add, update, and delete nodes while keeping API JSON valid", () => {
  const base = structuredClone(comfyExamples.image);
  const added = addComfyNode(base, "FluxGuidance");
  assert.equal(added.id, "8");
  assert.equal(added.graph["8"].class_type, "FluxGuidance");
  const wired = connectComfyNodes(added.graph, "2", 0, "8", "conditioning");
  assert.deepEqual(wired["8"].inputs.conditioning, ["2", 0]);
  const rewired = connectComfyNodes(wired, "8", 0, "5", "positive");
  assert.deepEqual(rewired["5"].inputs.positive, ["8", 0]);
  // Rejects self-loops and model filename links.
  assert.equal(connectComfyNodes(rewired, "8", 0, "8", "conditioning"), rewired);
  assert.equal(connectComfyNodes(rewired, "1", 0, "1", "ckpt_name"), rewired);
  assert.equal(connectComfyNodes(rewired, "2", 0, "1", "ckpt_name"), rewired);
  const updated = updateComfyInput(rewired, "8", "guidance", 4.5);
  assert.equal(updated["8"].inputs.guidance, 4.5);
  const unlinked = disconnectComfyInput(updated, "5", "positive");
  assert.equal(Object.hasOwn(unlinked["5"].inputs, "positive"), false);
  const removed = deleteComfyNode(updated, "8");
  assert.equal(Object.hasOwn(removed, "8"), false);
  assert.equal(Object.hasOwn(removed["5"].inputs, "positive"), false);
  // Refuses to delete the last remaining node.
  const single = { "1": { class_type: "SaveImage", inputs: { filename_prefix: "ComfyUI" } } };
  assert.equal(deleteComfyNode(single, "1"), single);
  // Resulting mutated graphs still pass parseComfyWorkflow.
  assert.deepEqual(parseComfyWorkflow(JSON.stringify(removed)), removed);
  assert.match(bezierWirePath(10, 20, 200, 80), /^M 10 20 C .+ 200 80$/);
  assert.ok(Object.keys(COMFY_NODE_SPECS).includes("KSampler"));
  assert.ok(Object.keys(COMFY_NODE_SPECS).includes("WanImageToVideo"));
  const tiled = addComfyNode(base, "VAEDecodeTiled");
  assert.deepEqual(tiled.graph[tiled.id].inputs, {
    tile_size: 512,
    overlap: 64,
    temporal_size: 64,
    temporal_overlap: 8,
  });
  // Rejects multi-hop cycles (e.g. downstream VAEDecode -> WanImageToVideo.start_image).
  const videoBase = structuredClone(comfyExamples.video);
  assert.equal(connectComfyNodes(videoBase, "9", 0, "6", "start_image"), videoBase);
  // Unlinking WanImageToVideo's optional start_image keeps its IMAGE socket available.
  const withUpstreamDecoder = addComfyNode(videoBase, "VAEDecode");
  const wanWithImage = connectComfyNodes(withUpstreamDecoder.graph, withUpstreamDecoder.id, 0, "6", "start_image");
  assert.deepEqual(wanWithImage["6"].inputs.start_image, [withUpstreamDecoder.id, 0]);
  const wanUnlinked = disconnectComfyInput(wanWithImage, "6", "start_image");
  const startPort = getNodeInputPorts(wanUnlinked["6"]).find(p => p.key === "start_image");
  assert.deepEqual(startPort, { key: "start_image", type: "IMAGE", link: null });
});

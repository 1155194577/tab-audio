import assert from "node:assert/strict";
import test from "node:test";
import { createTauriEngine, createWasmEngine, isTauri } from "./engine.js";

test("isTauri detects Tauri internals invoke function", () => {
  assert.equal(isTauri({}), false);
  assert.equal(isTauri({ __TAURI_INTERNALS__: {} }), false);
  assert.equal(isTauri({ __TAURI_INTERNALS__: { invoke: () => {} } }), true);
});

test("createTauriEngine forwards commands and converts alignment audio to Float32Array", async () => {
  const calls = [];
  const engine = createTauriEngine(async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "editor_snapshot") return JSON.stringify({ title: "Demo", codec: "crossfade" });
    if (cmd === "editor_transport") return JSON.stringify({ position: 1.25, playing: false });
    if (cmd === "editor_alignment_audio") return [0.25, -0.5];
    if (cmd === "editor_review_suggestion") return true;
    return null;
  });

  assert.equal(engine.isDesktop, true);
  assert.deepEqual(await engine.snapshot(), { title: "Demo", codec: "crossfade" });
  assert.deepEqual(await engine.transport(), { position: 1.25, playing: false });
  await engine.setCodec("mimi");
  const audio = await engine.alignmentAudio(2);
  assert.ok(audio instanceof Float32Array);
  assert.deepEqual(Array.from(audio), [0.25, -0.5]);
  assert.equal(await engine.reviewSuggestion(0, true), true);
  await engine.setTranscript(undefined);
  await engine.rewrite(Uint32Array.from([1, 2]), undefined);

  assert.deepEqual(calls, [
    ["editor_snapshot", undefined],
    ["editor_transport", undefined],
    ["editor_set_codec", { codec: "mimi" }],
    ["editor_alignment_audio", { revision: 2 }],
    ["editor_review_suggestion", { index: 0, accept: true }],
    ["editor_set_transcript", { parts: null }],
    ["editor_rewrite", { indexes: [1, 2], goal: null }],
  ]);
});

test("createWasmEngine adapts synchronous BrowserEditor methods", async () => {
  const calls = [];
  const raw = {
    snapshot: () => JSON.stringify({ title: "Web" }),
    transport: () => JSON.stringify({ playing: true }),
    recording_feedback: () => ({ elapsed: 1250, level: 0.5 }),
    command: (action) => calls.push(["command", action]),
    set_codec: (codec) => calls.push(["set_codec", codec]),
    alignment_audio: () => new Float32Array([0.5]),
    apply_alignment: () => {},
    finish_save: () => {},
    review_suggestion: (...args) => { calls.push(["review_suggestion", ...args]); return true; },
    seek: () => {},
    jump_word: () => {},
    plan_input: (...args) => { calls.push(["plan_input", ...args]); return "input"; },
    plan: (...args) => { calls.push(["plan", ...args]); return Uint32Array.of(2); },
    completion: () => " world",
    rewrite: () => undefined,
    open_feedback: () => true,
    save_feedback: () => undefined,
    cancel_feedback: () => {},
    pause: () => {},
    set_transcript: () => {},
  };

  const engine = createWasmEngine(raw);
  assert.equal(engine.isDesktop, false);
  assert.deepEqual(await engine.snapshot(), { title: "Web" });
  assert.deepEqual(await engine.transport(), { playing: true });
  assert.deepEqual(engine.recordingFeedback(), { elapsed: 1250, level: 0.5 });
  await engine.command("play");
  await engine.setCodec("crossfade");
  assert.equal(engine.planInput("trim", "scope"), "input");
  assert.deepEqual(await engine.plan("trim", "edits", "scope"), Uint32Array.of(2));
  assert.equal(await engine.reviewSuggestion(2, true, true), true);
  assert.equal(await engine.completion("hello"), " world");
  assert.deepEqual(calls, [
    ["command", "play"],
    ["set_codec", "crossfade"],
    ["plan_input", "trim", "scope"],
    ["plan", "trim", "edits", "scope"],
    ["review_suggestion", 2, true, true],
  ]);
});

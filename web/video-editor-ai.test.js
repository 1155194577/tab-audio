import assert from "node:assert/strict";
import { test } from "node:test";
import { assertTabAudioTool, serializeTabAudioCompletion, tabAudioTools } from "./video-editor-ai.js";
import { editorAIInput } from "../worker/video-editor-ai.js";

test("hosted AI advertises and executes only supported timeline tools", () => {
  const allowed = { function: { name: "list_text_clips" } };
  const unsupported = { function: { name: "inspect_media" } };
  assert.deepEqual(tabAudioTools([allowed, unsupported]), [allowed]);
  assert.doesNotThrow(() => assertTabAudioTool(allowed.function.name));
  assert.throws(() => assertTabAudioTool(unsupported.function.name), /unsupported timeline tool/);
});

test("hosted AI compacts large and older tool replies while preserving the newest replies and tool IDs", () => {
  const latest = { role: "user", content: "Move the first caption." };
  const longResult = JSON.stringify({ ok: true, data: [{ id: "first-clip", text: "字幕".repeat(12_000) }] });
  const messages = [latest, ...Array.from({ length: 40 }, (_, index) => {
    const id = `call_${index}`;
    return [
      { role: "assistant", content: null, tool_calls: [
        { id, type: "function", function: { name: "list_text_clips", arguments: "{}" } },
      ] },
      { role: "tool", tool_call_id: id, content: index === 39 ? "latest reply" : longResult },
    ];
  }).flat(), latest];
  const input = { messages, tools: [] };
  assert.ok(Buffer.byteLength(JSON.stringify(input)) > 128 * 1024);
  const payload = serializeTabAudioCompletion(input);
  const parsed = JSON.parse(payload);
  assert.ok(Buffer.byteLength(payload) <= 96 * 1024);
  assert.ok(editorAIInput(parsed));
  assert.equal(parsed.messages[2].tool_call_id, "call_0");
  assert.match(parsed.messages[2].content, /Earlier tool result omitted/);
  assert.match(parsed.messages.at(-4).content, /first-clip.*\n\[Tool result truncated\.\]/);
  assert.deepEqual(parsed.messages.at(-2), messages.at(-2));
  assert.deepEqual(parsed.messages.at(-1), latest);
  assert.equal(messages[2].content, longResult);
});

test("hosted AI leaves short transcripts unchanged and reports a request that cannot fit", () => {
  const input = { messages: [{ role: "user", content: "List the tracks" }], tools: [] };
  assert.deepEqual(JSON.parse(serializeTabAudioCompletion(input)), input);
  assert.throws(() => serializeTabAudioCompletion({
    ...input, messages: [{ role: "user", content: "字幕".repeat(20_000) }],
  }), /Start a new chat/);
});

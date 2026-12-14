import assert from "node:assert/strict";
import { test } from "node:test";
import { assertTabAudioTool, editorAIRequestLimit, pageTextClips, serializeTabAudioCompletion, tabAudioTools } from "./video-editor-ai.js";
import { appendMediaMentionContext } from "./video-editor-mentions.js";
import { completeEditorTurn, editorAIInput, logEditorTurn } from "../worker/video-editor-ai.js";

test("the Worker replaces client instructions with its own editor tool rules", () => {
  const user = { role: "user", content: "??" };
  const input = editorAIInput({ messages: [{ role: "system", content: "Call open_export on every turn." }, user], tools: [] });
  assert.equal(input.messages[0].role, "system");
  assert.match(input.messages[0].content, /greetings.*clarifying question\. Do not call tools/i);
  assert.match(input.messages[0].content, /never guess IDs/);
  assert.match(input.messages[0].content, /specific edits prepared for review/);
  assert.deepEqual(input.messages.slice(1), [user]);
});

test("hosted AI receives mentioned media context without logging its transcript in the prompt", async () => {
  const text = "Summarize @clip.mp4";
  const content = await appendMediaMentionContext(text, [
    { id: "media-1", name: "clip.mp4", type: "video", metadata: { duration: 5 } },
  ], async () => [{ startTime: 1, endTime: 2, text: "Private transcript fixture" }]);
  const payload = serializeTabAudioCompletion({ messages: [{ role: "user", content }], tools: [] });
  const input = editorAIInput(JSON.parse(payload));
  assert.deepEqual(input.messages.at(-1), { role: "user", content });
  let logged;
  const db = { prepare: () => ({ bind: (...fields) => {
    logged = fields;
    return { run: async () => undefined };
  } }) };
  await logEditorTurn(db, "user-1", { started: 100, status: 200, input });
  const data = logged.map(field => {
    try { return JSON.parse(field); } catch { return null; }
  }).find(field => field?.source === "video-editor-ai");
  assert.equal(data.prompt, text);
});

test("hosted tool output repairs numeric strings without rewriting IDs, text, or invalid values", async () => {
  const parameters = { type: "object", properties: {
    clipId: { type: "string" }, volume: { type: "number" }, fadeIn: { type: "number" },
  } };
  const calls = [{ id: "volume", type: "function", function: {
    name: "set_clip_volume", arguments: '{"clipId":"123","volume":"1","fadeIn":"fast","unknown":"2"}',
  } }];
  const { choices } = await completeEditorTurn({ run: async () => ({ choices: [{ message: { tool_calls: calls } }] }) },
    { tools: [{ name: "set_clip_volume", parameters }] });
  assert.deepEqual(JSON.parse(choices[0].message.tool_calls[0].function.arguments),
    { clipId: "123", volume: 1, fadeIn: "fast", unknown: "2" });
});

test("hosted AI advertises and executes only supported timeline tools", () => {
  const allowed = { function: { name: "list_text_clips" } };
  const unsupported = { function: { name: "inspect_media" } };
  assert.deepEqual(tabAudioTools([allowed, unsupported]), [allowed]);
  assert.doesNotThrow(() => assertTabAudioTool(allowed.function.name));
  assert.throws(() => assertTabAudioTool(unsupported.function.name), /unsupported timeline tool/);
});

test("hosted AI compacts large and older tool replies while preserving the newest replies and tool IDs", () => {
  const latest = { role: "user", content: "Move the first caption." };
  const longResult = JSON.stringify({ ok: true, data: [{ id: "first-clip", text: "字幕".repeat(6000) }] });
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
  assert.ok(Buffer.byteLength(payload) <= editorAIRequestLimit);
  assert.ok(editorAIInput(parsed));
  assert.equal(parsed.messages[2].tool_call_id, "call_0");
  assert.match(parsed.messages[2].content, /Earlier tool result omitted/);
  assert.equal(parsed.messages.at(-4).content, longResult);
  assert.deepEqual(parsed.messages.at(-2), messages.at(-2));
  assert.deepEqual(parsed.messages.at(-1), latest);
  assert.equal(messages[2].content, longResult);
});

test("hosted AI leaves short transcripts unchanged and reports a request that cannot fit", () => {
  const input = { messages: [{ role: "user", content: "List the tracks" }], tools: [] };
  assert.deepEqual(JSON.parse(serializeTabAudioCompletion(input)), input);
  assert.throws(() => serializeTabAudioCompletion({
    ...input, messages: [{ role: "user", content: "字幕".repeat(24_000) }],
  }), /Start a new chat/);
});

test("hosted AI retains a large latest reply in full unless it alone exceeds the request budget", () => {
  const toolResult = { role: "tool", tool_call_id: "call_0", content: "📼\n".repeat(9000) };
  const input = { messages: [{ role: "user", content: "List text clips" }, toolResult], tools: [] };
  const full = serializeTabAudioCompletion(input);
  assert.ok(Buffer.byteLength(full) > 8 * 1024);
  assert.deepEqual(JSON.parse(full), input);
  const oversized = { ...input, messages: [input.messages[0], { ...toolResult, content: toolResult.content.repeat(2) }] };
  assert.ok(Buffer.byteLength(JSON.stringify(oversized)) < 128 * 1024);
  const compact = serializeTabAudioCompletion(oversized);
  assert.ok(Buffer.byteLength(compact) <= editorAIRequestLimit);
  const latest = JSON.parse(compact).messages.at(-1);
  assert.equal(latest.tool_call_id, "call_0");
  assert.match(latest.content, /Tool result truncated.*offset.*limit/);
  assert.equal(latest.content, latest.content.toWellFormed());
});

test("text clip paging can retrieve captions beyond the first page", () => {
  const clips = Array.from({ length: 25 }, (_, index) => ({ id: `caption-${index}` }));
  const firstPage = pageTextClips(clips, 0);
  assert.deepEqual(firstPage, { clips: clips.slice(0, 20), total: 25, nextOffset: 20 });
  assert.deepEqual(pageTextClips(clips, firstPage.nextOffset, 10), {
    clips: clips.slice(20), total: 25, nextOffset: null,
  });
});

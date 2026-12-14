import assert from "node:assert/strict";
import { test } from "node:test";
import { assertTabAudioTool, tabAudioTools } from "./video-editor-ai.js";

test("hosted AI advertises and executes only supported timeline tools", () => {
  const allowed = { function: { name: "list_text_clips" } };
  const unsupported = { function: { name: "inspect_media" } };
  assert.deepEqual(tabAudioTools([allowed, unsupported]), [allowed]);
  assert.doesNotThrow(() => assertTabAudioTool(allowed.function.name));
  assert.throws(() => assertTabAudioTool(unsupported.function.name), /unsupported timeline tool/);
});

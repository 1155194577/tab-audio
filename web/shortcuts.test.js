import assert from "node:assert/strict";
import test from "node:test";
import { editorShortcut, transcriptText, typingShortcut } from "./shortcuts.js";

test("review shortcuts apply, skip and go back without taking Tab after review", () => {
  assert.equal(editorShortcut({ key: "Tab" }, true, false), "apply");
  assert.equal(editorShortcut({ key: "Tab", shiftKey: true }, true, false), "previous");
  assert.equal(editorShortcut({ key: "Escape" }, true, false), "skip");
  assert.equal(editorShortcut({ key: "Tab" }, false, false), null);
  assert.equal(editorShortcut({ key: "Tab", repeat: true }, true, false), null);
});

test("editor shortcuts respect the platform modifier and suppress repeated playback", () => {
  assert.equal(editorShortcut({ key: "i", ctrlKey: true }, true, false), "agent");
  assert.equal(editorShortcut({ key: "i", metaKey: true }, true, true), "agent");
  assert.equal(editorShortcut({ key: "i", ctrlKey: true }, true, true), null);
  assert.equal(editorShortcut({ key: "Z", shiftKey: true, metaKey: true }, true, true), "redo");
  assert.equal(editorShortcut({ key: " ", repeat: true }, true, false), null);
  assert.equal(editorShortcut({ key: " ", ctrlKey: true }, true, false), null);
  assert.equal(editorShortcut({ key: " " }, false, false), "play");
  assert.equal(editorShortcut({ key: "ArrowRight", repeat: true }, false, false), "move");
});

test("save uses the platform shortcut without extra modifiers", () => {
  assert.equal(editorShortcut({ key: "s", ctrlKey: true }, true, false), "save");
  assert.equal(editorShortcut({ key: "s", ctrlKey: true, repeat: true }, true, false), "save");
  assert.equal(editorShortcut({ key: "S", metaKey: true }, false, true), "save");
  assert.equal(editorShortcut({ key: "s", ctrlKey: true }, false, true), null);
  assert.equal(editorShortcut({ key: "s", metaKey: true }, false, false), null);
  assert.equal(editorShortcut({ key: "S", ctrlKey: true, shiftKey: true }, true, false), null);
  assert.equal(editorShortcut({ key: "s", ctrlKey: true, altKey: true }, true, false), null);
  assert.equal(editorShortcut({ key: "s", ctrlKey: true, metaKey: true }, true, false), null);
});

test("Rewrite uses the platform command-period shortcut", () => {
  assert.equal(editorShortcut({ key: ".", ctrlKey: true }, false, false), "rewrite");
  assert.equal(editorShortcut({ key: ".", metaKey: true }, false, true), "rewrite");
  assert.equal(editorShortcut({ key: "." }, false, false), null);
});

test("transcript drafts take plain Tab and Escape and accept printable text", () => {
  assert.equal(typingShortcut({ key: "Tab" }, true, false), "applyTyping");
  assert.equal(typingShortcut({ key: "Escape" }, false, true), "skipTyping");
  assert.equal(typingShortcut({ key: "Tab", shiftKey: true }, true, false), null);
  assert.equal(typingShortcut({ key: "Tab" }, false, false), null);
  assert.equal(transcriptText({ key: "A", shiftKey: true }), "A");
  assert.equal(transcriptText({ key: "🙂" }), "🙂");
  for (const event of [{ key: " " }, { key: "ArrowLeft" }, { key: "a", ctrlKey: true },
    { key: "a", metaKey: true }, { key: "a", isComposing: true }]) {
    assert.equal(transcriptText(event), null);
  }
});

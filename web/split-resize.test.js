import assert from "node:assert/strict";
import { test } from "node:test";
import { readSplit, splitResizeHandlers, splitStorageKey } from "./split-resize.js";

test("loads and clamps saved split sizing, defaulting to equal panes", () => {
  for (const [saved, expected] of [[null, 50], ["", 50], ["bad", 50], ["62", 62], ["12", 20], ["92", 80]]) {
    assert.equal(readSplit({ getItem: (key) => key === splitStorageKey ? saved : null }), expected);
  }
});

test("a captured drag uses pane width, clamps both ways, and ignores other pointers", () => {
  const ratios = [];
  const pointer = { current: null };
  const events = splitResizeHandlers(pointer, 50, () => 500, (ratio) => ratios.push(ratio));
  const currentTarget = { setPointerCapture: (id) => assert.equal(id, 1) };
  events.onPointerDown({ currentTarget, pointerId: 1, isPrimary: true, button: 0, clientX: 280 });
  events.onPointerMove({ pointerId: 2, clientX: 800 });
  events.onPointerMove({ pointerId: 1, clientX: 330 });
  events.onPointerMove({ pointerId: 1, clientX: 800 });
  events.onPointerUp({ pointerId: 1, clientX: 0 });
  events.onPointerMove({ pointerId: 1, clientX: 330 });
  assert.deepEqual(ratios, [60, 80, 20]);
});

test("pointer cancellation stops resizing, while keyboard steps and double-click resets", () => {
  const ratios = [];
  const pointer = { current: null };
  const events = splitResizeHandlers(pointer, 79, () => 500, (ratio) => ratios.push(ratio));
  events.onPointerDown({ currentTarget: { setPointerCapture() {} }, pointerId: 1, isPrimary: true, button: 0, clientX: 100 });
  events.onPointerCancel({ pointerId: 1 });
  events.onPointerMove({ pointerId: 1, clientX: 50 });
  const handled = [];
  for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", "Tab"]) {
    events.onKeyDown({ key, preventDefault: () => handled.push(key) });
  }
  events.onDoubleClick();
  assert.deepEqual(handled, ["ArrowLeft", "ArrowRight", "Home", "End"]);
  assert.deepEqual(ratios, [74, 80, 20, 80, 50]);
});

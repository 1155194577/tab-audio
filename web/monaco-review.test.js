import assert from "node:assert/strict";
import { test } from "node:test";
import { installInlineReview } from "./monaco-review.js";

function reviewEditor(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const activeMenus = new Set();
  const proposals = [];
  const events = {};
  const selection = { isEmpty: () => true };
  const position = { lineNumber: 1, column: 2 };
  const monaco = {
    Range: { fromPositions: () => ({}) },
    editor: { GlyphMarginLane: { Left: 1 }, MouseTargetType: { CONTENT_TEXT: 1 },
      ContentWidgetPositionPreference: { BELOW: 2, ABOVE: 1 }, InjectedTextCursorStops: { None: 3 } },
    KeyCode: { Tab: 1, Escape: 2 },
  };
  const editor = {
    createDecorationsCollection: () => ({ clear() {}, set() {} }),
    createContextKey: () => ({ set() {} }),
    addGlyphMarginWidget(widget) { this.pill = widget.getDomNode(); },
    removeGlyphMarginWidget() { this.pill = null; },
    addContentWidget(widget) { activeMenus.add(widget); widget.getPosition(); },
    removeContentWidget(widget) { activeMenus.delete(widget); },
    addCommand() {}, render() {},
    getPosition: () => position,
    getSelection: () => selection,
  };
  for (const name of ["onKeyDown", "onDidChangeCursorSelection", "onMouseMove", "onMouseLeave"]) {
    editor[name] = (listener) => { events[name] = listener; return { dispose() {} }; };
  }
  const previousDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({ setAttribute() {}, append(node) { this.firstChild ??= node; }, focus() {} }),
  };
  t.after(() => { globalThis.document = previousDocument; });
  const model = { getOffsetAt: (pos) => pos.column - 1, getPositionAt: () => position, getValue: () => "one two" };
  const review = installInlineReview(monaco, editor, model, {
    proposed: () => [{ index: 0, start: 1, ranges: [] }],
    current: () => ({ visible: true, modifying: () => false, onProposal: (index) => proposals.push(index) }),
    review() {},
  });
  t.after(() => review.dispose());
  return { review, editor, selection, events, activeMenus, proposals };
}

test("moving the caret closes the gutter menu and allows another proposal", (t) => {
  const { review, editor, selection, events, activeMenus, proposals } = reviewEditor(t);
  review.watchCaret();
  t.mock.timers.tick(1000);
  editor.pill.onclick();
  assert.equal(activeMenus.size, 1);

  events.onDidChangeCursorSelection({ selection });
  assert.equal(activeMenus.size, 0);
  t.mock.timers.tick(1000);
  assert.deepEqual(proposals, [0, null, 0]);
});

test("a proposal stays available when the pointer moves to the side queue", (t) => {
  const { editor, events, proposals } = reviewEditor(t);
  const hover = (column) => events.onMouseMove({ target: { type: 1, position: { column } } });
  hover(2);
  events.onMouseLeave();
  t.mock.timers.tick(1000);
  assert.deepEqual(proposals, []);

  hover(2);
  t.mock.timers.tick(1000);
  hover(3);
  events.onMouseLeave();
  assert.ok(editor.pill);
  assert.deepEqual(proposals, [0]);
});

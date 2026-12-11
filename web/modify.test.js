import assert from "node:assert/strict";
import test from "node:test";
import { retainModifyDraft } from "./modify.js";

const words = [
  { text: "first", start: 0, end: 1, paragraph: 0 },
  { text: "second", start: 1, end: 2, paragraph: 0 },
  { text: "third", start: 2, end: 3, paragraph: 0 },
];
const draft = { start: 1, end: 2, goal: "Tighten", words };
const session = { canEditTranscript: true, words, removed: [false, false, false] };

test("unrelated snapshot updates preserve the Modify draft", () => {
  assert.equal(retainModifyDraft(draft, {
    ...session, words: words.map((word) => ({ ...word })), removed: [true, false, false],
  }), draft);
});

test("a transcript edit or undo invalidates the saved selection indexes", () => {
  assert.equal(retainModifyDraft(draft, { ...session, words: words.slice(1) }), null);
  assert.equal(retainModifyDraft(draft, {
    ...session, words: [words[1], words[2], { ...words[0], start: 3, end: 4 }],
  }), null);
});

test("undoing text after the selection preserves the Modify instruction", () => {
  assert.equal(retainModifyDraft(draft, {
    ...session, words: words.slice(0, 2), removed: [false, false],
  }), draft);
  assert.equal(retainModifyDraft(draft, {
    ...session, words: words.slice(0, 1), removed: [false],
  }), null);
});

test("Modify closes when the transcript or selected words are no longer displayed", () => {
  assert.equal(retainModifyDraft(draft, { canEditTranscript: false, words: [], removed: [] }), null);
  assert.equal(retainModifyDraft(draft, { ...session, removed: [false, true, false] }), null);
});

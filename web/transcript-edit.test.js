import assert from "node:assert/strict";
import { test } from "node:test";
import { inlineReviews, keptAfterCut, nearestReview, plannerScope, playheadEditorOffset, rewriteSelection, sameRewriteScope, suggestionEdits, transcriptChanged, transcriptParts, transcriptText } from "./transcript-edit.js";

const words = ["Hi,", "I", "am", "I", "Sam."].map((text, index) => ({
  text, source: index + 10, start: index, end: index + 0.5, paragraph: index < 3 ? 0 : 1,
}));

test("chooses only the nearest pending inline review, including gaps", () => {
  const pending = (start, end) => ({ decision: "pending", cut: { start, end } });
  const text = transcriptText(words);
  const reviews = inlineReviews(words, text, [pending(0, 0.5), pending(3.5, 4), pending(4, 4.5),
    { ...pending(2, 2.5), decision: "skipped" }]);
  assert.deepEqual(reviews.map(({ index }) => index), [0, 1, 2]);
  assert.deepEqual(reviews[1].ranges, []);
  assert.equal(nearestReview(reviews, text.indexOf("Sam") + 1).index, 2);
  assert.equal(nearestReview(reviews, 0).index, 0);
});

test("Modify retains its instruction only when the selected text and sources still match", () => {
  const text = transcriptText(words);
  const offsets = { start: 4, end: 5 };
  const scope = rewriteSelection(words, text, words, offsets);
  assert.deepEqual(scope, { text: "I", sources: [11] });
  assert.equal(sameRewriteScope(scope, rewriteSelection(words, text.slice(0, 7), words, offsets)), true);
  assert.equal(sameRewriteScope(scope, rewriteSelection(words, text.slice(4), words, offsets)), false);
  assert.equal(sameRewriteScope(scope, rewriteSelection([], "", [], offsets)), false);
});

test("aligns unchanged words, moves, pasted duplicates, spelling changes, pauses, and pending infill", () => {
  assert.equal(transcriptText(words), "Hi, I am\nI Sam.");
  assert.deepEqual(transcriptParts(words, "Sam!\r\nI am\nI Hi hi new"), [
    { text: "Sam!", source: 14 }, { newline: true },
    { text: "I", source: 11 }, { text: "am", source: 12 }, { newline: true },
    { text: "I", source: 13 }, { text: "Hi", source: 10 }, { text: "hi", source: 10 },
    { text: "new", source: undefined },
  ]);
});

test("maps the planner selection through the current draft without infill or deleted words", () => {
  const text = "Sam. Hi, new";
  assert.deepEqual(plannerScope(words, text, words, { start: 1, end: 9 }), {
    visible: [14, 10], selected: [14, 10], span: { start: 1, end: 9 },
  });
  assert.deepEqual(plannerScope(words, text, words, { start: 9, end: 12 }), {
    visible: [14, 10], selected: [], span: { start: 9, end: 12 },
  });
  assert.deepEqual(plannerScope(words, text, words, null), {
    visible: [14, 10], selected: null,
  });
});

test("a selected draft copy does not remove the unselected copy of the same audio", () => {
  const source = [words[0]];
  const text = "Hi, Hi,";
  const span = { start: 4, end: 7 };
  const scope = plannerScope(source, text, source, span);
  assert.deepEqual(scope.selected, [10]);
  const suggestions = [{ decision: "pending", cut: { start: 0, end: 0.5 } }];
  const [review] = inlineReviews(source, text, suggestions, source, () => scope.span);
  assert.deepEqual(review, { index: 0, start: 4, ranges: [span], draftOnly: true });
  assert.deepEqual(keptAfterCut(source, text, review.ranges, source), [{ text: "Hi,", source: 10 }]);
  assert.deepEqual(inlineReviews(source, text, suggestions, source, () => ({ start: 4, end: 4 })), []);
});

test("locates a pending cut in moved text without deleting line breaks or matching the wrong repeat", () => {
  const suggestions = [{ decision: "pending", cut: { start: 3, end: 4 }, reason: "Remove repeat" }];
  assert.deepEqual(suggestionEdits(words, "Hi I am\nI\nSam", suggestions), [
    { index: 0, title: "Remove repeat", ranges: [{ start: 8, end: 9 }] },
  ]);
});

test("keeps aligned punctuation with its spoken word when other text is edited", () => {
  const words = [
    { text: "Go 😊", paragraph: 0, source: 0 },
    { text: "---\nnow\n...", paragraph: 1, source: 1 },
  ];
  assert.deepEqual(transcriptParts(words, transcriptText(words) + "\nAgain"), [
    { text: "Go 😊", source: 0 }, { newline: true },
    { text: "---\nnow\n...", source: 1 }, { newline: true }, { text: "Again", source: undefined },
  ]);
});

test("removing punctuation attached to an aligned word keeps its audio source", () => {
  const words = [
    { text: "Go —", source: 0 },
    { text: "---\nnow", source: 1 },
    { text: "again 😊", source: 2 },
  ];
  assert.deepEqual(transcriptParts(words, "Go now again"), [
    { text: "Go", source: 0 }, { text: "now", source: 1 }, { text: "again", source: 2 },
  ]);
});

test("an earlier repeated word cannot claim the next word's leading punctuation", () => {
  const words = [
    { text: "go", source: 0, paragraph: 0 },
    { text: "---\nnow", source: 1, paragraph: 1 },
    { text: "go\n---", source: 2, paragraph: 1 },
  ];
  assert.deepEqual(transcriptParts(words, transcriptText(words)), [
    { text: "go", source: 0 }, { newline: true }, { text: "---\nnow", source: 1 },
    { text: "go\n---", source: 2 },
  ]);
});

test("deleting the first take keeps the exact remaining take's audio", () => {
  const words = [
    { text: "Go", source: 0 },
    { text: "go —", source: 1 },
  ];
  assert.deepEqual(transcriptParts(words, "go —"), [{ text: "go —", source: 1 }]);
  assert.deepEqual(transcriptParts(words, "go — go —"), [
    { text: "go —", source: 0 }, { text: "go —", source: 1 },
  ]);
});

test("same-line punctuation cannot be grouped across a recorded paragraph gap", () => {
  const words = [
    { text: "Go —", paragraph: 0, source: 0 },
    { text: "now", paragraph: 1, source: 1 },
    { text: "—\nnow", paragraph: 2, source: 2 },
  ];
  assert.deepEqual(transcriptParts(words, transcriptText(words) + " again"), [
    { text: "Go —", source: 0 }, { newline: true },
    { text: "now", source: 1 }, { newline: true },
    { text: "—\nnow", source: 2 }, { text: "again", source: undefined },
  ]);
});

test("matching neighbors identify the surviving take even when its spelling changes", () => {
  const words = ["Go", "first", "second", "go —", "now"].map((text, source) => ({ text, source }));
  assert.deepEqual(transcriptParts(words, "Go now"), [
    { text: "Go", source: 3 }, { text: "now", source: 4 },
  ]);
});

test("deleting an adjacent retake keeps the unchanged first take's audio", () => {
  const words = ["Go", "go —", "now"].map((text, source) => ({ text, source }));
  assert.deepEqual(transcriptParts(words, "Go now"), [
    { text: "Go", source: 0 }, { text: "now", source: 2 },
  ]);
  assert.deepEqual(transcriptParts(words, "go now"), [
    { text: "go", source: 0 }, { text: "now", source: 2 },
  ]);
});

test("an intact multiline word keeps its punctuation despite a shorter same-line match", () => {
  const words = [
    { text: "Go —", paragraph: 0, source: 0 },
    { text: "before", paragraph: 0, source: 1 },
    { text: "—\nGo —", paragraph: 2, source: 2 },
    { text: "after", paragraph: 2, source: 3 },
  ];
  assert.deepEqual(transcriptParts(words, transcriptText(words) + " again"), [
    { text: "Go —", source: 0 }, { text: "before", source: 1 }, { newline: true },
    { text: "—\nGo —", source: 2 }, { text: "after", source: 3 },
    { text: "again", source: undefined },
  ]);
});

test("a rejected multiline match cannot displace an intact word across a paragraph", () => {
  const words = ["Stop —", "Go —", "now", "—\nGo —", "—\nnow"]
    .map((text, source) => ({ text, source, paragraph: source }));
  assert.deepEqual(transcriptParts(words, transcriptText(words.slice(0, 3))), [
    { text: "Stop —", source: 0 }, { newline: true }, { text: "Go —", source: 1 },
    { newline: true }, { text: "now", source: 2 },
  ]);
});

test("keeps the audio of the second take after applying a suggested retake cut", () => {
  const words = ["I", "started", "I", "started", "again"].map((text, source) => ({
    text, source, start: source, end: source + 0.5, paragraph: 0,
  }));
  const text = transcriptText(words);
  const [{ ranges }] = suggestionEdits(words, text, [{ decision: "pending", cut: { start: 0, end: 2 } }]);
  const edited = text.slice(ranges[0].end);
  const kept = keptAfterCut(words, text, ranges);
  assert.deepEqual(transcriptParts(words, edited, kept).map((word) => word.source), [2, 3, 4]);
  assert.deepEqual(transcriptParts(words.slice(2), "I started again\nagain", kept).filter((part) => !part.newline)
    .map((word) => word.source), [2, 3, 4, 4]);
});

test("the same text needs saving when a retyped cut word now has pending audio", () => {
  const text = transcriptText(words);
  const [{ ranges }] = suggestionEdits(words, text, [{ decision: "pending", cut: { start: 0, end: 0.5 } }]);
  const reference = keptAfterCut(words, text, ranges);
  assert.equal(transcriptChanged({ text, reference: undefined }, text, reference), true);
  assert.equal(transcriptChanged({ text, reference }, text, reference), false);
  assert.equal(transcriptParts(words.slice(1), text, reference)[0].source, undefined);
});

test("playhead sync in the source preview skips accepted cuts without reading the stale render", () => {
  const applied = { words, text: transcriptText(words) };
  const session = { editWords: words.slice(1), removed: [true, false, false, false, false] };
  const draft = "Sam. I am\nI";
  assert.equal(playheadEditorOffset(session, applied, draft, session.editWords, 2), draft.indexOf("am\n"));
});

test("playhead sync follows the visible caret after a cut at the transcript boundary", () => {
  const applied = { words, text: transcriptText(words) };
  const editWords = words.slice(1, -1);
  const session = { editWords, removed: [true, false, false, false, true] };
  const draft = transcriptText(editWords);
  assert.equal(playheadEditorOffset(session, applied, draft, undefined, 0), 0);
  assert.equal(playheadEditorOffset(session, applied, draft, undefined, 4), draft.lastIndexOf("I"));
});

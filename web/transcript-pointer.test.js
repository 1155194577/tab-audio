import assert from "node:assert/strict";
import test from "node:test";
import { wordHit, wordRect } from "./transcript-pointer.js";

test("caret affinity and drag distance use the spoken fragment even over punctuation", () => {
  const spoken = { left: 460, right: 530, top: 770, bottom: 800 };
  const punctuation = { left: 100, right: 140, top: 808, bottom: 838 };
  const word = {
    querySelector: () => ({ getClientRects: () => [spoken] }),
    getClientRects: () => [punctuation, spoken],
  };
  const rect = wordRect(word);
  assert.deepEqual(wordHit(rect, 477, 786), { after: false, distance: 0 });
  assert.deepEqual(wordHit(rect, 510, 786), { after: true, distance: 0 });
  assert.deepEqual(wordHit(rect, 130, 820), { after: false, distance: Math.hypot(330, 20) });
  assert.deepEqual(wordHit(rect, 450, 786), { after: false, distance: 10 });
});

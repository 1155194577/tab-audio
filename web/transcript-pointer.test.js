import assert from "node:assert/strict";
import test from "node:test";
import { wordHit } from "./transcript-pointer.js";

test("a multiline word uses the clicked fragment to choose caret affinity", () => {
  const rects = [
    { left: 460, right: 530, top: 770, bottom: 800 },
    { left: 100, right: 140, top: 808, bottom: 838 },
  ];
  assert.deepEqual(wordHit(rects, 477, 786), { after: false, distance: 0 });
  assert.deepEqual(wordHit(rects, 510, 786), { after: true, distance: 0 });
  assert.deepEqual(wordHit(rects, 105, 820), { after: false, distance: 0 });
  assert.deepEqual(wordHit(rects, 450, 786), { after: false, distance: 10 });
});

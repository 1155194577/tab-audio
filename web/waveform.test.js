import assert from "node:assert/strict";
import test from "node:test";
import { waveformSeekHandlers } from "./waveform.js";

function setup() {
  const seeks = [];
  const currentTarget = {
    setPointerCapture: (id) => { currentTarget.captured = id; },
    getBoundingClientRect: () => ({ left: 100, width: 200 }),
  };
  const pointer = (clientX, properties) => ({
    currentTarget, clientX, pointerId: 1, isPrimary: true, button: 0, ...properties,
  });
  return { seeks, pointer, ...waveformSeekHandlers({ current: null }, 20, (time) => seeks.push(time)) };
}

test("waveform drag seeks during movement and clamps a release outside the waveform", () => {
  const { onPointerDown, onPointerMove, onPointerUp, seeks, pointer } = setup();
  onPointerMove(pointer(150));
  const start = pointer(100);
  onPointerDown(start);
  assert.equal(start.currentTarget.captured, 1);
  onPointerMove(pointer(200, { pointerId: 2 }));
  onPointerMove(pointer(150));
  onPointerMove(pointer(90));
  onPointerUp(pointer(310));
  onPointerMove(pointer(150));
  assert.deepEqual(seeks, [5, 0, 20]);
});

test("waveform cancellation stops seeking until a new gesture starts", () => {
  const { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, seeks, pointer } = setup();
  onPointerDown(pointer(100));
  onPointerCancel(pointer(150));
  onPointerMove(pointer(200));
  onPointerUp(pointer(200));
  assert.deepEqual(seeks, []);
});

test("waveform seeks on a tap but ignores secondary pointers and buttons", () => {
  const { onPointerDown, onPointerUp, seeks, pointer } = setup();
  onPointerDown(pointer(200, { isPrimary: false }));
  onPointerUp(pointer(200, { isPrimary: false }));
  onPointerDown(pointer(200, { button: 2 }));
  onPointerUp(pointer(200, { button: 2 }));
  onPointerDown(pointer(200));
  onPointerUp(pointer(200));
  assert.deepEqual(seeks, [10]);
});

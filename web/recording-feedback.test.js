import assert from "node:assert/strict";
import test from "node:test";
import { recordVoice } from "../src/input_web.js";

function microphone(t) {
  const stream = { getTracks: () => [{ stop: () => calls.push("release microphone") }] };
  const calls = [];
  let recorder;
  let amplitude = 0;
  let now = 2500;
  class Recorder extends EventTarget {
    state = "inactive";
    constructor(input) {
      super();
      assert.equal(input, stream);
      recorder = this;
    }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => this.dispatchEvent(new Event("stop")));
    }
  }
  const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const devices = { getUserMedia: async () => stream };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: devices } });
  t.after(() => Object.defineProperty(globalThis, "navigator", navigator));
  t.mock.method(performance, "now", () => now);
  globalThis.window = { MediaRecorder: Recorder };
  globalThis.MediaRecorder = Recorder;
  globalThis.AudioContext = class {
    state = "running";
    createMediaStreamSource(input) {
      assert.equal(input, stream);
      return {
        connect: (node) => assert.equal(node.fftSize, 4),
        disconnect: () => calls.push("disconnect source"),
      };
    }
    createAnalyser() {
      return {
        fftSize: 4,
        getFloatTimeDomainData: (samples) => samples.fill(amplitude),
        disconnect: () => calls.push("disconnect analyser"),
      };
    }
    async resume() {}
    async close() { calls.push("close context"); }
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.MediaRecorder;
    delete globalThis.AudioContext;
  });
  return {
    calls, devices,
    advance: (ms) => { now += ms; },
    setAmplitude: (value) => { amplitude = value; },
    recorder: () => recorder,
  };
}

const released = ["disconnect source", "disconnect analyser", "close context", "release microphone"];

test("recording feedback follows elapsed time and samples the same microphone as the recorder", async (t) => {
  const mic = microphone(t);
  const recording = await recordVoice();
  assert.deepEqual(recording.feedback(), { elapsed: 0, level: 0 });
  mic.advance(59000);
  mic.setAmplitude(0.125);
  assert.deepEqual(recording.feedback(), { elapsed: 59000, level: 0.5 });
  mic.setAmplitude(0.5);
  assert.equal(recording.feedback().level, 1);
  recording.cancel();
  await Promise.resolve();
  assert.equal(recording.feedback(), null);
  assert.deepEqual(mic.calls, released);
});

test("stopping an empty take still releases the monitor and microphone", async (t) => {
  const mic = microphone(t);
  const recording = await recordVoice();
  const pending = recording.stop();
  assert.equal(recording.feedback(), null);
  await assert.rejects(pending, /No audio was recorded/);
  assert.deepEqual(mic.calls, released);
});

test("a recorder error clears live feedback and is preserved on finish", async (t) => {
  const mic = microphone(t);
  const recording = await recordVoice();
  const error = new Error("Microphone disconnected");
  mic.recorder().state = "inactive";
  mic.recorder().dispatchEvent(Object.assign(new Event("error"), { error }));
  assert.equal(recording.ended, true);
  assert.equal(recording.feedback(), null);
  await assert.rejects(recording.stop(), error);
  assert.deepEqual(mic.calls, released);
});

test("a monitor setup failure leaves recording and its timer available", async (t) => {
  const mic = microphone(t);
  globalThis.AudioContext.prototype.createAnalyser = () => { throw new Error("No analyser"); };
  const recording = await recordVoice();
  assert.deepEqual(recording.feedback(), { elapsed: 0, level: 0 });
  assert.deepEqual(mic.calls, ["disconnect source", "close context"]);
  recording.cancel();
  await Promise.resolve();
  assert.deepEqual(mic.calls, ["disconnect source", "close context", "release microphone"]);
});

test("permission denial does not start a recording or monitor", async (t) => {
  const mic = microphone(t);
  const error = new Error("Permission denied");
  mic.devices.getUserMedia = async () => { throw error; };
  await assert.rejects(recordVoice(), error);
  assert.equal(mic.recorder(), undefined);
  assert.deepEqual(mic.calls, []);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { CanvasSource } from "mediabunny";
import { createBuiltinMesh, parseGlb, render3DSceneFrame } from "./video-editor-3d.js";
import { encodeCanvasClip } from "./video-editor-creative-encode.js";
import {
  CREATIVE_TOOL_DESCRIPTIONS, CREATIVE_TOOL_NAMES, CREATIVE_TOOL_SCHEMAS, executeCreativeTool, getCreativeModel,
  listCreativeModels, rememberCreativeModel,
} from "./video-editor-creative-tools.js";
import {
  BUILTIN_CUSTOM_EFFECTS, compileEffectRenderer, deleteCustomEffect, exportCustomEffectsJson, getCustomEffect,
  importCustomEffectsJson, listCustomEffects, renderCustomEffectFrame, resolveEffectParams, saveCustomEffect,
} from "./video-editor-custom-effects.js";
import { haversineKm, projectMapPoint, renderAnimatedMapFrame, WORLD_CITIES } from "./video-editor-maps.js";

function instrumentCanvas() {
  const calls = [];
  const ctx = { calls, measureText: text => ({ width: text.length * 8 }) };
  for (const name of ["save", "restore", "clearRect", "fillRect", "strokeRect", "fillText", "strokeText", "beginPath",
    "closePath", "moveTo", "lineTo", "arc", "fill", "stroke"]) {
    ctx[name] = (...args) => calls.push({ name, args, fill: ctx.fillStyle, stroke: ctx.strokeStyle });
  }
  for (const name of ["createLinearGradient", "createRadialGradient"]) {
    ctx[name] = (...args) => {
      calls.push({ name, args });
      return { addColorStop: (...stop) => calls.push({ name: "colorStop", args: stop }) };
    };
  }
  return ctx;
}

function installGlobal(t, key, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
}

function effect(overrides = {}) {
  return { id: "test-effect", name: "Test effect", description: "", category: "sticker",
    code: 'ctx.fillStyle = api.params.color; ctx.fillRect(0, 0, api.params.size, api.height);',
    params: [
      { key: "color", label: "Color", type: "color", default: "#114477" },
      { key: "size", label: "Width", type: "number", default: 12, min: 1, max: 35, step: 0.5 },
      { key: "visible", label: "Visible", type: "boolean", default: true },
      { key: "shape", label: "Shape", type: "select", default: "square", options: ["square", "circle"] },
      { key: "text", label: "Text", type: "text", default: "Hello" },
    ], ...overrides };
}

const frame = { width: 640, height: 360, duration: 2, time: 0.5 };

test("custom effects persist, preserve creation dates and round trip without changing starters", t => {
  const storage = new Map();
  installGlobal(t, "localStorage", {
    getItem: key => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
  });
  assert.equal(listCustomEffects().length, 5);
  assert.deepEqual(importCustomEffectsJson("[]"), []);
  assert.equal(getCustomEffect("unknown"), undefined);
  assert.equal(deleteCustomEffect("unknown"), false);
  assert.equal(deleteCustomEffect("liquid-chrome-text"), false);
  assert.throws(() => saveCustomEffect(effect({ id: "liquid-chrome-text" })), /Built-in/);
  const saved = saveCustomEffect(effect({ id: undefined, createdAt: "2025-12-10T00:00:00.000Z" }));
  assert.match(saved.id, /^[\da-f-]{36}$/);
  const stored = JSON.parse(storage.get("tab-audio:custom-effects:v1"))[0];
  assert.deepEqual(stored, saved);
  const updated = saveCustomEffect({ ...saved, name: "Updated", createdAt: "should not change" });
  assert.equal(updated.createdAt, saved.createdAt);
  assert.equal(getCustomEffect(saved.id).name, "Updated");
  const exported = exportCustomEffectsJson();
  assert.throws(() => importCustomEffectsJson(JSON.stringify([effect(), {}])), /Invalid custom effect/);
  assert.equal(getCustomEffect("test-effect"), undefined);
  assert.throws(() => importCustomEffectsJson("{}"), /array/);
  assert.equal(deleteCustomEffect(saved.id), true);
  assert.equal(getCustomEffect(saved.id), undefined);
  assert.deepEqual(importCustomEffectsJson(exported), [updated]);
  assert.equal(deleteCustomEffect(saved.id), true);
});

test("importing an invalid effect leaves the whole library unchanged", t => {
  let stored = "[]";
  let writes = 0;
  installGlobal(t, "localStorage", {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; writes++; },
  });
  const saved = saveCustomEffect(effect());
  const invalid = effect({ ...saved, name: "Invalid replacement", code: "notValid();" });
  const valid = effect({ id: "other-effect" });
  assert.throws(() => importCustomEffectsJson(JSON.stringify([valid, invalid])), /Cannot import effect "Invalid replacement":/);
  assert.equal(writes, 1);
  assert.deepEqual(getCustomEffect(saved.id), saved);
  assert.equal(getCustomEffect(valid.id), undefined);
});

test("the in-memory library works when localStorage is unavailable", t => {
  installGlobal(t, "localStorage", undefined);
  const saved = saveCustomEffect(effect());
  assert.deepEqual(getCustomEffect(saved.id), saved);
  assert.equal(deleteCustomEffect(saved.id), true);
  assert.equal(getCustomEffect(saved.id), undefined);
});

test("storage write failures are reported without changing the library", t => {
  let stored = "[]";
  let blocked = false;
  installGlobal(t, "localStorage", {
    getItem: () => stored,
    setItem(_key, value) {
      if (blocked) throw new Error("storage quota");
      stored = value;
    },
  });
  const saved = saveCustomEffect(effect());
  blocked = true;
  assert.throws(() => saveCustomEffect({ ...saved, name: "Failed update" }), /storage quota/);
  assert.throws(() => deleteCustomEffect(saved.id), /storage quota/);
  assert.deepEqual(getCustomEffect(saved.id), saved);
  assert.deepEqual(JSON.parse(stored), [saved]);
});

test("custom effect parameters use typed defaults, bounds and options", () => {
  assert.deepEqual(resolveEffectParams(effect(), { size: 110, visible: false, color: 3, shape: "invalid", text: "" }), {
    color: "#114477", size: 35, visible: false, shape: "square", text: "",
  });
  assert.deepEqual(resolveEffectParams(effect({ params: [] }), { unknown: true }), {});
  assert.throws(() => saveCustomEffect(effect({ params: [{ key: "x", label: "X", type: "number", default: "wrong" }] })), /numeric default/);
});

test("effect render bodies draw frames with timing, math, easing and resolved parameters", () => {
  const custom = effect({ code: `
    const t = easeInOutQuad(api.progress);
    const alpha = smoothstep(0, 1, clamp(easeOutElastic(t) + hash2d(0, 0), 0, 1));
    ctx.globalAlpha = lerp(0, 1, easeOutCubic(alpha));
    ctx.fillStyle = select(api.params.visible, api.params.color, "#000000");
    ctx.fillRect(10 + 2 * 3, api.time, api.params.size, api.height);
  ` });
  const { render, error } = compileEffectRenderer(custom.code);
  assert.equal(error, null);
  const ctx = instrumentCanvas();
  renderCustomEffectFrame(ctx, custom, { ...frame, params: { size: 20 }, renderer: render });
  assert.deepEqual(ctx.calls.map(call => call.name), ["save", "fillRect", "restore"]);
  assert.deepEqual(ctx.calls[1].args, [16, 0.5, 20, 360]);
  assert.equal(ctx.calls[1].fill, "#114477");
  assert.ok(ctx.globalAlpha >= 0 && ctx.globalAlpha <= 1);
  for (const preset of BUILTIN_CUSTOM_EFFECTS) {
    const ctx = instrumentCanvas();
    renderCustomEffectFrame(ctx, preset, frame);
    assert.ok(ctx.calls.some(call => ["fillRect", "fillText"].includes(call.name)), preset.id);
  }
});

test("effect bodies cannot resolve browser globals, access canvas internals or execute arbitrary JavaScript", () => {
  for (const source of ["", "// no drawing", "ctx.fillRect(", "ctx.canvas.width = 1;", "while (true) {}",
    "ctx.fillStyle = globalThis.location;", 'ctx.constructor("return document");', "ctx.fillStyle = api.params.constructor.name;"]) {
    const { render, error } = compileEffectRenderer(source);
    assert.equal(render, null, source);
    assert.ok(error, source);
  }
  const ctx = instrumentCanvas();
  assert.throws(() => renderCustomEffectFrame(ctx, effect({ code: "ctx.fillRect(1 / 0, 0, 1, 1);" }), frame), /finite numbers/);
  assert.deepEqual(ctx.calls.map(call => call.name), ["save", "restore"]);
});

function triangleGlb(edit = () => {}) {
  const json = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: 78 }],
    bufferViews: [{ buffer: 0, byteLength: 72, byteStride: 24 }, { buffer: 0, byteOffset: 72, byteLength: 6 }],
    accessors: [
      { bufferView: 0, count: 3, componentType: 5126, type: "VEC3" },
      { bufferView: 0, byteOffset: 12, count: 3, componentType: 5126, type: "VEC3" },
      { bufferView: 1, count: 3, componentType: 5123, type: "SCALAR" },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.2, 0.4, 0.6, 0.5] } }],
    nodes: [{ translation: [5, 10, 0], children: [1, 2] },
      { mesh: 0, rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: [2, 1, 1] },
      { mesh: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 0, 0, 1] }],
    scenes: [{ nodes: [0] }, { nodes: [] }],
    scene: 0,
  };
  edit(json);
  const data = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(data.length / 4) * 4;
  const binLength = 80;
  const buffer = new ArrayBuffer(28 + jsonLength + binLength);
  const view = new DataView(buffer);
  [0x46546c67, 2, buffer.byteLength, jsonLength, 0x4e4f534a].forEach((value, i) => view.setUint32(i * 4, value, true));
  const chunk = new Uint8Array(buffer, 20, jsonLength);
  chunk.fill(32);
  chunk.set(data);
  view.setUint32(20 + jsonLength, binLength, true);
  view.setUint32(24 + jsonLength, 0x004e4942, true);
  const bin = new DataView(buffer, 28 + jsonLength);
  [[0, 0, 0], [1, 0, 0], [0, 1, 0]].forEach((position, index) => {
    [...position, 0, 0, 1].forEach((value, channel) => bin.setFloat32(index * 24 + channel * 4, value, true));
    bin.setUint16(72 + 2 * index, index, true);
  });
  return buffer;
}

test("GLB parsing loads indexed, interleaved geometry, scene transforms, normals and materials", () => {
  const mesh = parseGlb(triangleGlb());
  assert.equal(mesh.vertices.length, 6);
  assert.deepEqual(mesh.triangles, [
    { indices: [0, 1, 2], color: [0.2, 0.4, 0.6, 0.5] },
    { indices: [3, 4, 5], color: [0.2, 0.4, 0.6, 0.5] },
  ]);
  assert.deepEqual(mesh.normals, Array.from({ length: 6 }, () => [0, 0, 1]));
  const radius = Math.max(...mesh.vertices.map(vertex => Math.hypot(...vertex)));
  assert.ok(Math.abs(radius - 1) < 1e-12);
  for (const axis of [0, 1, 2]) {
    const coordinates = mesh.vertices.map(vertex => vertex[axis]);
    assert.ok(Math.abs(Math.max(...coordinates) + Math.min(...coordinates)) < 1e-12);
  }
  assert.ok(Math.abs(mesh.vertices[1][0] - mesh.vertices[0][0]) < 1e-12);
  assert.ok(mesh.vertices[1][1] > mesh.vertices[0][1]);
  assert.ok(mesh.vertices[3][0] > mesh.vertices[0][0]);
  assert.equal(parseGlb(triangleGlb(json => delete json.meshes[0].primitives[0].indices)).triangles.length, 2);
});

test("GLB parsing rejects corrupt chunks, accessors, cyclic nodes and empty scenes", () => {
  assert.throws(() => parseGlb(new ArrayBuffer(12)), /binary glTF/);
  const version = triangleGlb();
  new DataView(version).setUint32(4, 1, true);
  assert.throws(() => parseGlb(version), /glTF 2.0/);
  const missingBin = triangleGlb().slice(0, -88);
  new DataView(missingBin).setUint32(8, missingBin.byteLength, true);
  assert.throws(() => parseGlb(missingBin), /JSON and BIN/);
  assert.throws(() => parseGlb(triangleGlb(json => { json.accessors[0].count = 4; })), /buffer range/);
  assert.throws(() => parseGlb(triangleGlb(json => { json.nodes[1].children = [0]; })), /cycle/);
  assert.throws(() => parseGlb(triangleGlb(json => { json.scene = 1; })), /no triangles/);
});

test("all procedural meshes render animated, lit, projected geometry and scene backgrounds", () => {
  const fill = ctx => ctx.calls.filter(call => call.name === "fill");
  const kinds = ["bottle", "cube", "torus", "phone", "globe"];
  const backgrounds = ["solid", "gradient", "grid", "transparent", undefined];
  kinds.forEach((kind, i) => {
    const mesh = createBuiltinMesh(kind);
    assert.ok(mesh.triangles.length >= 12);
    const ctx = instrumentCanvas();
    const scene = { mesh, background: backgrounds[i], tint: "#c8706a", turntableSpin: 0.25, zoom: 1.2 };
    render3DSceneFrame(ctx, scene, frame);
    assert.equal(ctx.calls[0].name, "save");
    assert.equal(ctx.calls[1].name, "clearRect");
    assert.equal(ctx.calls.at(-1).name, "restore");
    assert.ok(fill(ctx).every(call => /^rgba\(\d+,\d+,\d+,1\)$/.test(call.fill)));
    assert.ok(new Set(fill(ctx).map(call => call.fill)).size > 1);
    assert.equal(ctx.calls.some(call => call.name === "fillRect"), scene.background !== "transparent");
    if (scene.background === "grid") assert.ok(ctx.calls.some(call => call.name === "stroke"));
    const next = instrumentCanvas();
    render3DSceneFrame(next, scene, { ...frame, time: 1.7 });
    assert.notDeepEqual(ctx.calls.filter(call => call.name === "lineTo"), next.calls.filter(call => call.name === "lineTo"));
  });
  assert.throws(() => createBuiltinMesh("unknown"), /Unknown/);
  assert.throws(() => render3DSceneFrame(instrumentCanvas(), {}, frame), /mesh is required/);
});

test("animated maps project coordinates and calculate geographic distances including date-line crossings", () => {
  assert.ok(WORLD_CITIES.length >= 30);
  const city = name => WORLD_CITIES.find(city => city.name === name);
  assert.deepEqual(projectMapPoint({ lat: 0, lon: 0 }, { width: 720, height: 360 }), { x: 360, y: 180 });
  assert.deepEqual(projectMapPoint({ lat: 45, lon: -90 }, { width: 720, height: 360 }), { x: 180, y: 90 });
  assert.deepEqual(projectMapPoint(city("Tokyo"), { ...frame, centerLat: city("Tokyo").lat, centerLon: city("Tokyo").lon, zoom: 2 }),
    { x: 320, y: 180 });
  assert.ok(Math.abs(haversineKm(city("London"), city("New York")) - 5570) < 15);
  assert.equal(haversineKm(city("London"), city("London")), 0);
  assert.ok(Math.abs(haversineKm({ lat: 0, lon: 179 }, { lat: 0, lon: -179 }) - 222.4) < 0.1);
});

test("animated maps draw routes gradually and drop labeled pins in every style", () => {
  const water = new Set();
  const labels = ctx => ctx.calls.filter(call => call.name === "fillText").map(call => call.args[0]);
  for (const style of ["paper", "dark", "minimal", "blueprint"]) {
    const config = { style, waypoints: ["New York", "London", { name: "Custom stop", lat: 55, lon: 12 }], title: "A trip", showDistance: true };
    const states = [0, 0.8, 2].map(time => {
      const ctx = instrumentCanvas();
      renderAnimatedMapFrame(ctx, config, { ...frame, time });
      return ctx;
    });
    water.add(states[0].calls[1].fill);
    assert.equal(states[0].calls.some(call => call.name === "arc"), true);
    assert.ok(!labels(states[0]).includes("London"));
    assert.ok(labels(states[1]).includes("New York"));
    assert.ok(!labels(states[1]).includes("Custom stop"));
    assert.ok(states[2].calls.filter(call => call.name === "lineTo").length > states[1].calls.filter(call => call.name === "lineTo").length);
    assert.deepEqual(labels(states[2]).slice(0, 4), ["New York", "London", "Custom stop", "A trip"]);
    assert.match(labels(states[2]).at(-1), /km$/);
  }
  assert.equal(water.size, 4);
});

test("animated maps follow the route, handle empty or invalid stops and keep short date-line hops short", () => {
  const config = { waypoints: [{ name: "East", lat: 0, lon: 179 }, { name: "West", lat: 0, lon: -179 }] };
  const mapFrame = { width: 720, height: 360, time: 1 };
  const full = instrumentCanvas();
  const follow = instrumentCanvas();
  renderAnimatedMapFrame(full, config, mapFrame);
  renderAnimatedMapFrame(follow, { ...config, cameraFollow: true }, mapFrame);
  const routeLines = ctx => {
    const stop = ctx.calls.findIndex(call => call.name === "stroke" && call.stroke === "#a2302b");
    const start = ctx.calls.slice(0, stop).findLastIndex(call => call.name === "beginPath");
    return ctx.calls.slice(start + 1, stop);
  };
  assert.equal(routeLines(full).filter(call => call.name === "moveTo").length, 2);
  const coords = routeLines(follow).map(call => call.args[0]);
  assert.ok(Math.max(...coords) - Math.min(...coords) < 15);
  assert.ok(coords.some(x => x >= 350 && x <= 370));
  const empty = instrumentCanvas();
  renderAnimatedMapFrame(empty, { waypoints: ["Not a city", { lat: 91, lon: 0 }] }, frame);
  assert.ok(!empty.calls.some(call => call.name === "arc" || call.name === "fillText"));
  assert.throws(() => renderAnimatedMapFrame(empty, {}, { ...frame, height: 0 }), /Positive map frame dimensions/);
});

test("MP4 encoding samples the animation endpoint without changing video frame timestamps", async t => {
  class Canvas {
    width = 320;
    height = 180;
  }
  installGlobal(t, "OffscreenCanvas", Canvas);
  installGlobal(t, "VideoEncoder", { isConfigSupported: async () => ({ supported: true }) });
  const add = t.mock.method(CanvasSource.prototype, "add", async () => {});
  const painted = [];
  const fps = 12;
  const seconds = 0.5;
  const options = { canvas: new Canvas(), fps, paint: time => painted.push(time) };
  const file = await encodeCanvasClip({ ...options, seconds });
  assert.equal(file.type, "video/mp4");
  assert.deepEqual(painted, Array.from({ length: 6 }, (_, frame) => (frame / 5) * seconds));
  assert.equal(painted.at(-1), 0.5);
  assert.deepEqual(add.mock.calls.map(call => call.arguments[0]), Array.from({ length: 6 }, (_, frame) => frame / fps));

  painted.length = 0;
  await encodeCanvasClip({ ...options, seconds: 0.02 });
  assert.deepEqual(painted, [0]);
});

test("clip encoding falls back to a correctly named WebM file and closes its capture track", async t => {
  let stopped = 0;
  const canvas = { width: 640, height: 360, captureStream: () => ({ getTracks: () => [{ stop: () => stopped++ }] }) };
  class Recorder {
    static isTypeSupported(type) { return type === "video/webm;codecs=vp8"; }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.ondataavailable({ data: new Blob(["webm"]) });
      this.onstop();
    }
  }
  installGlobal(t, "MediaRecorder", Recorder);
  const painted = [];
  const progress = [];
  const options = { canvas, fps: 30, seconds: 0.02, paint: time => painted.push(time), onProgress: p => progress.push(p), name: "Test.mp4" };
  const file = await encodeCanvasClip(options);
  assert.equal(file.name, "Test.webm");
  assert.equal(file.type, "video/webm");
  assert.equal(file.size, 4);
  assert.equal(stopped, 1);
  assert.deepEqual(painted, [0]);
  assert.deepEqual(progress, [0, 1]);
  const controller = new AbortController();
  await assert.rejects(encodeCanvasClip({ ...options, signal: controller.signal, onProgress: () => controller.abort() }), { name: "AbortError" });
  assert.equal(stopped, 2);
});

test("clip encoding reports invalid options, missing codecs and preflight cancellation", async () => {
  const options = { canvas: { width: 320, height: 180 }, fps: 30, seconds: 1, paint: () => {} };
  await assert.rejects(encodeCanvasClip({ ...options, seconds: 0 }), /positive frame rate and duration/);
  await assert.rejects(encodeCanvasClip(options), /cannot record MP4 or WebM/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(encodeCanvasClip({ ...options, signal: controller.signal }), { name: "AbortError" });
});

test("creative agent schemas expose five tools and enforce compile-before-save for Canvas programs", async t => {
  assert.deepEqual(CREATIVE_TOOL_NAMES, Object.keys(CREATIVE_TOOL_SCHEMAS));
  assert.deepEqual(CREATIVE_TOOL_NAMES, [
    "list_custom_effects", "create_custom_effect", "render_custom_effect", "add_3d_model_clip", "add_animated_map_clip",
  ]);
  assert.match(CREATIVE_TOOL_DESCRIPTIONS.create_custom_effect, /api\.params\.KEY/);
  assert.match(CREATIVE_TOOL_DESCRIPTIONS.create_custom_effect, /No loops/);
  const original = await executeCreativeTool("list_custom_effects", {});
  assert.equal(original.length, 5);
  assert.ok(!Object.hasOwn(original[0], "code"));
  await assert.rejects(executeCreativeTool("create_custom_effect", { name: "Invalid", category: "shader", code: "window.fetch();" }), /Expected/);
  assert.deepEqual(await executeCreativeTool("list_custom_effects", {}), original);
  const code = "ctx.fillRect(api.progress * api.width, 10, 12, 14);";
  const saved = await executeCreativeTool("create_custom_effect", { name: "Agent Motion", category: "motion", code });
  t.after(() => deleteCustomEffect(saved.id));
  assert.equal(getCustomEffect(saved.id).code, code);
  const listed = await executeCreativeTool("list_custom_effects", {});
  assert.equal(listed.find(entry => entry.id === saved.id).name, "Agent Motion");
});

test("creative agent renders import the 2D program, built-in meshes, uploaded GLBs, and styled maps as files", async t => {
  const surfaces = [];
  installGlobal(t, "document", { createElement(tag) {
    assert.equal(tag, "canvas");
    const ctx = instrumentCanvas();
    const canvas = { getContext: () => ctx, captureStream: () => ({ getTracks: () => [{ stop() {} }] }) };
    surfaces.push({ canvas, ctx });
    return canvas;
  } });
  class Recorder {
    static isTypeSupported() { return true; }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.ondataavailable({ data: new Blob(["creative video bytes"]) });
      this.onstop();
    }
  }
  installGlobal(t, "MediaRecorder", Recorder);
  const glb = new File([triangleGlb()], "Product.glb");
  const id = rememberCreativeModel("project-a", glb);
  assert.deepEqual(listCreativeModels("project-a"), [{ id, name: "Product.glb", type: "model" }]);
  assert.deepEqual(listCreativeModels("project-b"), []);
  assert.equal(getCreativeModel("project-b", id), undefined);
  const received = new Set();
  const host = {
    getMediaBlob: async id => getCreativeModel("project-a", id),
    importMediaFile: async file => {
      assert.ok(file instanceof File);
      assert.equal(file.type, "video/webm");
      received.add(file.name);
      return { id: `media-${file.name}`, name: file.name, metadata: { duration: 0.51 } };
    },
  };
  const render = (name, args) => executeCreativeTool(name, { ...args, duration: 0.5, fps: 12 }, host);
  const results = await Promise.all([
    render("render_custom_effect", { effectId: "neon-glow-title", params: { text: "AI title" }, name: "Title" }),
    render("add_3d_model_clip", { kind: "cube", lighting: { key: 0 }, name: "Cube" }),
    render("add_3d_model_clip", { mediaId: id }),
    render("add_animated_map_clip", { title: "Route", routeColor: "#ff0012", lineWidth: 13,
      waypoints: [{ name: "Sydney" }, { name: "Custom point", lat: 21, lon: -157 }], style: "dark", cameraFollow: true }),
  ]);
  assert.deepEqual(results.map(result => result.name), ["Title.webm", "Cube.webm", "Product.webm", "Route.webm"]);
  assert.ok(results.every(result => result.mediaId === `media-${result.name}` && result.duration === 0.51));
  assert.equal(received.size, 4);
  assert.ok(surfaces.every(({ canvas }) => canvas.width === 1280 && canvas.height === 720));
  assert.ok(surfaces.some(({ ctx }) => ctx.calls.some(call => call.name === "fillText" && call.args[0] === "AI title")));
  assert.ok(surfaces.some(({ ctx }) => ctx.calls.some(call => call.name === "fill" && typeof call.fill === "string" && call.fill.startsWith("rgba("))));
  assert.ok(surfaces.some(({ ctx }) => ctx.calls.some(call => call.name === "stroke" && call.stroke === "#ff0012")));
});

test("creative render tools reject missing inputs, invalid waypoints, unavailable media, and cancelled jobs", async () => {
  const host = { importMediaFile: async () => assert.fail("Invalid input must not import a file") };
  await assert.rejects(executeCreativeTool("unknown", {}, host), /Unknown creative tool/);
  await assert.rejects(executeCreativeTool("render_custom_effect", { effectId: "missing" }, host), /Effect ID was not found/);
  await assert.rejects(executeCreativeTool("add_3d_model_clip", {}, host), /one built-in/);
  await assert.rejects(executeCreativeTool("add_3d_model_clip", { kind: "cube", mediaId: "both" }, host), /one built-in/);
  await assert.rejects(executeCreativeTool("add_3d_model_clip", { mediaId: "missing" }, host), /No readable \.glb/);
  await assert.rejects(executeCreativeTool("add_animated_map_clip", { waypoints: [] }, host), /1 and 32/);
  await assert.rejects(executeCreativeTool("add_animated_map_clip", { waypoints: [{ name: "Not a city" }] }, host), /Unknown city/);
  await assert.rejects(executeCreativeTool("add_animated_map_clip", { waypoints: [{ name: "Incomplete", lat: 7 }] }, host), /latitude and longitude/);
  await assert.rejects(executeCreativeTool("render_custom_effect", { effectId: "liquid-chrome-text", fps: 12.3 }, host), /whole frames/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(executeCreativeTool("render_custom_effect", {}, { ...host, signal: controller.signal }), { name: "AbortError" });
});

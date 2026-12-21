import { createBuiltinMesh, parseGlb, render3DSceneFrame } from "./video-editor-3d.js";
import { encodeCanvasClip } from "./video-editor-creative-encode.js";
import { compileEffectRenderer, getCustomEffect, listCustomEffects, renderCustomEffectFrame, saveCustomEffect } from "./video-editor-custom-effects.js";
import { renderAnimatedMapFrame, WORLD_CITIES } from "./video-editor-maps.js";

export const CREATIVE_EFFECT_SYNTAX = 'Write only the render body. Use const declarations, arithmetic (+ - * / %), double-quoted strings, booleans, and semicolon-separated statements. Read api.width, api.height, api.time, api.duration, api.progress, and api.params.KEY. Helpers: lerp, clamp, easeOutCubic, easeOutElastic, easeInOutQuad, smoothstep, hash2d, sin, cos, abs, floor, ceil, min, max, font(size, family), select(test, yes, no). Set Canvas properties like ctx.fillStyle, strokeStyle, lineWidth, font, textAlign, textBaseline, shadowColor, shadowBlur, and globalAlpha. Call Canvas methods like ctx.fillRect, fillText, beginPath, moveTo, lineTo, arc, fill, stroke, translate, rotate, or scale. No loops, functions, browser globals, or Math object. Example: ctx.fillStyle = "#ff4800"; ctx.fillRect(api.progress * api.width, 20, 80, 40);';
export const CREATIVE_MESH_KINDS = ["bottle", "cube", "torus", "phone", "globe"];
export const CREATIVE_MAP_STYLES = ["paper", "dark", "minimal", "blueprint"];
export const CREATIVE_CATEGORIES = ["text", "shader", "filter", "sticker", "motion"];
export const CREATIVE_CLIP_SIZE = { width: 1280, height: 720 };
const sessionModels = new Map();

export function rememberCreativeModel(projectId, file) {
  const id = `glb-${crypto.randomUUID()}`;
  sessionModels.set(id, { projectId, name: file.name, blob: file });
  if (sessionModels.size > 8) sessionModels.delete(sessionModels.keys().next().value);
  return id;
}

export function listCreativeModels(projectId) {
  return Array.from(sessionModels, ([id, entry]) => ({ id, name: entry.name, projectId: entry.projectId }))
    .filter(entry => entry.projectId === projectId)
    .map(({ id, name }) => ({ id, name, type: "model" }));
}

export function getCreativeModel(projectId, id) {
  const entry = sessionModels.get(id);
  return entry?.projectId === projectId ? entry : undefined;
}

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const num = (minimum, maximum) => ({ type: "number", minimum, maximum });
const str = maxLength => ({ type: "string", maxLength });
const en = values => ({ type: "string", enum: values });
const arr = (items, maxItems) => ({ type: "array", items, maxItems });
const bool = { type: "boolean" };
const id = { ...str(200), pattern: "^[a-zA-Z0-9_.:-]{1,200}$" };
const color = { ...str(7), pattern: "^#[a-fA-F0-9]{6}$" };
const timing = { duration: num(0.5, 30), fps: num(12, 60), name: str(120) };
const rotation = obj({ pitch: num(-720, 720), yaw: num(-720, 720), roll: num(-720, 720) });
const light = num(0, 3);

export const CREATIVE_TOOL_SCHEMAS = {
  list_custom_effects: obj({}),
  create_custom_effect: obj({
    name: str(120), description: str(500), category: en(CREATIVE_CATEGORIES), code: str(12000),
    params: arr(obj({
      key: { ...str(64), pattern: "^[a-zA-Z_][a-zA-Z0-9_]*$" }, label: str(100),
      type: en(["number", "color", "text", "boolean", "select"]), default: {},
      min: num(-1e7, 1e7), max: num(-1e7, 1e7), step: num(0.001, 1e7), options: arr(str(120), 32),
    }, ["key", "label", "type", "default"]), 32),
  }, ["name", "category", "code"]),
  render_custom_effect: obj({
    ...timing, effectId: id, params: { type: "object", additionalProperties: true },
  }, ["effectId"]),
  add_3d_model_clip: obj({
    ...timing, kind: en(CREATIVE_MESH_KINDS), mediaId: id,
    startRotation: rotation, endRotation: rotation, turntableSpin: num(-5, 5), scale: num(0.05, 4), cameraDistance: num(0.5, 30),
    lighting: obj({ key: light, fill: light, rim: light, specular: light }), tint: color,
    background: en(["solid", "gradient", "grid", "transparent"]), backgroundColor: color, backgroundColorEnd: color,
  }),
  add_animated_map_clip: obj({
    ...timing, style: en(CREATIVE_MAP_STYLES), routeColor: color, lineWidth: num(1, 24), cameraFollow: bool, zoom: num(0.5, 4),
    title: str(140), showDistance: bool, waypoints: arr(obj({ name: str(100), lat: num(-90, 90), lon: num(-180, 180) }, ["name"]), 32),
  }, ["waypoints"]),
};

export const CREATIVE_TOOL_NAMES = Object.keys(CREATIVE_TOOL_SCHEMAS);
export const CREATIVE_TOOL_DESCRIPTIONS = {
  list_custom_effects: "List the built-in and saved Creative Studio Canvas effects, with effect IDs and parameter defaults. Read-only.",
  create_custom_effect: `Validate and save a reusable Creative Studio effect in this browser. Params are optional typed definitions (number, color, text, boolean or select); each needs key, label, type and default. ${CREATIVE_EFFECT_SYNTAX}`,
  render_custom_effect: "Render an effect from list_custom_effects to a video in the source library. Override values by key in params. Returns mediaId, name and duration; use add_clip to place it on the timeline.",
  add_3d_model_clip: "Render a 3D animation into a video in the source library. Supply exactly one of kind (bottle, cube, torus, phone, globe) or mediaId of a .glb asset from list_media. Users can upload .glb models in Creative Studio for the current session. Rotations are in degrees, turntableSpin is full turns. Returns mediaId, name and duration; use add_clip to place it on the timeline.",
  add_animated_map_clip: "Render an animated world map with a progressively drawn route and pins. For each waypoint, supply the exact name of a major city, or name plus numeric lat and lon for a custom stop. Returns a source mediaId, name and duration; use add_clip to place it on the timeline.",
};

function createCreativeClipCanvas() {
  if (!globalThis.document?.createElement) throw new Error("Creative clips can only be encoded in the web editor.");
  const canvas = document.createElement("canvas");
  canvas.width = CREATIVE_CLIP_SIZE.width;
  canvas.height = CREATIVE_CLIP_SIZE.height;
  return canvas;
}

export async function encodeCreativeFrame({ paint, name, fps = 30, duration = 4, signal, onProgress }) {
  signal?.throwIfAborted();
  if (!Number.isInteger(fps) || fps < 12 || fps > 60 || !Number.isFinite(duration) || duration < 0.5 || duration > 30) {
    throw new Error("Choose 12–60 whole frames per second and a duration of 0.5–30 seconds.");
  }
  const canvas = createCreativeClipCanvas();
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser could not create a 2D canvas.");
  const { width, height } = canvas;
  return encodeCanvasClip({ canvas, fps, seconds: duration, signal, name, onProgress, paint: time => {
    ctx.clearRect(0, 0, width, height);
    paint(ctx, { width, height, time, duration });
  } });
}

async function makeModel(args, host) {
  if (Boolean(args.kind) === Boolean(args.mediaId)) throw new Error("Choose one built-in kind or .glb mediaId.");
  if (args.kind) return { mesh: createBuiltinMesh(args.kind), name: `${args.kind} 3D model` };
  const asset = await host.getMediaBlob?.(args.mediaId);
  if (!asset?.blob) throw new Error("No readable .glb asset was found for that media ID.");
  return { mesh: await readCreativeGlb(asset.blob, asset.name), name: asset.name.replace(/\.glb$/i, "") };
}

export async function readCreativeGlb(blob, name = blob.name) {
  if (!/\.glb$/i.test(name ?? "")) throw new Error("Choose a binary .glb model.");
  if (blob.size > 50 * 1024 * 1024) throw new Error("Choose a .glb file no larger than 50 MB.");
  return parseGlb(await blob.arrayBuffer());
}

function mapWaypoints(stops) {
  if (!Array.isArray(stops) || !stops.length || stops.length > 32) throw new Error("Provide between 1 and 32 map waypoints.");
  return stops.map(stop => {
    if (stop?.lat === undefined && stop?.lon === undefined) {
      const city = WORLD_CITIES.find(city => city.name === stop?.name);
      if (!city) throw new Error(`Unknown city "${stop?.name ?? ""}". Provide name, lat and lon for a custom waypoint.`);
      return city;
    }
    if (!Number.isFinite(stop.lat) || Math.abs(stop.lat) > 90 || !Number.isFinite(stop.lon) || Math.abs(stop.lon) > 180) {
      throw new Error("Custom waypoints need both a valid latitude and longitude.");
    }
    return stop;
  });
}

export async function executeCreativeTool(name, args, host = {}) {
  const { signal } = host;
  signal?.throwIfAborted();
  if (name === "list_custom_effects") return listCustomEffects().map(({ code: _code, ...effect }) => effect);
  if (name === "create_custom_effect") {
    const { error } = compileEffectRenderer(args.code);
    if (error) throw new Error(error);
    return saveCustomEffect({ name: args.name, description: args.description, category: args.category, code: args.code, params: args.params ?? [] });
  }
  let paint;
  let defaultName;
  if (name === "render_custom_effect") {
    const effect = getCustomEffect(args.effectId);
    if (!effect) throw new Error("Effect ID was not found; use list_custom_effects first.");
    const { render, error } = compileEffectRenderer(effect.code);
    if (error) throw new Error(error);
    paint = (ctx, frame) => renderCustomEffectFrame(ctx, effect, { ...frame, params: args.params, renderer: render });
    defaultName = effect.name;
  } else if (name === "add_3d_model_clip") {
    const { mesh, name } = await makeModel(args, host);
    paint = (ctx, frame) => render3DSceneFrame(ctx, { ...args, mesh }, frame);
    defaultName = name;
  } else if (name === "add_animated_map_clip") {
    const waypoints = mapWaypoints(args.waypoints);
    paint = (ctx, frame) => renderAnimatedMapFrame(ctx, { ...args, waypoints }, frame);
    defaultName = args.title || "Animated map";
  } else {
    throw new Error(`Unknown creative tool "${name}".`);
  }
  if (!host.importMediaFile) throw new Error("Creative videos can only be imported in the editor.");
  const { duration = 4, fps } = args;
  const file = await encodeCreativeFrame({ paint, name: args.name?.trim() || defaultName, fps, duration, signal });
  signal?.throwIfAborted();
  const media = await host.importMediaFile(file);
  return { mediaId: media.id, name: media.name, duration: media.metadata?.duration || duration };
}

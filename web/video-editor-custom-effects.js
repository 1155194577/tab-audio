const STORAGE_KEY = "tab-audio:custom-effects:v1";
const CATEGORIES = ["text", "shader", "filter", "sticker", "motion"];
const PARAM_TYPES = ["number", "color", "text", "boolean", "select"];
const STARTER_DATE = "2026-01-01T00:00:00.000Z";
const numberParam = (key, label, value, min, max, step = 1) => ({ key, label, type: "number", default: value, min, max, step });
const colorParam = (key, label, value) => ({ key, label, type: "color", default: value });
const textParam = (value) => ({ key: "text", label: "Text", type: "text", default: value });
const starter = (id, name, description, category, params, code) => ({
  id, name, description, category, params, code: code.trim(), builtIn: true, createdAt: STARTER_DATE, updatedAt: STARTER_DATE,
});

export const BUILTIN_CUSTOM_EFFECTS = [
  starter("liquid-chrome-text", "Liquid Chrome Text", "A metallic headline with a moving reflected highlight.", "text", [
    textParam("LIQUID CHROME"), numberParam("size", "Size", 72, 12, 300), colorParam("tint", "Metal tint", "#b7c9e3"),
  ], `
    const y = api.height * 0.5 + sin(api.time * 3) * 8;
    ctx.font = font(api.params.size, "sans-serif");
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "#00152b";
    ctx.shadowBlur = 15;
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#172642";
    ctx.strokeText(api.params.text, api.width * 0.5, y);
    ctx.shadowBlur = 0;
    ctx.chromeText(api.params.text, api.width * 0.5, y, api.params.size, api.params.tint);
  `),
  starter("neon-glow-title", "Neon Glow Title", "A pulsing colored halo around a bright tube-lit title.", "text", [
    textParam("NEON NIGHTS"), colorParam("color", "Glow", "#ff42eb"), numberParam("size", "Size", 68, 12, 300),
  ], `
    ctx.font = font(api.params.size, "sans-serif");
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = api.params.color;
    ctx.shadowBlur = 18 + sin(api.time * 7) * 8;
    ctx.strokeStyle = api.params.color;
    ctx.lineWidth = 7;
    ctx.strokeText(api.params.text, api.width / 2, api.height / 2);
    ctx.fillStyle = "#fff2fe";
    ctx.fillText(api.params.text, api.width / 2, api.height / 2);
  `),
  starter("glitch-rgb-split", "Glitch RGB Split", "Red and cyan text channels jitter independently.", "shader", [
    textParam("SIGNAL LOST"), numberParam("amount", "Jitter", 22, 0, 100),
  ], `
    const x = api.width / 2;
    const y = api.height / 2;
    const jitter = (hash2d(floor(api.time * 15), 3) - 0.5) * api.params.amount;
    ctx.font = font(api.height * 0.13, "monospace");
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#ff244f";
    ctx.fillText(api.params.text, x + 3 + jitter, y - 2);
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = "#17d8ff";
    ctx.fillText(api.params.text, x - 3 - jitter, y + 2);
    ctx.fillStyle = "#ffffff";
    ctx.globalAlpha = 0.65;
    ctx.fillText(api.params.text, x, y);
  `),
  starter("kinetic-lower-third", "Kinetic Lower Third", "A two-tone lower third with an eased slide-in.", "motion", [
    textParam("Your headline"), colorParam("color", "Accent", "#f58a32"),
  ], `
    const height = api.height * 0.11;
    const width = api.width * 0.51;
    const x = lerp(-width, api.width * 0.055, easeOutCubic(clamp(api.time * 2.5, 0, 1)));
    const y = api.height * 0.78;
    ctx.fillStyle = "#122034";
    ctx.fillRect(x, y, width, height);
    ctx.fillStyle = api.params.color;
    ctx.fillRect(x, y, height * 0.14, height);
    ctx.font = font(height * 0.53, "sans-serif");
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#ffffff";
    ctx.fillText(api.params.text, x + height * 0.37, y + height / 2, width - height * 0.51);
  `),
  starter("film-grain-vignette", "Film Grain & Vignette", "Soft darkened edges with animated monochrome texture.", "filter", [
    numberParam("grain", "Grain", 0.18, 0, 0.6, 0.01), numberParam("vignette", "Vignette", 0.6, 0, 1, 0.01),
  ], `
    ctx.vignette(api.params.vignette);
    ctx.grain(api.params.grain);
  `),
];

let memoryLibrary = [];
let failedStorage;

function readLibrary() {
  try {
    const storage = globalThis.localStorage;
    if (!storage || storage === failedStorage) return memoryLibrary;
    const value = storage.getItem(STORAGE_KEY);
    if (value != null) {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map(normalizeEffect);
    }
  } catch {
    return memoryLibrary;
  }
  return memoryLibrary;
}

function writeLibrary(effects) {
  memoryLibrary = effects;
  let storage;
  try {
    storage = globalThis.localStorage;
    storage?.setItem(STORAGE_KEY, JSON.stringify(effects));
    failedStorage = undefined;
  } catch {
    failedStorage = storage;
  }
}

function normalizeEffectParams(params) {
  if (!Array.isArray(params) || params.length > 32) throw new Error("Provide an array of up to 32 effect parameters.");
  const keys = new Set();
  return params.map(param => {
    if (!param || typeof param.key !== "string" || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(param.key) ||
        keys.has(param.key) || typeof param.label !== "string" || !PARAM_TYPES.includes(param.type)) {
      throw new Error("Invalid custom effect parameter.");
    }
    keys.add(param.key);
    const { key, label, type, default: value } = param;
    const result = { key, label, type, default: value };
    if (type === "number") {
      for (const field of ["min", "max", "step"]) {
        if (Number.isFinite(param[field])) result[field] = param[field];
      }
      if (result.min > result.max || result.step <= 0) throw new Error("Invalid number parameter bounds.");
      if (!Number.isFinite(value)) throw new Error("Number parameters require a numeric default.");
    } else if (type === "select") {
      if (!Array.isArray(param.options) || !param.options.every(option => typeof option === "string") ||
          !param.options.includes(value)) throw new Error("Select parameters require options including their default.");
      result.options = [...param.options];
    } else if (typeof value !== (type === "boolean" ? "boolean" : "string")) {
      throw new Error("Invalid custom effect parameter default.");
    }
    return result;
  });
}

export function parseEffectParams(json) {
  return normalizeEffectParams(JSON.parse(json));
}

function normalizeEffect(effect) {
  if (!effect || typeof effect.name !== "string" || !effect.name.trim() ||
      typeof effect.code !== "string" || !effect.code.trim() || effect.code.length > 12000 ||
      !CATEGORIES.includes(effect.category)) {
    throw new Error("Invalid custom effect: provide a name, category and code.");
  }
  const params = normalizeEffectParams(effect.params);
  const now = new Date().toISOString();
  return {
    id: typeof effect.id === "string" && effect.id ? effect.id : globalThis.crypto.randomUUID(),
    name: effect.name.trim(), description: typeof effect.description === "string" ? effect.description : "",
    category: effect.category, code: effect.code, params,
    createdAt: typeof effect.createdAt === "string" ? effect.createdAt : now,
    updatedAt: typeof effect.updatedAt === "string" ? effect.updatedAt : now,
  };
}

function builtin(id) {
  return BUILTIN_CUSTOM_EFFECTS.some(effect => effect.id === id);
}

export function listCustomEffects() {
  return structuredClone([...BUILTIN_CUSTOM_EFFECTS, ...readLibrary().filter(effect => !builtin(effect.id))]);
}

export function getCustomEffect(id) {
  return listCustomEffects().find(effect => effect.id === id);
}

export function saveCustomEffect(effect) {
  const next = normalizeEffect(effect);
  if (builtin(next.id)) throw new Error("Built-in effects cannot be overwritten.");
  const library = readLibrary();
  const previous = library.find(entry => entry.id === next.id);
  if (previous) next.createdAt = previous.createdAt;
  next.updatedAt = new Date().toISOString();
  writeLibrary([...library.filter(entry => entry.id !== next.id), next]);
  return structuredClone(next);
}

export function deleteCustomEffect(id) {
  if (builtin(id)) return false;
  const library = readLibrary();
  const next = library.filter(effect => effect.id !== id);
  if (next.length === library.length) return false;
  writeLibrary(next);
  return true;
}

export function exportCustomEffectsJson() {
  return JSON.stringify(readLibrary().filter(effect => !builtin(effect.id)), null, 2);
}

export function importCustomEffectsJson(json) {
  const values = JSON.parse(json);
  if (!Array.isArray(values)) throw new Error("Custom effects JSON must contain an array.");
  const incoming = values.map(normalizeEffect);
  if (incoming.some(effect => builtin(effect.id))) throw new Error("Built-in effects cannot be overwritten.");
  for (const { name, code } of incoming) {
    const { render, error } = compileEffectRenderer(code);
    if (!render) throw new Error(`Cannot import effect "${name}": ${error}`);
  }
  if (incoming.length) {
    const merged = new Map(readLibrary().map(effect => [effect.id, effect]));
    for (const effect of incoming) merged.set(effect.id, effect);
    writeLibrary([...merged.values()]);
  }
  return structuredClone(incoming);
}

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const easeOutCubic = t => 1 - (1 - t) ** 3;
const easeOutElastic = t => t === 0 || t === 1 ? t : 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * (2 * Math.PI / 3)) + 1;
const easeInOutQuad = t => t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
function smoothstep(min, max, value) {
  const t = clamp((value - min) / (max - min), 0, 1);
  return t * t * (3 - 2 * t);
}
function hash2d(x, y) {
  const value = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

export function resolveEffectParams(effect, values = {}) {
  return Object.fromEntries(effect.params.map(param => {
    const value = Object.hasOwn(values, param.key) ? values[param.key] : undefined;
    let resolved = param.default;
    if (param.type === "number") {
      resolved = clamp(Number.isFinite(value) ? value : param.default, param.min ?? -Infinity, param.max ?? Infinity);
    } else if (param.type === "select" ? param.options.includes(value) : typeof value === typeof param.default) {
      resolved = value;
    }
    return [param.key, resolved];
  }));
}

const HELPERS = Object.freeze({
  lerp, clamp, easeOutCubic, easeOutElastic, easeInOutQuad, smoothstep, hash2d,
  sin: Math.sin, cos: Math.cos, abs: Math.abs, floor: Math.floor, ceil: Math.ceil, min: Math.min, max: Math.max,
  font: (size, family) => `bold ${clamp(size, 1, 500)}px ${String(family).slice(0, 120)}`,
  select: (condition, yes, no) => condition ? yes : no,
});
const CTX_PROPERTIES = new Set([
  "fillStyle", "strokeStyle", "lineWidth", "font", "textAlign", "textBaseline",
  "shadowColor", "shadowBlur", "globalAlpha", "globalCompositeOperation", "lineCap", "lineJoin",
]);
const CTX_METHODS = new Set([
  "fillRect", "strokeRect", "clearRect", "fillText", "strokeText", "beginPath", "closePath", "moveTo", "lineTo",
  "quadraticCurveTo", "bezierCurveTo", "arc", "ellipse", "rect", "roundRect", "fill", "stroke",
  "translate", "rotate", "scale", "chromeText", "vignette", "grain",
]);
const FRAME_FIELDS = new Set(["width", "height", "time", "duration", "progress"]);
const OPERATORS = {
  "+": [1, (a, b) => a + b], "-": [1, (a, b) => a - b],
  "*": [2, (a, b) => a * b], "/": [2, (a, b) => a / b], "%": [2, (a, b) => a % b],
};

function cleanValue(value) {
  if (typeof value === "number" && Number.isFinite(value)) return clamp(value, -1e7, 1e7);
  if (typeof value === "string") return value.slice(0, 2000);
  if (typeof value === "boolean") return value;
  throw new Error("Effect expressions must produce finite numbers, text, or booleans.");
}

function compileBody(code) {
  if (typeof code !== "string" || code.length > 12000 || !code.trim()) throw new Error("Enter a render body up to 12,000 characters.");
  const tokens = /\s*(?:(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\r\n])*")|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([a-zA-Z_][a-zA-Z0-9_]*)|([=.,;()+*/%-]))/y;
  const source = code.trim();
  const stream = [];
  while (tokens.lastIndex < source.length) {
    const offset = tokens.lastIndex;
    const match = tokens.exec(source);
    if (!match) throw new Error(`Unexpected token near character ${offset + 1}.`);
    if (!match[1]) stream.push(match[2] ?? match[3] ?? match[4] ?? match[5]);
    if (stream.length > 1500) throw new Error("Render body has too many tokens.");
  }
  let index = 0;
  const locals = new Set();
  const take = token => stream[index] === token && (++index > 0);
  function expect(token) {
    if (!take(token)) throw new Error(`Expected "${token}".`);
  }
  function identifier() {
    const token = stream[index++];
    if (!token || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(token)) throw new Error("Expected an identifier.");
    return token;
  }
  function args(depth) {
    expect("(");
    const values = [];
    if (!take(")")) {
      do { values.push(expression(1, depth + 1)); } while (take(","));
      expect(")");
    }
    return values;
  }
  function atom(depth) {
    if (take("(")) {
      const value = expression(1, depth + 1);
      expect(")");
      return value;
    }
    if (take("-")) {
      const value = expression(3, depth + 1);
      return (api, vars) => -value(api, vars);
    }
    const token = stream[index];
    if (token?.startsWith('"') || /^\d/.test(token ?? "") || token === "true" || token === "false") {
      index++;
      const value = JSON.parse(token);
      return () => value;
    }
    const name = identifier();
    if (name === "api") {
      expect(".");
      const field = identifier();
      if (field === "params") {
        expect(".");
        const key = identifier();
        return api => Object.hasOwn(api.params, key) ? api.params[key] : undefined;
      }
      if (!FRAME_FIELDS.has(field)) throw new Error(`Unknown frame field "${field}".`);
      return api => api[field];
    }
    if (Object.hasOwn(HELPERS, name)) {
      const values = args(depth);
      return (api, vars) => cleanValue(HELPERS[name](...values.map(value => value(api, vars))));
    }
    if (!locals.has(name)) throw new Error(`Unknown effect variable "${name}".`);
    return (_api, vars) => vars[name];
  }
  function expression(min, depth) {
    if (depth > 32) throw new Error("Effect expression is nested too deeply.");
    let left = atom(depth);
    while (Object.hasOwn(OPERATORS, stream[index]) && OPERATORS[stream[index]][0] >= min) {
      const [precedence, op] = OPERATORS[stream[index++]];
      const before = left;
      const right = expression(precedence + 1, depth + 1);
      left = (api, vars) => cleanValue(op(before(api, vars), right(api, vars)));
    }
    return left;
  }
  const steps = [];
  while (index < stream.length) {
    if (steps.length >= 96) throw new Error("Render body has too many statements.");
    if (take("const")) {
      const name = identifier();
      if (["api", "ctx", "const", "true", "false"].includes(name) || locals.has(name) || Object.hasOwn(HELPERS, name)) {
        throw new Error(`Invalid or duplicate variable "${name}".`);
      }
      expect("=");
      const value = expression(1, 0);
      locals.add(name);
      steps.push((_ctx, api, vars) => { vars[name] = cleanValue(value(api, vars)); });
    } else {
      expect("ctx");
      expect(".");
      const member = identifier();
      if (take("=")) {
        if (!CTX_PROPERTIES.has(member)) throw new Error(`Unsupported Canvas property "${member}".`);
        const value = expression(1, 0);
        steps.push((ctx, api, vars) => { ctx[member] = cleanValue(value(api, vars)); });
      } else {
        if (!CTX_METHODS.has(member)) throw new Error(`Unsupported Canvas method "${member}".`);
        const values = args(0);
        steps.push((ctx, api, vars) => {
          const resolved = values.map(value => cleanValue(value(api, vars)));
          if (member === "chromeText") paintChromeText(ctx, api, ...resolved);
          else if (member === "vignette") paintVignette(ctx, api, resolved[0]);
          else if (member === "grain") paintGrain(ctx, api, resolved[0]);
          else ctx[member](...resolved);
        });
      }
    }
    if (index < stream.length) expect(";");
  }
  if (!steps.length) throw new Error("Enter at least one render statement.");
  return (ctx, api) => {
    const vars = Object.create(null);
    for (const step of steps) step(ctx, api, vars);
  };
}

function paintVignette(ctx, { width, height }, opacity) {
  const radius = Math.hypot(width, height) / 2;
  const gradient = ctx.createRadialGradient(width / 2, height / 2, radius * 0.35, width / 2, height / 2, radius);
  gradient.addColorStop(0, "transparent");
  gradient.addColorStop(1, `rgba(0,0,0,${clamp(opacity, 0, 1)})`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
}

function paintChromeText(ctx, { time }, text, x, y, size, tint) {
  const height = clamp(size, 1, 500) * 0.45;
  const gradient = ctx.createLinearGradient(x, y - height, x + Math.sin(time * 2) * size * 0.6, y + height);
  const band = 0.46 + Math.sin(time * 3.4) * 0.12;
  gradient.addColorStop(0, "#26374d");
  gradient.addColorStop(band - 0.16, tint);
  gradient.addColorStop(band, "#ffffff");
  gradient.addColorStop(band + 0.022, "#31445c");
  gradient.addColorStop(1, tint);
  ctx.fillStyle = gradient;
  ctx.fillText(text, x, y);
}

function paintGrain(ctx, { width, height, time }, opacity) {
  ctx.globalAlpha = clamp(opacity, 0, 1);
  const seed = Math.floor(time * 23);
  for (let index = 0; index < 1000; index++) {
    ctx.fillStyle = index % 2 ? "#ffffff" : "#000000";
    ctx.fillRect(hash2d(index, seed) * width, hash2d(seed, index + 1) * height, 2, 2);
  }
}

export function compileEffectRenderer(code) {
  try {
    return { render: compileBody(code), error: null };
  } catch (error) {
    return { render: null, error: error.message };
  }
}

export function renderCustomEffectFrame(ctx, effect, { width, height, time = 0, duration = 1, params, renderer } = {}) {
  const compiled = renderer ? { render: renderer } : compileEffectRenderer(effect.code);
  if (!compiled.render) throw new Error(compiled.error);
  ctx.save();
  try {
    compiled.render(ctx, { width, height, time, duration, progress: duration > 0 ? clamp(time / duration, 0, 1) : 0,
      params: resolveEffectParams(effect, params) });
  } finally {
    ctx.restore();
  }
}

export const NODE_WIDTH = 244;
export const HEADER_HEIGHT = 34;
export const PORT_ROW_HEIGHT = 24;
export const PARAM_ROW_HEIGHT = 20;
export const BODY_PAD_Y = 8;

export const COMFY_TYPE_COLORS = {
  MODEL: "#8b7cff",
  CLIP: "#ffd900",
  VAE: "#ff5e23",
  CONDITIONING: "#ff8a3d",
  LATENT: "#f472b6",
  IMAGE: "#38bdf8",
  VIDEO: "#22c55e",
  ANY: "#bfbfbf",
};

export const CATEGORY_ACCENTS = {
  Loaders: "#8b7cff",
  Conditioning: "#ffd900",
  Latent: "#f472b6",
  Sampling: "#ff4800",
  Output: "#22c55e",
  Custom: "#808080",
};

export const INPUT_PORT_TYPES = {
  model: "MODEL",
  clip: "CLIP",
  vae: "VAE",
  positive: "CONDITIONING",
  negative: "CONDITIONING",
  conditioning: "CONDITIONING",
  latent_image: "LATENT",
  samples: "LATENT",
  images: "IMAGE",
  start_image: "IMAGE",
  video: "VIDEO",
};

const MODEL_INPUTS = new Set([
  "ckpt_name", "unet_name", "clip_name", "clip_name1", "clip_name2", "vae_name", "lora_name",
]);

const spec = (category, outputs, linkInputs, defaults = {}) => ({
  category,
  outputs,
  linkInputs,
  defaults,
});

export const COMFY_NODE_SPECS = {
  CheckpointLoaderSimple: spec("Loaders", [
    { name: "MODEL", type: "MODEL" },
    { name: "CLIP", type: "CLIP" },
    { name: "VAE", type: "VAE" },
  ], [], { ckpt_name: "v1-5-pruned-emaonly.safetensors" }),
  UNETLoader: spec("Loaders", [{ name: "MODEL", type: "MODEL" }], [], {
    unet_name: "wan2.1_t2v_1.3B_fp16.safetensors",
    weight_dtype: "default",
  }),
  CLIPLoader: spec("Loaders", [{ name: "CLIP", type: "CLIP" }], [], {
    clip_name: "umt5_xxl_fp8_e4m3fn_scaled.safetensors",
    type: "wan",
    device: "default",
  }),
  DualCLIPLoader: spec("Loaders", [{ name: "CLIP", type: "CLIP" }], [], {
    clip_name1: "clip_l.safetensors",
    clip_name2: "t5xxl.safetensors",
    type: "sdxl",
  }),
  VAELoader: spec("Loaders", [{ name: "VAE", type: "VAE" }], [], {
    vae_name: "wan_2.1_vae.safetensors",
  }),
  LoraLoader: spec("Loaders", [
    { name: "MODEL", type: "MODEL" },
    { name: "CLIP", type: "CLIP" },
  ], ["model", "clip"], {
    lora_name: "lora.safetensors",
    strength_model: 1,
    strength_clip: 1,
  }),
  LoraLoaderModelOnly: spec("Loaders", [{ name: "MODEL", type: "MODEL" }], ["model"], {
    lora_name: "lora.safetensors",
    strength_model: 1,
  }),
  CLIPTextEncode: spec("Conditioning", [{ name: "CONDITIONING", type: "CONDITIONING" }], ["clip"], {
    text: "",
  }),
  FluxGuidance: spec("Conditioning", [{ name: "CONDITIONING", type: "CONDITIONING" }], ["conditioning"], {
    guidance: 3.5,
  }),
  EmptyLatentImage: spec("Latent", [{ name: "LATENT", type: "LATENT" }], [], {
    width: 512,
    height: 512,
    batch_size: 1,
  }),
  EmptySD3LatentImage: spec("Latent", [{ name: "LATENT", type: "LATENT" }], [], {
    width: 1024,
    height: 1024,
    batch_size: 1,
  }),
  EmptyHunyuanLatentVideo: spec("Latent", [{ name: "LATENT", type: "LATENT" }], [], {
    width: 848,
    height: 480,
    length: 33,
    batch_size: 1,
  }),
  WanImageToVideo: spec("Latent", [
    { name: "positive", type: "CONDITIONING" },
    { name: "negative", type: "CONDITIONING" },
    { name: "latent", type: "LATENT" },
  ], ["positive", "negative", "vae", "start_image"], {
    width: 832,
    height: 480,
    length: 33,
    batch_size: 1,
  }),
  ModelSamplingSD3: spec("Sampling", [{ name: "MODEL", type: "MODEL" }], ["model"], { shift: 5 }),
  ModelSamplingAuraFlow: spec("Sampling", [{ name: "MODEL", type: "MODEL" }], ["model"], { shift: 1.73 }),
  ModelSamplingDiscrete: spec("Sampling", [{ name: "MODEL", type: "MODEL" }], ["model"], {
    sampling: "eps",
    zsnr: false,
  }),
  KSampler: spec("Sampling", [{ name: "LATENT", type: "LATENT" }], [
    "model", "positive", "negative", "latent_image",
  ], {
    seed: 42,
    steps: 20,
    cfg: 7,
    sampler_name: "euler",
    scheduler: "normal",
    denoise: 1,
  }),
  KSamplerAdvanced: spec("Sampling", [{ name: "LATENT", type: "LATENT" }], [
    "model", "positive", "negative", "latent_image",
  ], {
    add_noise: "enable",
    noise_seed: 42,
    steps: 20,
    cfg: 7,
    sampler_name: "euler",
    scheduler: "normal",
    start_at_step: 0,
    end_at_step: 10000,
    return_with_leftover_noise: "disable",
  }),
  VAEDecode: spec("Output", [{ name: "IMAGE", type: "IMAGE" }], ["samples", "vae"]),
  VAEDecodeTiled: spec("Output", [{ name: "IMAGE", type: "IMAGE" }], ["samples", "vae"], {
    tile_size: 512,
    overlap: 64,
    temporal_size: 64,
    temporal_overlap: 8,
  }),
  CreateVideo: spec("Output", [{ name: "VIDEO", type: "VIDEO" }], ["images"], { fps: 16 }),
  SaveImage: spec("Output", [], ["images"], { filename_prefix: "ComfyUI" }),
  SaveVideo: spec("Output", [], ["video"], { filename_prefix: "ComfyUI", format: "mp4" }),
};

export function isComfyLink(value) {
  return Array.isArray(value) && value.length === 2 &&
    typeof value[0] === "string" && typeof value[1] === "number" &&
    Number.isInteger(value[1]) && value[1] >= 0;
}

export function getPortColor(type) {
  return COMFY_TYPE_COLORS[type] ?? COMFY_TYPE_COLORS.ANY;
}

export function getNodeCategory(classType) {
  return COMFY_NODE_SPECS[classType]?.category ?? "Custom";
}

export function getNodeOutputs(nodeId, node, graph) {
  const known = COMFY_NODE_SPECS[node.class_type]?.outputs;
  let maxSlot = -1;
  if (graph) {
    for (const candidate of Object.values(graph)) {
      for (const value of Object.values(candidate.inputs ?? {})) {
        if (isComfyLink(value) && value[0] === nodeId && value[1] > maxSlot) {
          maxSlot = value[1];
        }
      }
    }
  }
  const base = known ? known.map((slot, index) => ({ ...slot, index })) : [];
  const total = Math.max(base.length, maxSlot + 1);
  if (!known && total === 0) {
    return [{ name: "OUT", type: "ANY", index: 0 }];
  }
  const outputs = [...base];
  for (let index = base.length; index < total; index++) {
    outputs.push({ name: `OUT ${index}`, type: "ANY", index });
  }
  return outputs;
}

export function getNodeInputPorts(node) {
  const knownLinks = COMFY_NODE_SPECS[node.class_type]?.linkInputs ?? [];
  const seen = new Set();
  const ports = [];
  for (const key of knownLinks) {
    seen.add(key);
    const value = node.inputs?.[key];
    ports.push({
      key,
      type: INPUT_PORT_TYPES[key] ?? "ANY",
      link: isComfyLink(value) ? value : null,
    });
  }
  for (const [key, value] of Object.entries(node.inputs ?? {})) {
    if (seen.has(key)) continue;
    if (isComfyLink(value) || (!MODEL_INPUTS.has(key) && Object.hasOwn(INPUT_PORT_TYPES, key))) {
      seen.add(key);
      ports.push({
        key,
        type: INPUT_PORT_TYPES[key] ?? "ANY",
        link: isComfyLink(value) ? value : null,
      });
    }
  }
  return ports;
}

export function getNodeParams(node) {
  const portKeys = new Set(getNodeInputPorts(node).map(port => port.key));
  return Object.entries(node.inputs ?? {})
    .filter(([key, value]) => !portKeys.has(key) && !isComfyLink(value))
    .map(([key, value]) => ({ key, value }));
}

export function getNodeLayout(nodeId, node, graph) {
  const inputs = getNodeInputPorts(node);
  const outputs = getNodeOutputs(nodeId, node, graph);
  const params = getNodeParams(node);
  const portRows = Math.max(inputs.length, outputs.length, 1);
  const visibleParams = params.slice(0, 4);
  const extraParams = Math.max(0, params.length - visibleParams.length);
  const paramRows = visibleParams.length + (extraParams > 0 ? 1 : 0);
  const portsHeight = portRows * PORT_ROW_HEIGHT;
  const paramsHeight = paramRows ? paramRows * PARAM_ROW_HEIGHT + 8 : 0;
  const height = HEADER_HEIGHT + BODY_PAD_Y + portsHeight + paramsHeight + BODY_PAD_Y;
  const inputCoords = {};
  inputs.forEach((port, index) => {
    inputCoords[port.key] = {
      x: 0,
      y: HEADER_HEIGHT + BODY_PAD_Y + index * PORT_ROW_HEIGHT + PORT_ROW_HEIGHT / 2,
      ...port,
    };
  });
  const outputCoords = {};
  outputs.forEach((slot, index) => {
    outputCoords[slot.index] = {
      x: NODE_WIDTH,
      y: HEADER_HEIGHT + BODY_PAD_Y + index * PORT_ROW_HEIGHT + PORT_ROW_HEIGHT / 2,
      ...slot,
    };
  });
  return {
    width: NODE_WIDTH,
    height,
    inputs,
    outputs,
    params,
    visibleParams,
    extraParams,
    inputCoords,
    outputCoords,
  };
}

export function extractComfyEdges(graph) {
  const edges = [];
  for (const [toId, node] of Object.entries(graph)) {
    for (const [inputKey, value] of Object.entries(node.inputs ?? {})) {
      if (!isComfyLink(value)) continue;
      const [fromId, fromSlot] = value;
      if (!Object.hasOwn(graph, fromId)) continue;
      const outputs = getNodeOutputs(fromId, graph[fromId], graph);
      const outputSpec = outputs.find(slot => slot.index === fromSlot);
      const type = outputSpec?.type ?? INPUT_PORT_TYPES[inputKey] ?? "ANY";
      edges.push({
        id: `${fromId}:${fromSlot}->${toId}:${inputKey}`,
        fromId,
        fromSlot,
        toId,
        inputKey,
        type,
      });
    }
  }
  return edges;
}

export function autoLayoutComfyGraph(graph) {
  const ids = Object.keys(graph);
  if (!ids.length) return {};
  const parents = new Map(ids.map(id => [id, new Set()]));
  const children = new Map(ids.map(id => [id, new Set()]));
  for (const edge of extractComfyEdges(graph)) {
    if (edge.fromId === edge.toId) continue;
    parents.get(edge.toId).add(edge.fromId);
    children.get(edge.fromId).add(edge.toId);
  }
  const inDegree = new Map(ids.map(id => [id, parents.get(id).size]));
  const layer = new Map(ids.map(id => [id, 0]));
  const queue = ids.filter(id => inDegree.get(id) === 0);
  const visited = new Set();
  while (queue.length) {
    const current = queue.shift();
    visited.add(current);
    const nextLayer = layer.get(current) + 1;
    for (const child of children.get(current)) {
      if (nextLayer > layer.get(child)) layer.set(child, nextLayer);
      inDegree.set(child, inDegree.get(child) - 1);
      if (inDegree.get(child) === 0) queue.push(child);
    }
  }
  // Place any cycle members deterministically after visited nodes.
  for (const id of ids) {
    if (visited.has(id)) continue;
    let maxParent = -1;
    for (const parent of parents.get(id)) {
      if (visited.has(parent)) maxParent = Math.max(maxParent, layer.get(parent));
    }
    layer.set(id, maxParent + 1);
  }
  const columns = new Map();
  for (const id of ids) {
    const col = layer.get(id);
    if (!columns.has(col)) columns.set(col, []);
    columns.get(col).push(id);
  }
  const colKeys = [...columns.keys()].sort((a, b) => a - b);
  const colGapX = NODE_WIDTH + 92;
  const rowGapY = 28;
  const startX = 40;
  const startY = 40;
  const positions = {};
  for (const col of colKeys) {
    const colIds = columns.get(col);
    colIds.sort((a, b) => {
      const avgParentY = id => {
        const ps = [...parents.get(id)].filter(p => Object.hasOwn(positions, p));
        if (!ps.length) return Number.POSITIVE_INFINITY;
        return ps.reduce((sum, p) => sum + positions[p].y, 0) / ps.length;
      };
      const ya = avgParentY(a);
      const yb = avgParentY(b);
      if (ya !== yb) return ya - yb;
      return a.localeCompare(b, undefined, { numeric: true });
    });
    let y = startY;
    for (const id of colIds) {
      positions[id] = { x: startX + col * colGapX, y };
      y += getNodeLayout(id, graph[id], graph).height + rowGapY;
    }
  }
  return positions;
}

export function bezierWirePath(x1, y1, x2, y2) {
  const dx = Math.max(54, Math.abs(x2 - x1) * 0.45);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function wouldCreateComfyCycle(graph, fromId, toId, replacingInputKey = null) {
  if (!graph || !Object.hasOwn(graph, fromId) || !Object.hasOwn(graph, toId)) return false;
  if (fromId === toId) return true;
  const outgoing = new Map();
  for (const [id, node] of Object.entries(graph)) {
    for (const [key, value] of Object.entries(node.inputs)) {
      if (id === toId && key === replacingInputKey) continue;
      if (!isComfyLink(value) || !Object.hasOwn(graph, value[0])) continue;
      const src = value[0];
      if (!outgoing.has(src)) outgoing.set(src, []);
      outgoing.get(src).push(id);
    }
  }
  const visited = new Set([toId]);
  const stack = [toId];
  while (stack.length) {
    const cur = stack.pop();
    for (const next of outgoing.get(cur) ?? []) {
      if (next === fromId) return true;
      if (!visited.has(next)) {
        visited.add(next);
        stack.push(next);
      }
    }
  }
  return false;
}

export function connectComfyNodes(graph, fromId, fromSlot, toId, inputKey) {
  if (!graph || !Object.hasOwn(graph, fromId) || !Object.hasOwn(graph, toId)) return graph;
  if (fromId === toId || MODEL_INPUTS.has(inputKey)) return graph;
  if (!Number.isInteger(fromSlot) || fromSlot < 0 || fromSlot > 20) return graph;
  if (wouldCreateComfyCycle(graph, fromId, toId, inputKey)) return graph;
  const target = graph[toId];
  return {
    ...graph,
    [toId]: {
      ...target,
      inputs: {
        ...target.inputs,
        [inputKey]: [fromId, fromSlot],
      },
    },
  };
}

export function disconnectComfyInput(graph, toId, inputKey) {
  if (!graph || !Object.hasOwn(graph, toId)) return graph;
  const target = graph[toId];
  if (!Object.hasOwn(target.inputs, inputKey) || !isComfyLink(target.inputs[inputKey])) return graph;
  const nextInputs = { ...target.inputs };
  delete nextInputs[inputKey];
  return {
    ...graph,
    [toId]: {
      ...target,
      inputs: nextInputs,
    },
  };
}

export function updateComfyInput(graph, nodeId, key, value) {
  if (!graph || !Object.hasOwn(graph, nodeId)) return graph;
  const target = graph[nodeId];
  return {
    ...graph,
    [nodeId]: {
      ...target,
      inputs: {
        ...target.inputs,
        [key]: value,
      },
    },
  };
}

export function nextComfyNodeId(graph) {
  let maxId = 0;
  for (const id of Object.keys(graph ?? {})) {
    if (/^\d+$/.test(id)) {
      const numeric = Number(id);
      if (numeric > maxId) maxId = numeric;
    }
  }
  let candidate = String(maxId + 1);
  while (graph && Object.hasOwn(graph, candidate)) {
    maxId++;
    candidate = String(maxId + 1);
  }
  return candidate;
}

export function addComfyNode(graph, classType) {
  if (!graph || Object.keys(graph).length >= 100) return null;
  const nodeSpec = COMFY_NODE_SPECS[classType];
  const id = nextComfyNodeId(graph);
  const inputs = nodeSpec ? { ...nodeSpec.defaults } : {};
  return {
    id,
    graph: {
      ...graph,
      [id]: { class_type: classType, inputs },
    },
  };
}

export function deleteComfyNode(graph, nodeId) {
  if (!graph || !Object.hasOwn(graph, nodeId) || Object.keys(graph).length <= 1) return graph;
  const next = {};
  for (const [id, node] of Object.entries(graph)) {
    if (id === nodeId) continue;
    const inputs = {};
    for (const [key, value] of Object.entries(node.inputs ?? {})) {
      if (isComfyLink(value) && value[0] === nodeId) continue;
      inputs[key] = value;
    }
    next[id] = { ...node, inputs };
  }
  return next;
}

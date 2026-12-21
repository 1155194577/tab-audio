const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const lerp = (a, b, t) => a + (b - a) * t;
const add = (a, b) => a.map((value, axis) => value + b[axis]);
const sub = (a, b) => a.map((value, axis) => value - b[axis]);
const scale = (vector, factor) => vector.map(value => value * factor);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = vector => Math.hypot(...vector);
const unit = vector => scale(vector, 1 / (length(vector) || 1));
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const MAX_VERTICES = 300000;
const MAX_TRIANGLES = 100000;

function readGlb(arrayBuffer) {
  const data = new DataView(arrayBuffer);
  if (data.byteLength < 12 || data.getUint32(0, true) !== 0x46546c67) throw new Error("Not a binary glTF (.glb) file.");
  if (data.getUint32(4, true) !== 2) throw new Error("Only glTF 2.0 is supported.");
  if (data.getUint32(8, true) !== data.byteLength) throw new Error("Invalid GLB file length.");
  let json;
  let bin;
  for (let offset = 12; offset < data.byteLength;) {
    if (offset + 8 > data.byteLength) throw new Error("Truncated GLB chunk header.");
    const size = data.getUint32(offset, true);
    const type = data.getUint32(offset + 4, true);
    const start = offset + 8;
    if (size % 4 || start + size > data.byteLength) throw new Error("Invalid GLB chunk length.");
    if (type === 0x4e4f534a && offset === 12) {
      json = JSON.parse(new TextDecoder().decode(new Uint8Array(arrayBuffer, start, size)));
    } else if (type === 0x004e4942 && json && !bin) {
      bin = new DataView(arrayBuffer, start, size);
    } else if (!json || type === 0x4e4f534a || type === 0x004e4942) {
      throw new Error("Invalid GLB JSON/BIN chunk order.");
    }
    offset = start + size;
  }
  if (!json || !bin || !json.asset?.version?.startsWith("2.")) throw new Error("GLB requires glTF 2.0 JSON and BIN chunks.");
  return { json, bin };
}

function readAccessor(json, bin, index, attribute) {
  const accessor = json.accessors?.[index];
  const view = json.bufferViews?.[accessor?.bufferView];
  const isIndex = attribute === "indices";
  const componentType = accessor?.componentType;
  const size = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 }[componentType];
  const lanes = isIndex ? 1 : 3;
  if (!view || view.buffer !== 0 || accessor.sparse || accessor.normalized ||
      accessor.type !== (isIndex ? "SCALAR" : "VEC3") ||
      (isIndex ? ![5121, 5123, 5125].includes(componentType) : componentType !== 5126)) {
    throw new Error(`Unsupported GLB ${attribute} accessor.`);
  }
  const buffer = json.buffers?.[0];
  const viewOffset = view.byteOffset ?? 0;
  const accessorOffset = accessor.byteOffset ?? 0;
  const stride = view.byteStride ?? (size * lanes);
  const count = accessor.count;
  if (!buffer || buffer.uri || !Number.isInteger(buffer.byteLength) || buffer.byteLength > bin.byteLength ||
      ![viewOffset, accessorOffset, view.byteLength, stride, count].every(value => Number.isInteger(value) && value >= 0) ||
      count === 0 || count > MAX_VERTICES || stride < size * lanes || stride % size ||
      viewOffset + view.byteLength > buffer.byteLength || accessorOffset + (count - 1) * stride + size * lanes > view.byteLength) {
    throw new Error(`Invalid GLB ${attribute} buffer range or vertex count.`);
  }
  const get = { 5121: "getUint8", 5123: "getUint16", 5125: "getUint32", 5126: "getFloat32" }[componentType];
  return Array.from({ length: count }, (_, i) => {
    const offset = viewOffset + accessorOffset + i * stride;
    if (isIndex) return bin[get](offset, true);
    const vector = Array.from({ length: lanes }, (_, lane) => bin[get](offset + lane * size, true));
    if (!vector.every(Number.isFinite)) throw new Error(`Invalid GLB ${attribute} value.`);
    return vector;
  });
}

function multiply(a, b) {
  return b.map((_, index) => {
    const row = index % 4;
    const column = index - row;
    return a[row] * b[column] + a[row + 4] * b[column + 1] + a[row + 8] * b[column + 2] + a[row + 12] * b[column + 3];
  });
}

function tuple(value, fallback) {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.length !== fallback.length || !value.every(Number.isFinite)) throw new Error("Invalid GLB node transform.");
  return value;
}

function nodeMatrix(node) {
  if (node.matrix !== undefined) return tuple(node.matrix, IDENTITY);
  const [x, y, z, w] = unit(tuple(node.rotation, [0, 0, 0, 1]));
  const [sx, sy, sz] = tuple(node.scale, [1, 1, 1]);
  const [tx, ty, tz] = tuple(node.translation, [0, 0, 0]);
  return [
    sx * (1 - 2 * (y * y + z * z)), sx * 2 * (x * y + w * z), sx * 2 * (x * z - w * y), 0,
    sy * 2 * (x * y - w * z), sy * (1 - 2 * (x * x + z * z)), sy * 2 * (y * z + w * x), 0,
    sz * 2 * (x * z + w * y), sz * 2 * (y * z - w * x), sz * (1 - 2 * (x * x + y * y)), 0,
    tx, ty, tz, 1,
  ];
}

function normalizeMesh(mesh) {
  const { vertices, triangles } = mesh;
  if (!vertices.length || !triangles.length) throw new Error("The model contains no triangles.");
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const vertex of vertices) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], vertex[axis]);
      max[axis] = Math.max(max[axis], vertex[axis]);
    }
  }
  const center = scale(add(min, max), 0.5);
  let radius = 0;
  for (let i = 0; i < vertices.length; i++) {
    vertices[i] = sub(vertices[i], center);
    radius = Math.max(radius, length(vertices[i]));
  }
  if (!(radius > 0) || !Number.isFinite(radius)) throw new Error("The model has invalid dimensions.");
  mesh.vertices = vertices.map(vertex => scale(vertex, 1 / radius));
  return mesh;
}

export function parseGlb(arrayBuffer) {
  const { json, bin } = readGlb(arrayBuffer);
  const mesh = { vertices: [], normals: [], triangles: [] };
  function addMesh(index, matrix) {
    const source = json.meshes?.[index];
    if (!Array.isArray(source?.primitives)) throw new Error("Invalid GLB mesh.");
    const columns = [matrix.slice(0, 3), matrix.slice(4, 7), matrix.slice(8, 11)];
    const adjugate = [cross(columns[1], columns[2]), cross(columns[2], columns[0]), cross(columns[0], columns[1])];
    const determinant = dot(columns[0], adjugate[0]);
    const combine = (basis, [x, y, z]) => add(add(scale(basis[0], x), scale(basis[1], y)), scale(basis[2], z));
    for (const primitive of source.primitives) {
      const mode = primitive.mode ?? 4;
      if (![4, 5, 6].includes(mode)) continue;
      const positions = readAccessor(json, bin, primitive.attributes?.POSITION, "POSITION");
      const normals = primitive.attributes?.NORMAL === undefined ? null : readAccessor(json, bin, primitive.attributes.NORMAL, "NORMAL");
      if (normals && normals.length !== positions.length) throw new Error("GLB position and normal counts differ.");
      const indices = primitive.indices === undefined ? positions.map((_, i) => i) : readAccessor(json, bin, primitive.indices, "indices");
      if (indices.some(i => i >= positions.length) || (mode === 4 && indices.length % 3)) throw new Error("Invalid GLB triangle indices.");
      const triangleCount = mode === 4 ? indices.length / 3 : Math.max(0, indices.length - 2);
      const start = mesh.vertices.length;
      if (start + positions.length > MAX_VERTICES || mesh.triangles.length + triangleCount > MAX_TRIANGLES) {
        throw new Error("Model is too complex for Canvas rendering (maximum 100,000 triangles).");
      }
      const color = json.materials?.[primitive.material]?.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1];
      if (!Array.isArray(color) || color.length !== 4 || !color.every(Number.isFinite)) throw new Error("Invalid GLB base color.");
      for (let i = 0; i < positions.length; i++) {
        mesh.vertices.push(add(combine(columns, positions[i]), matrix.slice(12, 15)));
        mesh.normals.push(normals && determinant ? unit(scale(combine(adjugate, normals[i]), Math.sign(determinant))) : null);
      }
      for (let i = 0; i < triangleCount; i++) {
        let face = mode === 4 ? indices.slice(i * 3, i * 3 + 3) :
          (mode === 5 ? [indices[i + (i % 2)], indices[i + (1 - i % 2)], indices[i + 2]] :
            [indices[0], indices[i + 1], indices[i + 2]]);
        if (new Set(face).size < 3) continue;
        if (determinant < 0) face = [face[0], face[2], face[1]];
        mesh.triangles.push({ indices: face.map(vertex => vertex + start), color });
      }
    }
  }

  const path = new Set();
  let visits = 0;
  function visit(index, parent) {
    if (path.has(index)) throw new Error("GLB node hierarchy contains a cycle.");
    if (++visits > 10000 || path.size >= 128) throw new Error("GLB node hierarchy is too complex.");
    const node = json.nodes?.[index];
    if (!node) throw new Error("Invalid GLB scene node.");
    path.add(index);
    const matrix = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) addMesh(node.mesh, matrix);
    for (const child of node.children ?? []) visit(child, matrix);
    path.delete(index);
  }
  if (json.scenes?.length) {
    const scene = json.scenes[json.scene ?? 0];
    if (!scene) throw new Error("Invalid GLB default scene.");
    for (const root of scene.nodes ?? []) visit(root, IDENTITY);
  } else if (json.nodes?.length) {
    const children = new Set(json.nodes.flatMap(node => node.children ?? []));
    json.nodes.forEach((_, index) => { if (!children.has(index)) visit(index, IDENTITY); });
  } else {
    json.meshes?.forEach((_, index) => addMesh(index, IDENTITY));
  }
  return normalizeMesh(mesh);
}

function box(mesh, center, size, color) {
  const start = mesh.vertices.length;
  for (const [x, y, z] of [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
    [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]) {
    mesh.vertices.push(add(center, [x * size[0] / 2, y * size[1] / 2, z * size[2] / 2]));
    mesh.normals.push(null);
  }
  for (const face of [[0, 3, 2, 1], [4, 5, 6, 7], [0, 4, 7, 3], [1, 2, 6, 5], [0, 1, 5, 4], [3, 7, 6, 2]]) {
    for (const indices of [[face[0], face[1], face[2]], [face[0], face[2], face[3]]]) {
      mesh.triangles.push({ indices: indices.map(i => i + start), color });
    }
  }
}

function rings(mesh, ringCount, sides, point, ringColor) {
  const start = mesh.vertices.length;
  for (let ring = 0; ring < ringCount; ring++) {
    for (let side = 0; side < sides; side++) {
      const { position, normal = null } = point(ring, side / sides * 2 * Math.PI);
      mesh.vertices.push(position);
      mesh.normals.push(normal);
      if (ring === ringCount - 1) continue;
      const a = start + ring * sides + side;
      const b = start + ring * sides + (side + 1) % sides;
      const color = ringColor(ring, side);
      mesh.triangles.push({ indices: [a, a + sides, b], color }, { indices: [b, a + sides, b + sides], color });
    }
  }
}

export function createBuiltinMesh(kind) {
  const mesh = { vertices: [], normals: [], triangles: [] };
  switch (kind) {
    case "cube":
      box(mesh, [0, 0, 0], [2, 2, 2], [0.12, 0.43, 0.88, 1]);
      break;
    case "bottle": {
      const profile = [[0, -1.22], [0.48, -1.22], [0.56, -1.14], [0.56, -0.7], [0.56, 0.17], [0.47, 0.42],
        [0.21, 0.65], [0.21, 0.83], [0.25, 0.84], [0.25, 1.14], [0.21, 1.18], [0, 1.18]];
      rings(mesh, profile.length, 32, (index, angle) => ({
        position: [Math.cos(angle) * profile[index][0], profile[index][1], Math.sin(angle) * profile[index][0]],
      }), index => index === 3 ? [0.83, 0.76, 0.43, 1] : index >= 8 ? [0.17, 0.19, 0.22, 1] : [0.03, 0.47, 0.28, 1]);
      break;
    }
    case "torus":
      rings(mesh, 17, 36, (index, angle) => {
        const tube = index / 16 * Math.PI * 2;
        const r = 0.8 + 0.28 * Math.cos(tube);
        return {
          position: [r * Math.cos(angle), 0.28 * Math.sin(tube), r * Math.sin(angle)],
          normal: [Math.cos(tube) * Math.cos(angle), Math.sin(tube), Math.cos(tube) * Math.sin(angle)],
        };
      }, () => [0.64, 0.16, 0.43, 1]);
      break;
    case "phone":
      box(mesh, [0, 0, 0], [1.2, 2.4, 0.15], [0.16, 0.18, 0.23, 1]);
      box(mesh, [0, 0, 0.077], [1.08, 2.24, 0.01], [0.04, 0.26, 0.56, 1]);
      box(mesh, [0, 0.98, 0.084], [0.35, 0.07, 0.007], [0.015, 0.02, 0.04, 1]);
      box(mesh, [-0.32, 0.88, -0.082], [0.37, 0.42, 0.035], [0.07, 0.09, 0.15, 1]);
      break;
    case "globe":
      rings(mesh, 19, 40, (index, angle) => {
        const latitude = (index / 18 - 0.5) * Math.PI;
        const position = [Math.cos(latitude) * Math.cos(angle), Math.sin(latitude), Math.cos(latitude) * Math.sin(angle)];
        return { position, normal: position };
      }, (index, side) => {
        const land = Math.sin(side * 0.48 + index * 0.61) * Math.cos(index * 0.59 - side * 0.22) > 0.21;
        return land ? [0.12, 0.49, 0.24, 1] : [0.03, 0.28, 0.64, 1];
      });
      break;
    default: throw new Error(`Unknown built-in model "${kind}".`);
  }
  return normalizeMesh(mesh);
}

function rotation(pitch, yaw, roll) {
  const [cp, cy, cr] = [pitch, yaw, roll].map(Math.cos);
  const [sp, sy, sr] = [pitch, yaw, roll].map(Math.sin);
  return ([x, y, z]) => {
    const px = x;
    const py = y * cp - z * sp;
    const pz = y * sp + z * cp;
    const qx = px * cy + pz * sy;
    return [qx * cr - py * sr, qx * sr + py * cr, pz * cy - px * sy];
  };
}

function paintBackground(ctx, scene, width, height) {
  if (scene.background === "transparent") return;
  if (scene.background === "solid") {
    ctx.fillStyle = scene.backgroundColor || "#111827";
  } else {
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, scene.backgroundColor || "#1e2c4d");
    gradient.addColorStop(1, scene.backgroundColorEnd || "#080d19");
    ctx.fillStyle = gradient;
  }
  ctx.fillRect(0, 0, width, height);
  if (scene.background !== "grid") return;
  const horizon = height * 0.62;
  ctx.strokeStyle = "#92aadb55";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let line = -10; line <= 10; line++) {
    ctx.moveTo(width / 2 + line * width * 0.025, horizon);
    ctx.lineTo(width / 2 + line * width * 0.18, height);
  }
  for (let line = 0; line <= 10; line++) {
    const y = horizon + ((line / 10) ** 2) * (height - horizon);
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
}

const KEY = unit([-0.55, 0.85, 1.2]);
const FILL = unit([0.9, 0.15, 0.72]);
const RIM = unit([0.2, 0.8, -1]);
const HIGHLIGHT = unit(add(KEY, [0, 0, 1]));
const numeric = (value, fallback) => Number.isFinite(value) ? value : fallback;
function shade(color, normal, lighting) {
  const key = Math.max(0, dot(normal, KEY)) * lighting.key;
  const fill = Math.max(0, dot(normal, FILL)) * lighting.fill;
  const rim = Math.max(0, dot(normal, RIM)) * lighting.rim;
  const specular = Math.max(0, dot(normal, HIGHLIGHT)) ** 24 * 0.28 * key * lighting.specular;
  const rgb = color.slice(0, 3).map((value, i) => {
    const light = 0.16 + key * 0.72 + fill * [0.15, 0.21, 0.3][i] + rim * [0.22, 0.31, 0.4][i];
    return Math.round(255 * clamp(value * light + specular, 0, 1) ** (1 / 2.2));
  });
  return `rgba(${rgb.join(",")},${clamp(color[3], 0, 1)})`;
}

function clipNear(points, maxZ) {
  const clipped = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (a[2] <= maxZ) clipped.push(a);
    if ((a[2] <= maxZ) !== (b[2] <= maxZ)) {
      const t = (maxZ - a[2]) / (b[2] - a[2]);
      clipped.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t), maxZ]);
    }
  }
  return clipped;
}

export function render3DSceneFrame(ctx, scene, { width, height, time = 0, duration = 1 }) {
  const mesh = scene.mesh;
  if (!mesh) throw new Error("A mesh is required to render a 3D scene.");
  const progress = duration > 0 ? clamp(time / duration, 0, 1) : 0;
  const angles = ["pitch", "yaw", "roll"].map((key, i) => {
    const from = numeric(scene.startRotation?.[key], [12, -28, 0][i]);
    return lerp(from, numeric(scene.endRotation?.[key], from), progress);
  });
  angles[1] += 360 * numeric(scene.turntableSpin, 1) * progress;
  const rotate = rotation(...angles.map(angle => angle * Math.PI / 180));
  const size = clamp(numeric(scene.scale, 1), 0.05, 4);
  const distance = clamp(numeric(scene.cameraDistance, 3.2), 0.5, 30);
  const focal = Math.min(width, height) * 0.95 * clamp(numeric(scene.zoom, 1), 0.05, 8);
  const lighting = Object.fromEntries(["key", "fill", "rim", "specular"].map(key => [key, clamp(numeric(scene.lighting?.[key], 1), 0, 3)]));
  const tint = /^#([a-f\d]{6})$/i.exec(scene.tint ?? "")?.[1];
  const tintColor = tint && [0, 2, 4].map(i => (parseInt(tint.slice(i, i + 2), 16) / 255) ** 2.2);
  const vertices = mesh.vertices.map(vertex => scale(rotate(vertex), size));
  const normals = mesh.normals.map(normal => normal && rotate(normal));
  const faces = [];
  for (const { indices, color } of mesh.triangles) {
    const points = indices.map(index => vertices[index]);
    const [a, b, c] = points;
    const faceNormal = cross(sub(b, a), sub(c, a));
    if (length(faceNormal) < 1e-10) continue;
    const smooth = indices.map(index => normals[index]);
    const normal = smooth.every(Boolean) ? unit(add(add(smooth[0], smooth[1]), smooth[2])) : unit(faceNormal);
    const visible = points.every(point => point[2] <= distance - 0.1) ? points : clipNear(points, distance - 0.1);
    if (visible.length < 3) continue;
    faces.push({ points: visible, depth: visible.reduce((sum, point) => sum + point[2], 0) / visible.length,
      color: shade(tintColor ? [...tintColor, color[3]] : color, normal, lighting) });
  }
  faces.sort((a, b) => a.depth - b.depth);

  ctx.save();
  try {
    ctx.clearRect(0, 0, width, height);
    paintBackground(ctx, scene, width, height);
    for (const face of faces) {
      ctx.beginPath();
      face.points.forEach(([x, y, z], i) => {
        const factor = focal / (distance - z);
        ctx[i ? "lineTo" : "moveTo"](width / 2 + x * factor, height / 2 - y * factor);
      });
      ctx.closePath();
      ctx.fillStyle = face.color;
      ctx.fill();
    }
  } finally {
    ctx.restore();
  }
}

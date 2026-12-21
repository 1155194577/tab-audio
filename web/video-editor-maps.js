const COASTLINES = [
  [[-168, 66], [-161, 72], [-133, 70], [-125, 73], [-95, 74], [-80, 69], [-63, 61], [-55, 53], [-60, 48],
    [-72, 43], [-75, 36], [-81, 26], [-90, 29], [-97, 25], [-105, 24], [-114, 30], [-122, 38], [-125, 49],
    [-139, 57], [-149, 59], [-162, 55], [-168, 60]],
  [[-115, 30], [-106, 24], [-97, 25], [-89, 21], [-87, 16], [-82, 9], [-77, 8], [-83, 15], [-94, 16], [-103, 19]],
  [[-81, 9], [-75, 12], [-61, 9], [-48, 3], [-35, -6], [-39, -15], [-47, -24], [-53, -34], [-64, -43],
    [-68, -55], [-74, -50], [-73, -37], [-72, -26], [-75, -15], [-81, -5]],
  [[-73, 77], [-62, 82], [-35, 84], [-17, 80], [-22, 73], [-32, 66], [-45, 60], [-53, 65], [-56, 73]],
  [[-10, 36], [-9, 43], [0, 48], [10, 54], [17, 59], [15, 68], [30, 71], [43, 68], [64, 72], [81, 73],
    [102, 77], [123, 73], [149, 72], [179, 69], [179, 63], [166, 60], [156, 52], [142, 47], [134, 39],
    [125, 39], [121, 29], [112, 22], [105, 21], [104, 10], [100, 5], [97, 15], [90, 22], [82, 18],
    [77, 8], [72, 16], [68, 24], [60, 26], [56, 16], [45, 13], [42, 19], [36, 30], [29, 36], [24, 39],
    [18, 39], [11, 44], [4, 43], [-1, 38]],
  [[-17, 15], [-16, 23], [-9, 32], [2, 36], [15, 33], [25, 32], [34, 31], [36, 22], [44, 12], [51, 11],
    [48, 2], [40, -10], [35, -21], [31, -30], [20, -35], [13, -28], [12, -17], [6, -3], [0, 6], [-10, 5]],
  [[43, -13], [49, -12], [50, -17], [46, -26], [43, -25]],
  [[-11, 50], [-10, 55], [-6, 58], [-2, 57], [2, 52], [-4, 50]],
  [[130, 31], [136, 34], [141, 40], [145, 44], [145, 40], [139, 35], [135, 33]],
  [[95, 6], [105, -2], [112, -4], [121, -6], [130, -7], [142, -6], [151, -5], [147, -10],
    [133, -9], [121, -9], [111, -8], [101, -4]],
  [[112, -21], [115, -15], [126, -13], [136, -12], [141, -17], [145, -15], [153, -26], [153, -33],
    [147, -39], [137, -36], [131, -32], [123, -34], [116, -35]],
  [[167, -47], [167, -43], [174, -40], [174, -36], [179, -38], [175, -43], [170, -46]],
  [[-180, -90], [-180, -75], [-146, -73], [-108, -75], [-78, -72], [-59, -65], [-57, -74], [-18, -71],
    [28, -70], [69, -68], [101, -66], [137, -68], [167, -73], [180, -75], [180, -90]],
];

export const WORLD_CITIES = [
  ["Amsterdam", 52.37, 4.90], ["Athens", 37.98, 23.73], ["Auckland", -36.85, 174.76], ["Bangkok", 13.76, 100.50],
  ["Barcelona", 41.39, 2.17], ["Beijing", 39.90, 116.41], ["Berlin", 52.52, 13.41], ["Buenos Aires", -34.60, -58.38],
  ["Cairo", 30.04, 31.24], ["Cape Town", -33.92, 18.42], ["Chicago", 41.88, -87.63], ["Delhi", 28.61, 77.21],
  ["Dubai", 25.20, 55.27], ["Hong Kong", 22.32, 114.17], ["Istanbul", 41.01, 28.98], ["Jakarta", -6.21, 106.85],
  ["Kyoto", 35.01, 135.77], ["Lagos", 6.52, 3.38], ["Lima", -12.05, -77.04], ["Lisbon", 38.72, -9.14],
  ["London", 51.51, -0.13], ["Los Angeles", 34.05, -118.24], ["Madrid", 40.42, -3.70], ["Mexico City", 19.43, -99.13],
  ["Montreal", 45.50, -73.57], ["Mumbai", 19.08, 72.88], ["Nairobi", -1.29, 36.82], ["New York", 40.71, -74.01],
  ["Paris", 48.86, 2.35], ["Rio de Janeiro", -22.91, -43.17], ["Rome", 41.90, 12.50], ["San Francisco", 37.77, -122.42],
  ["São Paulo", -23.55, -46.63], ["Seoul", 37.57, 126.98], ["Shanghai", 31.23, 121.47], ["Singapore", 1.35, 103.82],
  ["Sydney", -33.87, 151.21], ["Taipei", 25.03, 121.57], ["Tokyo", 35.68, 139.69], ["Toronto", 43.65, -79.38],
  ["Vancouver", 49.28, -123.12], ["Washington, DC", 38.91, -77.04],
].map(([name, lat, lon]) => ({ name, lat, lon }));

const STYLES = {
  paper: { water: "#f0eadb", land: "#dccaa5", edge: "#ad9974", grid: "#ac987438", route: "#a2302b", text: "#352c23", label: "#fff8e9" },
  dark: { water: "#10182b", land: "#253953", edge: "#47637c", grid: "#79a7d62b", route: "#62dfc9", text: "#ecfcff", label: "#13273a" },
  minimal: { water: "#f5f8fc", land: "#d9e1eb", edge: "#a6b7cc", grid: "#8fa1b924", route: "#345adb", text: "#1f2c47", label: "#ffffff" },
  blueprint: { water: "#0e3470", land: "#164584", edge: "#76abdb", grid: "#83b5e442", route: "#ffe47f", text: "#f2f8ff", label: "#153566" },
};

const DEG = Math.PI / 180;
const EARTH_RADIUS_KM = 6371.0088;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = t => t * t * (3 - 2 * t);
const wrap = lon => ((lon + 180) % 360 + 360) % 360 - 180;

function globeVector({ lat, lon }) {
  return [Math.cos(lat * DEG) * Math.cos(lon * DEG), Math.cos(lat * DEG) * Math.sin(lon * DEG), Math.sin(lat * DEG)];
}

export function haversineKm(a, b) {
  const lat = (b.lat - a.lat) * DEG;
  const lon = wrap(b.lon - a.lon) * DEG;
  const h = Math.sin(lat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(lon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(clamp(h, 0, 1)));
}

function greatCircle(a, b, distance) {
  const start = globeVector(a);
  const end = globeVector(b);
  const angle = distance / EARTH_RADIUS_KM;
  if (angle < 1e-7) return t => ({ lat: lerp(a.lat, b.lat, t), lon: a.lon + wrap(b.lon - a.lon) * t });
  let tangent = end.map((value, i) => value - start[i] * Math.cos(angle));
  let length = Math.hypot(...tangent);
  if (length < 1e-7) {
    const axis = Math.abs(start[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
    const dot = axis.reduce((sum, value, i) => sum + value * start[i], 0);
    tangent = axis.map((value, i) => value - start[i] * dot);
    length = Math.hypot(...tangent);
  }
  return t => {
    if (t === 0) return a;
    if (t === 1) return b;
    const [x, y, z] = start.map((value, i) => value * Math.cos(t * angle) + tangent[i] / length * Math.sin(t * angle));
    return { lat: Math.atan2(z, Math.hypot(x, y)) / DEG, lon: Math.atan2(y, x) / DEG };
  };
}

export function projectMapPoint({ lat, lon }, { width, height, centerLat = 0, centerLon = 0, zoom = 1 }) {
  const units = Math.min(width / 360, height / 180) * zoom;
  return { x: width / 2 + (lon - centerLon) * units, y: height / 2 - (lat - centerLat) * units };
}

function createRoute(waypoints) {
  let total = 0;
  let previousLon = waypoints[0]?.lon ?? 0;
  const segments = [];
  for (let i = 1; i < waypoints.length; i++) {
    const a = waypoints[i - 1];
    const b = waypoints[i];
    const distance = haversineKm(a, b);
    const sample = greatCircle(a, b, distance);
    const sampleCount = Math.max(2, Math.ceil(distance / 170));
    const points = [];
    for (let n = 0; n <= sampleCount; n++) {
      const { lat, lon } = sample(n / sampleCount);
      previousLon += wrap(lon - previousLon);
      points.push({ lat, lon: previousLon });
    }
    segments.push({ points, start: total, end: total + distance });
    total += distance;
  }
  return { segments, total };
}

function partialRoute(segments, traveled, first) {
  if (!first) return [];
  const points = [first];
  for (const { points: line, start, end } of segments) {
    if (traveled >= end) {
      points.push(...line.slice(1));
    } else if (traveled > start) {
      const last = (traveled - start) / (end - start) * (line.length - 1);
      const i = Math.min(Math.floor(last), line.length - 2);
      points.push(...line.slice(1, i + 1));
      const a = line[i];
      const b = line[i + 1];
      points.push({ lat: lerp(a.lat, b.lat, last - i), lon: lerp(a.lon, b.lon, last - i) });
      break;
    } else {
      break;
    }
  }
  return points;
}

function mapBackground(ctx, style, view, project, firstCopy, lastCopy) {
  const { width, height } = view;
  ctx.fillStyle = style.water;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = style.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let lat = -60; lat <= 60; lat += 30) {
    const { y } = project({ lat, lon: 0 });
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  for (let lon = 360 * firstCopy - 180; lon <= 360 * lastCopy + 180; lon += 30) {
    const { x } = project({ lat: 0, lon });
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  ctx.stroke();
  ctx.fillStyle = style.land;
  ctx.strokeStyle = style.edge;
  for (let copy = firstCopy; copy <= lastCopy; copy++) {
    for (const polygon of COASTLINES) {
      ctx.beginPath();
      polygon.forEach(([lon, lat], i) => {
        const { x, y } = project({ lat, lon: lon + copy * 360 });
        ctx[i ? "lineTo" : "moveTo"](x, y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }
}

function pin(ctx, style, view, point, waypoint, grow) {
  const { x, y } = point;
  if (x < -15 || x > view.width + 15 || y < -15 || y > view.height + 15) return;
  const radius = clamp(view.height * 0.011, 3, 8);
  const labelHeight = radius * 2.8;
  const top = y - radius * (0.4 + 2.5 * (1 - grow));
  ctx.globalAlpha = 0.35 + 0.65 * grow;
  ctx.beginPath();
  ctx.moveTo(x, y + radius * 0.8);
  ctx.lineTo(x - radius * 0.8, top);
  ctx.lineTo(x + radius * 0.8, top);
  ctx.closePath();
  ctx.fillStyle = style.route;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, top, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, top, radius * 0.35, 0, Math.PI * 2);
  ctx.fillStyle = style.label;
  ctx.fill();
  if (!waypoint.name || grow <= 0) return;
  ctx.globalAlpha = grow;
  ctx.font = `bold ${Math.round(labelHeight * 0.61)}px sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const labelWidth = Math.min(ctx.measureText(waypoint.name).width + radius * 2, view.width * 0.42);
  const boxX = clamp(x + radius * 1.5, 0, view.width - labelWidth);
  const boxY = clamp(top - labelHeight / 2, 0, view.height - labelHeight);
  ctx.fillRect(boxX, boxY, labelWidth, labelHeight);
  ctx.fillStyle = style.text;
  ctx.fillText(waypoint.name, boxX + radius, boxY + labelHeight / 2, labelWidth - radius * 2);
}

export function renderAnimatedMapFrame(ctx, config, { width, height, time = 0, duration = 1 }) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("Positive map frame dimensions are required.");
  }
  const palette = Object.hasOwn(STYLES, config.style) ? STYLES[config.style] : STYLES.paper;
  const style = /^#[a-f\d]{6}$/i.test(config.routeColor ?? "") ? { ...palette, route: config.routeColor } : palette;
  const waypoints = (config.waypoints ?? []).flatMap(value => {
    const point = typeof value === "string" ? WORLD_CITIES.find(city => city.name === value) : value;
    if (!Number.isFinite(point?.lat) || Math.abs(point.lat) > 90 || !Number.isFinite(point.lon) || Math.abs(point.lon) > 180) return [];
    return [{ lat: point.lat, lon: wrap(point.lon), name: typeof point.name === "string" ? point.name.slice(0, 100) : "" }];
  });
  const progress = duration > 0 ? clamp(time / duration, 0, 1) : 0;
  const { segments, total } = createRoute(waypoints);
  const traveled = total * smooth(clamp(progress / 0.91, 0, 1));
  const route = partialRoute(segments, traveled, waypoints[0]);
  const active = route.at(-1);
  const follow = Boolean(config.cameraFollow && active);
  const zoom = (follow ? lerp(1.85, 2.65, smooth(clamp(progress * 3, 0, 1))) : 1) *
    (Number.isFinite(config.zoom) ? clamp(config.zoom, 0.5, 4) : 1);
  const view = { width, height, centerLat: follow ? clamp(active.lat, -60, 60) : 0, centerLon: follow ? wrap(active.lon) : 0, zoom };
  const project = point => projectMapPoint(point, view);
  const span = width / 2 / (Math.min(width / 360, height / 180) * zoom);
  const firstCopy = Math.floor((view.centerLon - span + 180) / 360);
  const lastCopy = Math.ceil((view.centerLon + span - 180) / 360);

  ctx.save();
  try {
    mapBackground(ctx, style, view, project, firstCopy, lastCopy);
    const worldWidth = Math.min(width, height * 2) * zoom;
    if (route.length > 1) {
      ctx.beginPath();
      let minLon = Infinity;
      let maxLon = -Infinity;
      for (const { lon } of route) {
        minLon = Math.min(minLon, lon);
        maxLon = Math.max(maxLon, lon);
      }
      const first = Math.ceil((view.centerLon - span - maxLon) / 360);
      const last = Math.floor((view.centerLon + span - minLon) / 360);
      for (let copy = first; copy <= last; copy++) {
        route.forEach((point, i) => {
          const { x, y } = project(point);
          ctx[i ? "lineTo" : "moveTo"](x + worldWidth * copy, y);
        });
      }
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = Number.isFinite(config.lineWidth) ? clamp(config.lineWidth, 1, 24) * height / 720 : clamp(height / 130, 2, 8);
      ctx.strokeStyle = style.route;
      ctx.stroke();
    }
    for (let i = 0; i < waypoints.length; i++) {
      const threshold = i ? segments[i - 1].end : 0;
      if (threshold > traveled) break;
      const waypoint = waypoints[i];
      const arrival = total ? threshold / total : 0;
      const grow = smooth(clamp((progress < 0.91 ? traveled / (total || 1) - arrival : 1 - arrival + progress - 0.91) * 12 +
        (total ? 0 : progress * 10), 0, 1));
      for (let copy = firstCopy; copy <= lastCopy; copy++) {
        pin(ctx, style, view, project({ lat: waypoint.lat, lon: waypoint.lon + copy * 360 }), waypoint, grow);
      }
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = style.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const margin = width * 0.045;
    const titleSize = clamp(height * 0.072, 16, 58);
    if (typeof config.title === "string" && config.title) {
      ctx.font = `bold ${Math.round(titleSize)}px sans-serif`;
      ctx.fillText(config.title.slice(0, 140), margin, height * 0.05, width - margin * 2);
    }
    if (config.showDistance && total > 0) {
      ctx.font = `${Math.round(titleSize * 0.45)}px sans-serif`;
      ctx.fillText(`${Math.round(total).toLocaleString("en-US")} km`, margin, height * 0.05 + (config.title ? titleSize * 1.15 : 0));
    }
  } finally {
    ctx.restore();
  }
}

export function wordHit(rects, x, y) {
  let hit = null;
  for (const { left, right, top, bottom } of rects) {
    const distance = Math.hypot(Math.max(left - x, 0, x - right),
      Math.max(top - y, 0, y - bottom));
    if (!hit || distance < hit.distance) {
      hit = { after: x > (left + right) / 2, distance };
    }
    if (distance === 0) break;
  }
  return hit;
}

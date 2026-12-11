export function wordRect(word) {
  return (word.querySelector("[data-word-line]") ?? word).getClientRects()[0];
}

export function wordHit(rect, x, y) {
  if (!rect) return null;
  const { left, right, top, bottom } = rect;
  return {
    after: x > (left + right) / 2,
    distance: Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom)),
  };
}

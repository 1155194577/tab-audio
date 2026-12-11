export const minSplit = 20;
export const maxSplit = 80;
export const defaultSplit = 50;
export const splitStorageKey = "tab-audio-split-ratio";

const clampSplit = (ratio) => Math.min(maxSplit, Math.max(minSplit, Math.round(ratio)));

export function readSplit(storage) {
  const saved = storage.getItem(splitStorageKey);
  const ratio = saved?.trim() ? Number(saved) : NaN;
  return Number.isFinite(ratio) ? clampSplit(ratio) : defaultSplit;
}

export function splitResizeHandlers(pointer, ratio, trackWidth, onChange) {
  const move = ({ pointerId, clientX }) => {
    const drag = pointer.current;
    if (drag?.id === pointerId) {
      onChange(clampSplit(drag.ratio + (100 * (clientX - drag.x)) / drag.width));
    }
  };
  const clear = ({ pointerId }) => {
    if (pointer.current?.id === pointerId) pointer.current = null;
  };
  return {
    onPointerDown: ({ currentTarget, pointerId, isPrimary, button, clientX }) => {
      if (pointer.current !== null || !isPrimary || button !== 0) return;
      const width = trackWidth();
      if (width <= 0) return;
      currentTarget.setPointerCapture(pointerId);
      pointer.current = { id: pointerId, x: clientX, ratio, width };
    },
    onPointerMove: move,
    onPointerUp: (event) => {
      move(event);
      clear(event);
    },
    onPointerCancel: clear,
    onLostPointerCapture: clear,
    onDoubleClick: () => onChange(defaultSplit),
    onKeyDown: (event) => {
      let next;
      switch (event.key) {
        case "ArrowLeft": next = ratio - 5; break;
        case "ArrowRight": next = ratio + 5; break;
        case "Home": next = minSplit; break;
        case "End": next = maxSplit; break;
        default: return;
      }
      event.preventDefault();
      onChange(clampSplit(next));
    },
  };
}

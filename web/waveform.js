export function waveformSeekHandlers(pointer, duration, onSeek) {
  const seek = ({ currentTarget, pointerId, clientX }) => {
    if (pointer.current !== pointerId) return;
    const { left, width } = currentTarget.getBoundingClientRect();
    if (width <= 0) return;
    onSeek(Math.min(1, Math.max(0, (clientX - left) / width)) * duration);
  };
  const clear = ({ pointerId }) => {
    if (pointer.current === pointerId) pointer.current = null;
  };
  return {
    onPointerDown: ({ currentTarget, pointerId, isPrimary, button }) => {
      if (pointer.current !== null || !isPrimary || button !== 0) return;
      currentTarget.setPointerCapture(pointerId);
      pointer.current = pointerId;
    },
    onPointerMove: seek,
    onPointerUp: (event) => {
      seek(event);
      clear(event);
    },
    onPointerCancel: clear,
    onLostPointerCapture: clear,
  };
}

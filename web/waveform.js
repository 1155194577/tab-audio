export function waveformSeekHandlers(pointer, duration, onSeek) {
  const seek = ({ currentTarget, pointerId, clientX, clientY }, released = false) => {
    const gesture = pointer.current;
    if (gesture?.id !== pointerId) return;
    if (gesture.intent === null) {
      const dx = Math.abs(clientX - gesture.x);
      const dy = Math.abs(clientY - gesture.y);
      if (Math.max(dx, dy) >= 8) gesture.intent = dx > dy ? "seek" : "scroll";
      else if (!released) return;
    }
    if (gesture.intent === "scroll") return;
    const { left, width } = currentTarget.getBoundingClientRect();
    if (width <= 0) return;
    onSeek(Math.min(1, Math.max(0, (clientX - left) / width)) * duration);
  };
  const clear = ({ pointerId }) => {
    if (pointer.current?.id === pointerId) pointer.current = null;
  };
  return {
    onPointerDown: ({ currentTarget, pointerId, pointerType, isPrimary, button, clientX, clientY }) => {
      if (pointer.current !== null || !isPrimary || button !== 0) return;
      currentTarget.setPointerCapture(pointerId);
      pointer.current = { id: pointerId, x: clientX, y: clientY, intent: pointerType === "touch" ? null : "seek" };
    },
    onPointerMove: (event) => seek(event),
    onPointerUp: (event) => {
      seek(event, true);
      clear(event);
    },
    onPointerCancel: clear,
    onLostPointerCapture: clear,
  };
}

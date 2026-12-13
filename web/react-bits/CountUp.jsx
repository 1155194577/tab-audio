// Adapted from React Bits (reactbits.dev), CountUp.
// The upstream component animates with `motion/react`; this version uses a
// small requestAnimationFrame tween so the app keeps its zero-dependency
// web build. See ClickSpark.jsx for the React Bits license.
import { useEffect, useRef, useState } from "react";

const easeOut = t => 1 - Math.pow(1 - t, 3);

export default function CountUp({
  to,
  from = 0,
  duration = 1.2,
  delay = 0,
  separator = "",
  prefix = "",
  suffix = "",
  decimals = 0,
  startWhen = true,
  className = "",
  style,
}) {
  const ref = useRef(null);
  const [value, setValue] = useState(from);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node || !startWhen) return undefined;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setInView(true);
        observer.disconnect();
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [startWhen]);

  useEffect(() => {
    if (!inView) return undefined;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setValue(to);
      return undefined;
    }
    let frame = 0;
    let started = 0;
    const step = now => {
      if (!started) started = now + delay * 1000;
      const progress = Math.min(1, Math.max(0, (now - started) / (duration * 1000)));
      setValue(from + (to - from) * easeOut(progress));
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [inView, to, from, duration, delay]);

  const text = value
    .toFixed(decimals)
    .replace(/\B(?=(\d{3})+(?!\d))/g, separator);
  return (
    <span ref={ref} className={className} style={{ fontVariantNumeric: "tabular-nums", ...style }}>
      {prefix}
      {text}
      {suffix}
    </span>
  );
}

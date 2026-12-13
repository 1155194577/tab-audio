// Adapted from React Bits (reactbits.dev), ShinyText.
// The upstream CSS import is inlined here because the esbuild web build has no
// CSS loader. See ClickSpark.jsx for the React Bits license.
import { useEffect } from "react";

const STYLE_ID = "react-bits-shiny-text";
const CSS = `
.tab-shiny {
  display: inline-block;
  background-size: 200% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  animation: tab-shiny-sweep var(--tab-shiny-duration, 3s) linear infinite;
}
@keyframes tab-shiny-sweep {
  from { background-position: 200% 0; }
  to { background-position: -200% 0; }
}
@media (prefers-reduced-motion: reduce) {
  .tab-shiny { animation: none; }
}
@media (forced-colors: active) {
  .tab-shiny {
    -webkit-text-fill-color: currentColor;
    animation: none;
  }
}
`;

export default function ShinyText({
  text,
  children,
  color = "currentColor",
  shineColor = "#ffffff",
  speed = 3,
  angle = 120,
  disabled = false,
  className = "",
  style,
}) {
  useEffect(() => {
    if (document.getElementById(STYLE_ID)) return;
    const element = document.createElement("style");
    element.id = STYLE_ID;
    element.textContent = CSS;
    document.head.append(element);
  }, []);

  return (
    <span
      className={`tab-shiny${className ? ` ${className}` : ""}`}
      style={{
        "--tab-shiny-duration": `${Math.max(0.5, speed)}s`,
        backgroundImage: `linear-gradient(${angle}deg, ${color} 0%, ${color} 40%, ${shineColor} 50%, ${color} 60%, ${color} 100%)`,
        animationPlayState: disabled ? "paused" : "running",
        ...style,
      }}
    >
      {children ?? text}
    </span>
  );
}

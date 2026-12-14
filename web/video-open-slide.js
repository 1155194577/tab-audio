import { strToU8, zipSync } from "fflate";
import { videoTimeline } from "./video-media.js";

const workspace = {
  name: "tab-audio-deck",
  private: true,
  type: "module",
  engines: { node: "^20.19.0 || >=22.12.0" },
  scripts: { dev: "open-slide dev", build: "open-slide build", preview: "open-slide preview" },
  dependencies: { "@open-slide/core": "2.6.0", react: "19.2.8", "react-dom": "19.2.8" },
};

function pageModule(pageCount) {
  const indexes = Array.from({ length: pageCount }, (_, i) => i);
  const pages = indexes.map(i => `function Page${i + 1}() {
  const { title, bullets, layout = "bullets" } = deck.pages[${i}];
  const { current, total } = useSlidePageNumber();
  const dense = title.length > 72 || bullets.join("").length > 380;
  const showBullets = layout !== "title" && layout !== "quote";
  return <section className={["tab-audio-slide", "tab-audio-slide-" + layout, dense && "tab-audio-slide-dense"].filter(Boolean).join(" ")}>
    <p className="tab-audio-slide-number">Tab Audio · {current} / {total}</p>
    <h1>{layout === "quote" ? "“" + title + "”" : title}</h1>
    {showBullets && bullets.length > 0 && <ul>{bullets.map((bullet, i) => <li key={i}>{bullet}</li>)}</ul>}
  </section>;
}
`).join("\n");
  const notes = indexes.map(i => `  deck.pages[${i}].notes,`).join("\n");
  return `import React from "react";
import { useSlidePageNumber } from "@open-slide/core";
import deck from "./deck.json";
import "./slide.css";

export const meta = { title: deck.title };

${pages}

export const notes = [
${notes}
];

export default [${indexes.map(i => `Page${i + 1}`).join(", ")}];
`;
}

const pageStyles = `.tab-audio-slide {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: 80px 110px;
  overflow: hidden;
  background: linear-gradient(145deg, #101c31, #273352);
  color: #fff;
  font: 36px/1.22 system-ui, "Noto Sans", sans-serif;
  overflow-wrap: anywhere;
}
.tab-audio-slide-number {
  margin: 0 0 26px;
  color: #91e0c5;
  font-size: 26px;
  font-weight: 700;
  letter-spacing: .12em;
  text-transform: uppercase;
}
.tab-audio-slide h1 {
  margin: 0 0 36px;
  font-size: 64px;
  line-height: 1.1;
  font-weight: 750;
}
.tab-audio-slide ul {
  margin: 0;
  padding-left: 1.35em;
  list-style: disc;
  color: #dde8f7;
}
.tab-audio-slide li + li {
  margin-top: 12px;
}
.tab-audio-slide-dense {
  padding-block: 68px;
  font-size: 28px;
}
.tab-audio-slide-dense h1 {
  font-size: 56px;
}
.tab-audio-slide-columns ul { columns: 2; column-gap: 90px; }
.tab-audio-slide-columns li { break-inside: avoid; }
.tab-audio-slide-title h1, .tab-audio-slide-quote h1 { margin-top: 220px; text-align: center; }
.tab-audio-slide-quote h1 { font-style: italic; font-weight: 500; }
`;

export function videoOpenSlide({ current, words }, duration) {
  const pages = videoTimeline(current.slides, words, duration).map(({ title, bullets, notes, layout, start, end }) => {
    const budget = words.length && end > start ? `Suggested time: ${Math.max(0.1, end - start).toFixed(1)} s` : "";
    return { title, bullets, notes: [budget, notes].filter(Boolean).join("\n\n"), ...(layout === undefined ? {} : { layout }) };
  });
  const files = {
    "package.json": JSON.stringify(workspace, null, 2),
    "slides/recording/deck.json": JSON.stringify({ title: pages[0].title, pages }, null, 2),
    "slides/recording/index.tsx": pageModule(pages.length),
    "slides/recording/slide.css": pageStyles,
  };
  return new Blob([zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])))],
    { type: "application/zip" });
}

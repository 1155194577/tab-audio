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

const pageModule = `import React from "react";
import deck from "./deck.json";
import "./slide.css";

export const meta = { title: deck.title };
export const notes = deck.pages.map(page => page.notes);
export const durations = deck.pages.map(page => page.duration ?? undefined);

export default deck.pages.map(({ title, bullets }, index) => function SlidePage() {
  const dense = title.length > 72 || bullets.join("").length > 380;
  return <section className={dense ? "tab-audio-slide tab-audio-slide-dense" : "tab-audio-slide"}>
    <p className="tab-audio-slide-number">Tab Audio · {index + 1} / {deck.pages.length}</p>
    <h1>{title}</h1>
    {bullets.length > 0 && <ul>{bullets.map((bullet, i) => <li key={i}>{bullet}</li>)}</ul>}
  </section>;
});
`;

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
`;

export function videoOpenSlide({ current, words }, duration) {
  const pages = videoTimeline(current.slides, words, duration).map(({ title, bullets, notes, start, end }) =>
    ({ title, bullets, notes, duration: words.length && end > start ? end - start : undefined }));
  const files = {
    "package.json": JSON.stringify(workspace, null, 2),
    "slides/recording/deck.json": JSON.stringify({ title: pages[0].title, pages }, null, 2),
    "slides/recording/index.jsx": pageModule,
    "slides/recording/slide.css": pageStyles,
  };
  return new Blob([zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])))],
    { type: "application/zip" });
}

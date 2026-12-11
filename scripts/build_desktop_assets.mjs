import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, "web/desktop-dist");
mkdirSync(out, { recursive: true });

const files = [
  ["web/desktop.html", "index.html"],
  ["web/generated/app.js", "app.js"],
  ["web/generated/app.css", "app.css"],
  ["web/generated/monaco-worker.js", "monaco-worker.js"],
  ["web/alignment-worker.js", "alignment-worker.js"],
  ["web/alignment.js", "alignment.js"],
  ["web/alignment-dtw.js", "alignment-dtw.js"],
  ["web/generated/alignment-tts.js", "alignment-tts.js"],
  ["node_modules/@echogarden/flite-wasi/flite.wasm", "flite.wasm"],
  ["node_modules/@echogarden/flite-wasi/COPYING", "licenses/flite/COPYING"],
  ["node_modules/@bjorn3/browser_wasi_shim/LICENSE-MIT", "licenses/browser-wasi-shim/LICENSE-MIT"],
];

for (const [src, dest] of files) {
  const target = resolve(out, dest);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(resolve(root, src), target);
}

import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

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
];

for (const [src, dest] of files) {
  copyFileSync(resolve(root, src), resolve(out, dest));
}

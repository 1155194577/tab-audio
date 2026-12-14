// Writes the Open Slide starter workspace for the server sandbox image.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { starterWorkspace } from "../web/video-editor-shell.js";

function write(tree, dir) {
  mkdirSync(dir, { recursive: true });
  for (const [name, node] of Object.entries(tree)) {
    if (node.directory) write(node.directory, join(dir, name));
    else writeFileSync(join(dir, name), node.file.contents);
  }
}

write(starterWorkspace("server"), process.argv[2] ?? "starter");

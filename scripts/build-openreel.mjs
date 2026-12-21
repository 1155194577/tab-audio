import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Building the OpenReel web editor requires Node.js 22.13 or newer (found ${process.version}).`);
  process.exit(1);
}

const revision = "d6bbac4ff99ed810877aaaea314d58042a3733c8";
const archiveSha256 = "205bcdda939ea6b499c6d84fbddad926e63d371514bdfab6e96822b0bcb038f2";
const root = resolve(import.meta.dirname, "..");
const build = join(root, "web/generated/openreel-build");
const output = join(root, "web/generated/editor");
const overlays = [
  ["scripts/openreel-zh-CN.json", "packages/i18n/src/tab-audio-zh-CN.json"],
  ["web/video-api.js", "apps/web/src/services/video-api.js"],
  ["web/video-editor-transcribe.js", "apps/web/src/services/video-editor-transcribe.js"],
  ["web/video-editor-voicestudio.js", "apps/web/src/services/video-editor-voicestudio.js"],
  ["scripts/openreel-video-editor-voicestudio.d.ts", "apps/web/src/services/video-editor-voicestudio.d.ts"],
  ["scripts/openreel-tab-audio-voicestudio.ts", "apps/web/src/services/tab-audio-voicestudio.ts"],
  ["scripts/openreel-tab-audio-voicestudio-ui.d.ts", "apps/web/src/services/tab-audio-voicestudio-ui.d.ts"],
  ["scripts/openreel-video-editor-transcribe.d.ts", "apps/web/src/services/video-editor-transcribe.d.ts"],
  ["scripts/openreel-video-editor-shell.d.ts", "apps/web/src/services/video-editor-shell.d.ts"],
  ["web/video-editor-handoff.js", "apps/web/src/services/video-editor-handoff.js"],
  ["scripts/openreel-tab-audio.ts", "apps/web/src/services/tab-audio.ts"],
  ["scripts/openreel-tab-audio-ai.ts", "apps/web/src/services/tab-audio-ai.ts"],
  ["scripts/openreel-tab-audio-timeline-tasks.ts", "apps/web/src/services/tab-audio-timeline-tasks.ts"],
  ["scripts/openreel-tab-audio-timeline-tasks.test.ts", "apps/web/src/services/tab-audio-timeline-tasks.test.ts"],
  ["scripts/openreel-tab-audio-timeline-task-controls.tsx", "apps/web/src/components/editor/timeline/TimelineTasks.tsx"],
  ["scripts/openreel-tab-audio-timeline-task-ui.d.ts", "apps/web/src/services/tab-audio-timeline-task-ui.d.ts"],
  ["web/video-editor-ai.js", "apps/web/src/services/video-editor-ai.js"],
  ["web/video-editor-mentions.js", "apps/web/src/services/video-editor-mentions.js"],
  ["scripts/openreel-video-editor-mentions.d.ts", "apps/web/src/services/video-editor-mentions.d.ts"],
  ["scripts/openreel-tab-audio-mentions.tsx", "apps/web/src/components/editor/chat/MediaMentions.tsx"],
  ["scripts/openreel-tab-audio-collab.ts", "apps/web/src/services/tab-audio-collab.ts"],
  ["web/video-agent.js", "apps/web/src/services/video-agent.js"],
  ["scripts/openreel-tab-audio-agent.ts", "apps/web/src/services/tab-audio-agent.ts"],
  ["scripts/openreel-tab-audio-agent-ui.ts", "apps/web/src/services/tab-audio-agent-ui.ts"],
  ["scripts/openreel-tab-audio-agent-button.tsx", "apps/web/src/components/ConnectAgentButton.tsx"],
  ["scripts/openreel-tab-audio-cloud.ts", "apps/web/src/services/tab-audio-cloud.ts"],
  ["scripts/openreel-tab-audio-cloud-dialog.tsx", "apps/web/src/components/TabAudioCloudDialog.tsx"],
  ["scripts/openreel-tab-audio-comfy.tsx", "apps/web/src/components/TabAudioComfy.tsx"],
  ["scripts/openreel-tab-audio-creative.tsx", "apps/web/src/components/TabAudioCreative.tsx"],
  ["scripts/openreel-tab-audio-creative-ui.d.ts", "apps/web/src/services/tab-audio-creative-ui.d.ts"],
  ["scripts/openreel-video-editor-creative-tools.d.ts", "apps/web/src/services/video-editor-creative-tools.d.ts"],
  ["scripts/openreel-tab-audio-videoagent.tsx", "apps/web/src/components/TabAudioVideoAgent.tsx"],
  ["scripts/openreel-tab-audio-videoagent.test.ts", "apps/web/src/components/TabAudioVideoAgent.test.ts"],
  ["scripts/openreel-tab-audio-videoagent-ui.d.ts", "apps/web/src/services/tab-audio-videoagent-ui.d.ts"],
  ["scripts/openreel-video-editor-videoagent.d.ts", "apps/web/src/services/video-editor-videoagent.d.ts"],
  ["scripts/openreel-tab-audio-tickets.ts", "apps/web/src/services/tab-audio-tickets.ts"],
  ["scripts/openreel-tab-audio-workspaces.d.ts", "apps/web/src/services/tab-audio-workspaces.d.ts"],
  ["scripts/openreel-tab-audio-account.css", "apps/web/src/components/editor/tab-audio-account.css"],
  ["scripts/openreel-chrome.tsx", "apps/web/src/services/tab-audio-chrome.tsx"],
  ["scripts/openreel-chat-pip.ts", "apps/web/src/services/tab-audio-chat-pip.ts"],
  ["scripts/openreel-minimal-media.tsx", "apps/web/src/services/tab-audio-minimal-media.tsx"],
  ["scripts/openreel-minimal.css", "apps/web/src/components/editor/tab-audio-minimal.css"],
];
const accountBridge = "web/account.js";
const accountPanelBridge = "web/openreel-account.jsx";
const ticketBridge = "web/openreel-tickets.jsx";
const workspaceBridge = "web/openreel-workspaces.jsx";
const shellBridge = "web/video-editor-shell.js";
const creativeBridge = "web/video-editor-creative-tools.js";
const videoAgentBridge = "web/video-editor-videoagent.js";
const patches = ["openreel-tab-audio.patch", "openreel-tab-audio-transcribe.patch", "openreel-tab-audio-mentions.patch",
  "openreel-tab-audio-tickets.patch", "openreel-tab-audio-account.patch",
  "openreel-tab-audio-editor-ai.patch", "openreel-tab-audio-shell.patch", "openreel-tab-audio-vision.patch",
  "openreel-tab-audio-comfy.patch", "openreel-tab-audio-timeline-drop.patch",
  "openreel-tab-audio-text-ux.patch", "openreel-zh-copy.patch", "openreel-minimal.patch",
  "openreel-tab-audio-turn-recovery.patch", "openreel-tab-audio-managed-ai.patch",
  "openreel-tab-audio-timeline-tasks.patch", "openreel-tab-audio-workspaces.patch",
  "openreel-tab-audio-creative.patch", "openreel-tab-audio-videoagent.patch",
  "openreel-tab-audio-voicestudio.patch"].map(file => join(import.meta.dirname, file));
const digest = createHash("sha256");
for (const file of [import.meta.filename, ...patches, ...overlays.map(([file]) => join(root, file)),
  ...[accountBridge, accountPanelBridge, "web/account-panel.jsx", "web/account-navigation.js",
    "web/account-session.js", "web/qa-session.js", "web/react-bits/ShinyText.jsx",
    "worker/auth.js", ticketBridge, "web/tickets.jsx", shellBridge, creativeBridge,
    workspaceBridge, "web/video-editor-workspaces.jsx", "web/video-editor-workspaces.js",
    "web/openreel-creative.jsx", "web/video-editor-creative-encode.js", "web/video-editor-custom-effects.js", "web/video-editor-3d.js", "web/video-editor-maps.js",
    "web/openreel-videoagent.jsx", "web/openreel-voicestudio.jsx", videoAgentBridge,
    "web/theme.js", "web/comfy-graph.js", "web/openreel-comfy.jsx", "web/openreel-minimal.jsx", "web/openreel-timeline-tasks.jsx", "web/video-editor-comfy.js", "package-lock.json"].map(file => join(root, file))]) {
  digest.update(readFileSync(file));
}
const key = digest.digest("hex");
const stamp = join(build, "stamp");
if (existsSync(stamp) && readFileSync(stamp, "utf8") === key && existsSync(join(output, "index.html"))) {
  console.log("OpenReel editor assets are up to date.");
  process.exit(0);
}

function run(command, args, cwd = build) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

mkdirSync(build, { recursive: true });
const archive = join(build, `openreel-${revision}.tar.gz`);
if (!existsSync(archive)) {
  run("curl", ["-fsSL", "--retry", "2", "-o", `${archive}.part`,
    `https://codeload.github.com/Augani/openreel-video/tar.gz/${revision}`]);
  renameSync(`${archive}.part`, archive);
}
if (createHash("sha256").update(readFileSync(archive)).digest("hex") !== archiveSha256) {
  rmSync(archive);
  throw new Error("OpenReel source archive checksum did not match the pinned revision.");
}
const source = join(build, revision);
rmSync(source, { recursive: true, force: true });
mkdirSync(source, { recursive: true });
run("tar", ["-xzf", archive, "--strip-components=1", "-C", source]);
for (const [from, to] of overlays) copyFileSync(join(root, from), join(source, to));
run(join(root, "node_modules/.bin/esbuild"), [
  `tab-audio-account=${accountBridge}`, `tab-audio-account-panel=${accountPanelBridge}`,
  "tab-audio-comfy-ui=web/openreel-comfy.jsx",
  "tab-audio-voicestudio-ui=web/openreel-voicestudio.jsx",
  "tab-audio-creative-ui=web/openreel-creative.jsx",
  "tab-audio-videoagent-ui=web/openreel-videoagent.jsx",
  `video-editor-videoagent=${videoAgentBridge}`,
  "tab-audio-minimal-ui=web/openreel-minimal.jsx",
  "tab-audio-timeline-task-ui=web/openreel-timeline-tasks.jsx",
  "--bundle", "--splitting", "--format=esm", "--jsx=automatic", "--external:react", "--external:react-dom",
  `--outdir=${join(source, "apps/web/src/services")}`], root);
run(join(root, "node_modules/.bin/esbuild"), [ticketBridge, "--bundle", "--format=esm", "--jsx=automatic",
  "--external:react", "--external:react-dom",
  `--outfile=${join(source, "apps/web/src/services/tab-audio-ticket-dialog.js")}`], root);
run(join(root, "node_modules/.bin/esbuild"), [workspaceBridge, "--bundle", "--format=esm", "--jsx=automatic",
  "--external:react", "--external:react-dom", "--banner:js=/* eslint-disable */",
  `--outfile=${join(source, "apps/web/src/services/tab-audio-workspaces.js")}`], root);
run(join(root, "node_modules/.bin/esbuild"), [shellBridge, "--bundle", "--format=esm",
  `--outfile=${join(source, "apps/web/src/services/video-editor-shell.js")}`], root);
run(join(root, "node_modules/.bin/esbuild"), [creativeBridge, "--bundle", "--format=esm",
  `--outfile=${join(source, "apps/web/src/services/video-editor-creative-tools.js")}`], root);
for (const patch of patches) run("patch", ["-p1", "-i", patch], source);
const pnpm = (...args) => run("npx", ["--yes", "--package=pnpm@11.7.0", "--", "pnpm", ...args], source);
pnpm("--filter", "@openreel/web...", "install", "--frozen-lockfile", "--ignore-scripts");
pnpm("--filter", "@openreel/core", "build:wasm");
run(process.execPath, ["--max-old-space-size=4096", "node_modules/vite/bin/vite.js", "build", "--base=/video/editor/"],
  join(source, "apps/web"));

const assets = join(source, "apps/web/dist");
copyFileSync(join(source, "LICENSE"), join(assets, "LICENSE"));
let count = 0;
let total = 0;
for (const file of readdirSync(assets, { recursive: true, withFileTypes: true })) {
  if (!file.isFile()) continue;
  const path = join(file.parentPath, file.name);
  const { size } = statSync(path);
  if (size > 25 * 1024 * 1024) throw new Error(`OpenReel asset exceeds the Workers 25 MiB limit: ${path}`);
  count++;
  total += size;
}
if (count >= 20_000) throw new Error("OpenReel exceeds the Workers Free plan's static asset count limit.");
rmSync(output, { recursive: true, force: true });
renameSync(assets, output);
writeFileSync(stamp, key);
console.log(`OpenReel editor: ${count} assets, ${total} bytes.`);

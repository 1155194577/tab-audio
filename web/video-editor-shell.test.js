import assert from "node:assert/strict";
import { test } from "node:test";
import { bootShell, copyIntoShell, readShellFile, resetShellForTests, runShell, ShellOutput, shellPath, shellSupportError, starterWorkspace, stripTerminal } from "./video-editor-shell.js";

function fakeContainer({ exit = Promise.resolve(0), chunks = ["hello\n"], files = new Map() } = {}) {
  const listeners = { "server-ready": new Set(), port: new Set() };
  const container = {
    spawned: [], killed: 0, mounted: null, exported: 0, files,
    on(event, listener) { listeners[event].add(listener); return () => listeners[event].delete(listener); },
    emit(event, ...args) { for (const listener of [...listeners[event]]) listener(...args); },
    async mount(tree) { this.mounted = tree; },
    async export() { this.exported++; return new Uint8Array([1, 2, 3]); },
    async spawn(command, args, options) {
      this.spawned.push({ command, args, options });
      return {
        exit, kill: () => { this.killed++; },
        output: new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } }),
      };
    },
    fs: {
      async mkdir(path) { files.set(`${path}/`, null); },
      async writeFile(path, data) { files.set(path, data); },
      async readFile(path) { if (!files.has(path)) throw new Error("ENOENT"); return files.get(path); },
    },
  };
  return container;
}

const stateFor = container => {
  const saved = [];
  return { saved, state: { container, servers: new Map(), storage: { save: async snapshot => { saved.push(snapshot); } }, background: null } };
};

test("shell paths stay inside the workspace", () => {
  assert.equal(shellPath("./out/a.mp4"), "out/a.mp4");
  assert.equal(shellPath("/home/project/media/clip.mp4"), "media/clip.mp4");
  assert.equal(shellPath("slides/../out/x.png"), "out/x.png");
  assert.equal(shellPath(undefined, "media/x.wav"), "media/x.wav");
  assert.throws(() => shellPath("../etc/passwd"), /inside the shell workspace/);
  assert.throws(() => shellPath("/etc/passwd"), /inside the shell workspace/);
});

test("terminal output is cleaned and capped with head and tail", () => {
  assert.equal(stripTerminal("\x1b[32mok\x1b[0m\r\n10%\r50%\rdone\n"), "ok\ndone\n");
  const output = new ShellOutput(4096);
  output.push("A".repeat(3000));
  for (let i = 0; i < 50; i++) output.push("B".repeat(1000));
  output.push("END");
  const { output: text, truncated } = output.text();
  assert.equal(truncated, true);
  assert.ok(text.startsWith("A".repeat(2048)));
  assert.ok(text.endsWith("END"));
  assert.ok(text.length < 4200);
});

test("the shell refuses to boot without cross-origin isolation", async () => {
  resetShellForTests();
  assert.match(shellSupportError({ isSecureContext: true, crossOriginIsolated: false }), /cross-origin isolated/);
  await assert.rejects(bootShell({ scope: { isSecureContext: true, crossOriginIsolated: false }, load: async () => assert.fail("loaded") }), /cross-origin isolated/);
  resetShellForTests();
});

test("only one tab runs the shell, because tabs share one saved workspace", async () => {
  resetShellForTests();
  const held = new Set();
  const locks = { request: async (name, options, callback) => {
    const lock = held.has(name) ? null : (held.add(name), { name });
    try { return await callback(lock); } finally { if (lock) held.delete(name); }
  } };
  const scope = { isSecureContext: true, crossOriginIsolated: true, navigator: { locks } };
  const WebContainer = { boot: async () => fakeContainer() };
  await bootShell({ scope, load: async () => ({ WebContainer }), storage: { load: async () => undefined } });
  resetShellForTests();
  await assert.rejects(bootShell({ scope, load: async () => assert.fail("loaded"), storage: { load: async () => undefined } }), /another Tab Audio editor tab/);
  held.clear();
  resetShellForTests();
  await assert.rejects(bootShell({ scope, load: async () => { throw new Error("offline"); }, storage: { load: async () => undefined } }), /offline/);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(held.size, 0, "a failed boot releases the lock for other tabs");
  resetShellForTests();
});

test("boot uses credentialless COEP and mounts the saved workspace or the Open Slide starter", async () => {
  resetShellForTests();
  const container = fakeContainer();
  let options;
  const WebContainer = { boot: async value => { options = value; return container; } };
  await bootShell({ scope: { isSecureContext: true, crossOriginIsolated: true }, load: async () => ({ WebContainer }), storage: { load: async () => undefined } });
  assert.deepEqual(options, { coep: "credentialless", workdirName: "project" });
  assert.match(JSON.parse(container.mounted["package.json"].file.contents).dependencies["@open-slide/core"], /^\^2\./);
  assert.ok(container.mounted.slides.directory.welcome.directory["index.tsx"].file.contents.includes("satisfies Page[]"));
  resetShellForTests();
  const saved = new Uint8Array([9]);
  const second = fakeContainer();
  await bootShell({ scope: { isSecureContext: true, crossOriginIsolated: true }, load: async () => ({ WebContainer: { boot: async () => second } }), storage: { load: async () => saved } });
  assert.equal(second.mounted, saved);
  resetShellForTests();
  assert.ok(starterWorkspace()["AGENTS.md"].file.contents.includes("slide-authoring/SKILL.md"));
});

test("run_shell runs through jsh, reports the exit code and saves the workspace", async () => {
  const container = fakeContainer({ exit: Promise.resolve(2), chunks: ["\x1b[31mfail\x1b[0m\n"] });
  const { state, saved } = stateFor(container);
  const result = await runShell({ command: "npm run build", cwd: "slides" }, { boot: async () => state });
  assert.equal(result.ok, true);
  assert.equal(result.data.exitCode, 2);
  assert.equal(result.data.output, "fail\n");
  assert.deepEqual(container.spawned[0].args, ["-c", "npm run build"]);
  assert.equal(container.spawned[0].options.cwd, "slides");
  assert.equal(saved.length, 1);
});

test("run_shell kills a command at its timeout", async () => {
  const container = fakeContainer({ exit: new Promise(() => {}) });
  const { state } = stateFor(container);
  const result = await runShell({ command: "sleep 99", timeoutSeconds: 1 }, { boot: async () => state });
  assert.equal(result.data.timedOut, true);
  assert.equal(result.data.exitCode, null);
  assert.equal(container.killed, 1);
});

test("run_shell cancels with the chat", async () => {
  const container = fakeContainer({ exit: new Promise(() => {}) });
  const { state } = stateFor(container);
  const controller = new AbortController();
  const running = runShell({ command: "sleep 99" }, { boot: async () => state, signal: controller.signal });
  setTimeout(() => controller.abort(new Error("Edit cancelled")), 20);
  await assert.rejects(running, /cancelled/);
  assert.equal(container.killed, 1);
});

test("background commands return the preview URL once the server is ready and save the workspace when they exit", async () => {
  let finish;
  const container = fakeContainer({ exit: new Promise(resolve => { finish = resolve; }) });
  const { saved, state } = stateFor(container);
  container.on("server-ready", (port, url) => state.servers.set(port, url));
  setTimeout(() => container.emit("server-ready", 5173, "https://preview.example"), 20);
  const result = await runShell({ command: "npm run dev", background: true }, { boot: async () => state });
  assert.equal(result.data.running, true);
  assert.deepEqual(result.data.previewUrls, [{ port: 5173, url: "https://preview.example" }]);
  assert.equal(container.killed, 0);
  assert.ok(state.background);
  assert.equal(saved.length, 0);
  finish(0);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(state.background, null);
  assert.equal(saved.length, 1);
});

test("files move between the editor and the shell workspace", async () => {
  const container = fakeContainer();
  const { state } = stateFor(container);
  const boot = async () => state;
  const copied = await copyIntoShell(new Blob(["abc"]), "media/clip.mp4", { boot });
  assert.deepEqual(copied, { path: "media/clip.mp4", bytes: 3 });
  assert.deepEqual([...container.files.get("media/clip.mp4")], [97, 98, 99]);
  const file = await readShellFile("/home/project/media/clip.mp4", "My: clip.mp4", { boot });
  assert.equal(file.name, "My- clip.mp4");
  assert.equal(file.type, "video/mp4");
  await assert.rejects(readShellFile("notes.txt", undefined, { boot }), /video, audio or image/);
  await assert.rejects(readShellFile("out/missing.png", undefined, { boot }), /No file at out\/missing.png/);
});

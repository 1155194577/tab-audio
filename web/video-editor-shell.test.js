import assert from "node:assert/strict";
import { test } from "node:test";
import { bootShell, copyIntoShell, readShellFile, resetShellForTests, runShell, ShellOutput, shellPath, shellSupportError, starterWorkspace, stripTerminal, writeShellFile } from "./video-editor-shell.js";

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
  assert.equal(shellPath("/home/node/project/out.mp4"), "out.mp4");
  assert.equal(shellPath("project.mp4"), "project.mp4");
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
  assert.deepEqual(copied, { path: "media/clip.mp4", bytes: 3, sandbox: "browser" });
  assert.deepEqual([...container.files.get("media/clip.mp4")], [97, 98, 99]);
  const file = await readShellFile("/home/project/media/clip.mp4", "My: clip.mp4", { boot });
  assert.equal(file.name, "My- clip.mp4");
  assert.equal(file.type, "video/mp4");
  await assert.rejects(readShellFile("notes.txt", undefined, { boot }), /video, audio or image/);
  await assert.rejects(readShellFile("out/missing.png", undefined, { boot }), /No file at out\/missing.png/);
});

test("write_shell_file sends UTF-8 text and empty files to the server without running commands", async () => {
  resetShellForTests();
  const boot = async () => assert.fail("no fallback");
  const path = "slides/my deck/index.tsx";
  for (const content of ["  雪\r\n`hello ${world}`\nEOF\n", ""]) {
    const server = async (url, { method, body }) => {
      assert.equal(url, "/api/video-editor-shell/files?path=slides%2Fmy%20deck%2Findex.tsx");
      assert.equal(method, "PUT");
      assert.deepEqual(new Uint8Array(await body.arrayBuffer()), new TextEncoder().encode(content));
      return Response.json({ path, bytes: body.size });
    };
    const result = await writeShellFile({ path, content }, { boot, server });
    assert.deepEqual(result, { ok: true, summary: `Wrote ${path}`, data: { path, bytes: Buffer.byteLength(content), sandbox: "server" } });
  }
});

test("write_shell_file falls back to the browser, creates directories, and saves overwrites", async () => {
  resetShellForTests();
  const container = fakeContainer();
  const { state, saved } = stateFor(container);
  const boot = async () => state;
  const server = async () => Response.json({ unavailable: true }, { status: 503 });
  const path = "slides/demo/index.tsx";
  const content = "\n export default [];\r\n ";
  assert.equal((await writeShellFile({ path, content }, { boot, server })).data.sandbox, "browser");
  assert.ok(container.files.has("slides/demo/"));
  assert.deepEqual(container.files.get(path), new TextEncoder().encode(content));
  await writeShellFile({ path, content: "" }, { boot, server });
  assert.equal(container.files.get(path).byteLength, 0);
  assert.equal(saved.length, 2);
  assert.deepEqual(container.spawned, []);
  await assert.rejects(writeShellFile({ path: "../outside", content }, { boot, server }), /inside the shell workspace/);
  resetShellForTests();
});

test("browser text writes reject paths excluded from snapshots", async () => {
  for (const dir of ["node_modules", "dist", "media", ".cache"]) {
    await assert.rejects(writeShellFile({ path: `${dir}/demo.txt`, content: "hello" }, { boot: async () => assert.fail("no browser write") }), /does not save.*Write to another path/);
  }
});

test("the server sandbox runs commands and moves files first", async () => {
  resetShellForTests();
  const calls = [];
  const server = async (path, init) => {
    calls.push([path, init.method, init.body]);
    if (path === "/api/video-editor-shell/run") return Response.json({ ok: true, summary: "Exited with code 0", data: { sandbox: "server", exitCode: 0, output: "v22\n" } });
    if (init.method === "PUT") return Response.json({ path: "/home/node/project/media/clip.mp4", bytes: 3 });
    return new Response("abc", { headers: { "Content-Type": "application/octet-stream" } });
  };
  const boot = async () => assert.fail("The browser shell should not boot while the server works.");
  const result = await runShell({ command: " node -v ", cwd: "./slides", timeoutSeconds: 5000 }, { server, boot });
  assert.equal(result.data.sandbox, "server");
  assert.equal(calls[0][0], "/api/video-editor-shell/run");
  assert.deepEqual(JSON.parse(calls[0][2]), { command: "node -v", timeoutSeconds: 600, background: false, cwd: "slides" });
  assert.deepEqual(await copyIntoShell(new Blob(["abc"]), "media/clip.mp4", { server, boot }), { path: "media/clip.mp4", bytes: 3, sandbox: "server" });
  assert.equal(calls[1][0], "/api/video-editor-shell/files?path=media%2Fclip.mp4");
  const file = await readShellFile("out/a b.png", undefined, { server, boot });
  assert.equal(calls[2][0], "/api/video-editor-shell/files?path=out%2Fa%20b.png");
  assert.equal(file.type, "image/png");
  assert.equal(await file.text(), "abc");
});

test("server errors about the command are reported without falling back", async () => {
  resetShellForTests();
  const server = async () => Response.json({ error: "The shell workspace is over its 2 GiB limit." });
  await assert.rejects(runShell({ command: "ls" }, { server, boot: async () => assert.fail("no fallback") }), /2 GiB/);
  const missing = async () => Response.json({ error: "out/x.png is not a file in the shell workspace." }, { status: 404 });
  await assert.rejects(readShellFile("out/x.png", undefined, { server: missing, boot: async () => assert.fail("no fallback") }), /not a file/);
});

test("an unavailable server falls back to the browser shell and is skipped for a minute", async () => {
  for (const failure of [
    async () => { throw new TypeError("Failed to fetch"); },
    async () => Response.json({ error: "The server shell is unreachable.", unavailable: true }, { status: 503 }),
    async () => Response.json({ error: "Sign in required" }, { status: 401 }),
  ]) {
    resetShellForTests();
    let serverCalls = 0;
    const server = async (...args) => { serverCalls++; return failure(...args); };
    const container = fakeContainer({ exit: Promise.resolve(0), chunks: ["ok\n"] });
    const { state } = stateFor(container);
    const first = await runShell({ command: "node -v" }, { server, boot: async () => state });
    assert.equal(first.data.sandbox, "browser");
    assert.equal(first.data.output, "ok\n");
    const copied = await copyIntoShell(new Blob(["abc"]), "media/clip.mp4", { server, boot: async () => state });
    assert.equal(copied.sandbox, "browser");
    assert.equal(serverCalls, 1);
  }
  resetShellForTests();
});

test("cancelling a server command does not fall back to the browser shell", async () => {
  resetShellForTests();
  const controller = new AbortController();
  const server = (path, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  const running = runShell({ command: "sleep 99" }, { server, signal: controller.signal, boot: async () => assert.fail("no fallback") });
  controller.abort(new Error("Edit cancelled"));
  await assert.rejects(running, /cancelled/);
});

test("the server starter workspace describes the Linux sandbox", () => {
  const guide = starterWorkspace("server")["AGENTS.md"].file.contents;
  assert.match(guide, /FFmpeg, Python 3/);
  assert.doesNotMatch(guide, /no FFmpeg/);
  for (const runtime of ["browser", "server"]) {
    assert.match(starterWorkspace(runtime)["AGENTS.md"].file.contents, /write_shell_file.*heredocs or echo redirects/);
  }
});

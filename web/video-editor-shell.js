export const shellWorkdir = "project";
export const shellOutputLimit = 12 * 1024;
export const shellFileLimit = 100 * 1024 * 1024;
const snapshotLimit = 64 * 1024 * 1024;
const snapshotExcludedDirs = ["node_modules", "dist", "media", ".cache"];
const outputHead = 2 * 1024;
const backgroundWait = 30_000;

const mediaTypes = {
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", flac: "audio/flac", opus: "audio/ogg",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif",
};

const starterSlide = `import type { Page, SlideMeta } from '@open-slide/core';

const Cover: Page = () => (
  <div style={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center', background: '#0f172a', color: '#f8fafc', fontFamily: 'system-ui', fontSize: 96 }}>
    Tab Audio
  </div>
);

export const meta: SlideMeta = { title: 'Welcome', createdAt: '2026-12-14T00:00:00Z' };
export default [Cover] satisfies Page[];
`;

const runtimes = {
  browser: {
    about: "This is a browser WebContainer (Node.js, npm, jsh). It has no FFmpeg, Python or native binaries.",
    preview: "`npm run dev` (background) serves a live preview URL.",
  },
  server: {
    about: "This is a Linux sandbox on Tab Audio's server (bash, Node.js 22, npm, FFmpeg, Python 3 with `pip install --user`). It has no root access, and its ports are not reachable from the browser.",
    preview: "Its dev server is not reachable from the editor, so build decks instead of serving them.",
  },
};

const agentGuide = runtime => `# Tab Audio shell workspace

${runtimes[runtime].about}

- Use \`write_shell_file\` with a workspace-relative path and the complete file content to create or overwrite text files. Do not use shell heredocs or echo redirects for this.

## Open Slide

- Run \`npm install\` once, then read \`node_modules/@open-slide/core/skills/slide-authoring/SKILL.md\` before writing slides.
- Other skills: create-slide, create-theme, apply-comments and current-slide under \`node_modules/@open-slide/core/skills/\`.
- Put each deck in \`slides/<kebab-case-id>/index.tsx\`; the default export is a non-empty array of zero-prop React page components.
- Use only react and web APIs in slides. Do not change package.json or open-slide.config.ts.
- \`npm run build\` checks and builds every deck. ${runtimes[runtime].preview}

## Editor media

- copy_media_to_shell copies editor media into \`media/\`.
- import_shell_file adds a video, audio or image file from this workspace to the editor media library.
`;

export function starterWorkspace(runtime = "browser") {
  const file = contents => ({ file: { contents } });
  return {
    "package.json": file(JSON.stringify({
      name: "tab-audio-shell", private: true, type: "module",
      scripts: { dev: "open-slide dev", build: "open-slide build", preview: "open-slide preview" },
      dependencies: { "@open-slide/core": "^2.6.0", react: "^19.2.8", "react-dom": "^19.2.8" },
    }, null, 2) + "\n"),
    "open-slide.config.ts": file("import type { OpenSlideConfig } from '@open-slide/core';\n\nconst openSlideConfig: OpenSlideConfig = {};\n\nexport default openSlideConfig;\n"),
    "tsconfig.json": file(JSON.stringify({
      compilerOptions: { target: "ES2022", lib: ["ES2022", "DOM", "DOM.Iterable"], module: "ESNext", moduleResolution: "bundler",
        jsx: "react-jsx", resolveJsonModule: true, isolatedModules: true, strict: true, noEmit: true, skipLibCheck: true, types: ["@open-slide/core/env"] },
      include: ["slides/**/*", "open-slide.config.ts"],
    }, null, 2) + "\n"),
    "AGENTS.md": file(agentGuide(runtime)),
    slides: { directory: { welcome: { directory: { "index.tsx": file(starterSlide) } } } },
    media: { directory: {} },
  };
}

export function shellSupportError(scope = globalThis) {
  if (!scope.isSecureContext) return "The shell needs an HTTPS page.";
  if (!scope.crossOriginIsolated) return "The shell needs a cross-origin isolated page. Reload the editor in Chrome or Edge.";
  return null;
}

export function stripTerminal(text) {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[()][A-Za-z0-9]|\x1b[=>78]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[^\n\r]*\r(?!\n)/g, "");
}

export class ShellOutput {
  constructor(limit = shellOutputLimit) { this.limit = limit; this.head = ""; this.tail = ""; this.omitted = 0; }
  push(chunk) {
    if (this.head.length < outputHead) {
      const room = outputHead - this.head.length;
      this.head += chunk.slice(0, room);
      chunk = chunk.slice(room);
    }
    this.tail += chunk;
    const keep = this.limit - outputHead;
    if (this.tail.length > keep * 2) {
      this.omitted += this.tail.length - keep;
      this.tail = this.tail.slice(-keep);
    }
  }
  text() {
    const keep = this.limit - outputHead;
    let tail = this.tail, omitted = this.omitted;
    if (tail.length > keep) { omitted += tail.length - keep; tail = tail.slice(-keep); }
    const raw = omitted ? `${this.head}\n... [${omitted} characters omitted] ...\n${tail}` : this.head + tail;
    return { output: stripTerminal(raw), truncated: omitted > 0 };
  }
}

export function shellPath(path, fallback) {
  if (path === undefined || path === "") {
    if (fallback === undefined) throw new Error("Give a path inside the shell workspace.");
    path = fallback;
  }
  if (typeof path !== "string" || path.length > 500 || path.includes("\0")) throw new Error("The shell path is invalid.");
  let relative = path.replace(/^\/home\/(?:node\/)?project(?:\/|$)/, "").replace(/^(?:\.\/)+/, "");
  if (relative.startsWith("/")) throw new Error("Use a path inside the shell workspace, such as out/video.mp4.");
  const parts = [];
  for (const part of relative.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) throw new Error("Use a path inside the shell workspace, such as out/video.mp4.");
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/") || ".";
}

export function shellMediaType(path) {
  return mediaTypes[path.split(".").pop()?.toLowerCase() ?? ""] ?? null;
}

export function safeFileName(name) {
  const cleaned = String(name).normalize("NFC").replace(/[\\/:*?"<>|\0-\x1f]+/g, "-").replace(/^\.+/, "").trim();
  return cleaned.slice(0, 120) || "media";
}

export function snapshotStorage(indexedDB = globalThis.indexedDB) {
  const open = () => new Promise((resolve, reject) => {
    const request = indexedDB.open("tab-audio-shell", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("snapshots");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const run = async (mode, action) => {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const request = action(db.transaction("snapshots", mode).objectStore("snapshots"));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  };
  return {
    load: () => run("readonly", store => store.get("workspace")),
    save: snapshot => run("readwrite", store => store.put(snapshot, "workspace")),
  };
}

let shell = null;
let shellLock = null;

// Every tab saves to one IndexedDB snapshot, so only one tab may run the shell.
function holdShellLock(scope) {
  const locks = scope.navigator?.locks;
  if (!locks) return Promise.resolve(() => {});
  shellLock ??= new Promise((resolve, reject) => {
    locks.request("tab-audio-shell", { ifAvailable: true }, lock => {
      if (!lock) return resolve(null);
      return new Promise(release => resolve(release));
    }).catch(reject);
  });
  return shellLock.then(release => {
    if (release) return release;
    shellLock = null;
    throw new Error("The shell is already open in another Tab Audio editor tab. Close that tab or use the shell there.");
  });
}

export function bootShell({ load = () => import("@webcontainer/api"), storage = snapshotStorage(), scope = globalThis } = {}) {
  shell ??= (async () => {
    const error = shellSupportError(scope);
    if (error) throw new Error(error);
    const release = await holdShellLock(scope);
    let container;
    try {
      const { WebContainer } = await load();
      container = await WebContainer.boot({ coep: "credentialless", workdirName: shellWorkdir });
    } catch (bootError) {
      shellLock = null;
      release();
      throw bootError;
    }
    const servers = new Map();
    container.on("server-ready", (port, url) => servers.set(port, url));
    container.on("port", (port, type) => { if (type === "close") servers.delete(port); });
    const snapshot = await storage.load().catch(() => null);
    try {
      await container.mount(snapshot ?? starterWorkspace());
    } catch {
      await container.mount(starterWorkspace());
    }
    return { container, servers, storage, background: null };
  })();
  shell.catch(() => { shell = null; });
  return shell;
}

export function resetShellForTests() { shell = null; shellLock = null; serverDownUntil = 0; }

// The server sandbox is primary; when it is unreachable the browser WebContainer takes over for a minute.
const serverRetry = 60_000;
let serverDownUntil = 0;

class ServerUnavailable extends Error {}

async function callServer(server, path, init) {
  if (!server || Date.now() < serverDownUntil) throw new ServerUnavailable();
  let response, body;
  try {
    response = await server(`/api/video-editor-shell/${path}`, init);
    if (response.status === 401 || response.status >= 500) throw new ServerUnavailable();
    body = response.headers.get("Content-Type")?.includes("json") ? await response.json() : null;
    if (body?.unavailable) throw new ServerUnavailable();
  } catch (error) {
    init.signal?.throwIfAborted();
    serverDownUntil = Date.now() + serverRetry;
    throw error instanceof ServerUnavailable ? error : new ServerUnavailable();
  }
  if (body?.error) throw new Error(body.error);
  return body ?? response;
}

async function withServer(server, path, init, fallback) {
  try {
    return await callServer(server, path, init);
  } catch (error) {
    if (error instanceof ServerUnavailable) return fallback();
    throw error;
  }
}

async function saveSnapshot(state) {
  try {
    const snapshot = await state.container.export(".", { format: "binary", excludes: snapshotExcludedDirs.map(dir => `${dir}/**`) });
    if (snapshot.byteLength <= snapshotLimit) await state.storage.save(snapshot);
  } catch {
    // The workspace still runs when browser storage is full or unavailable.
  }
}

const delay = (ms, signal) => new Promise(resolve => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

function previewUrls(state) {
  return [...state.servers].map(([port, url]) => ({ port, url }));
}

export async function runShell(args, { signal, boot = bootShell, server } = {}) {
  const command = typeof args.command === "string" ? args.command.trim() : "";
  if (!command || command.length > 4000) throw new Error("Give a shell command of up to 4000 characters.");
  const timeoutSeconds = Math.min(600, Math.max(1, Math.round(Number(args.timeoutSeconds ?? 60)) || 60));
  const background = args.background === true;
  const cwd = args.cwd === undefined ? undefined : shellPath(args.cwd);
  const request = { command, timeoutSeconds, background, ...(cwd && cwd !== "." ? { cwd } : {}) };
  return withServer(server, "run", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request), signal,
  }, () => runBrowserShell(request, { signal, boot }));
}

async function runBrowserShell({ command, timeoutSeconds, background, cwd }, { signal, boot }) {
  const state = await boot();
  signal?.throwIfAborted();
  if (background && state.background) {
    state.background.kill();
    state.background = null;
  }
  const started = Date.now();
  const process = await state.container.spawn("jsh", ["-c", command], {
    ...(cwd ? { cwd } : {}),
    terminal: { cols: 160, rows: 40 },
    env: { CI: "1", NO_COLOR: "1", FORCE_COLOR: "0", npm_config_progress: "false", npm_config_fund: "false", npm_config_audit: "false" },
  });
  const output = new ShellOutput();
  const reading = process.output.pipeTo(new WritableStream({ write: chunk => output.push(chunk) })).catch(() => undefined);
  const servers = state.servers.size;
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  let outcome;
  try {
    const waits = [
      process.exit.then(code => ({ code })),
      delay(background ? Math.min(backgroundWait, timeoutSeconds * 1000) : timeoutSeconds * 1000, stop.signal).then(() => ({ timedOut: true })),
    ];
    if (background) {
      waits.push(new Promise(resolve => {
        const unsubscribe = state.container.on("server-ready", () => { unsubscribe(); resolve({ ready: true }); });
        stop.signal.addEventListener("abort", () => unsubscribe(), { once: true });
      }));
    }
    outcome = await Promise.race(waits);
  } finally {
    stop.abort();
    signal?.removeEventListener("abort", onAbort);
  }
  if (signal?.aborted) {
    process.kill();
    signal.throwIfAborted();
  }
  const running = background && outcome.code === undefined;
  if (running) {
    state.background = process;
    process.exit.finally(() => {
      if (state.background === process) state.background = null;
      return saveSnapshot(state);
    });
    await delay(500);
  } else if (outcome.timedOut) {
    process.kill();
  }
  if (!running) await Promise.race([reading, delay(250)]);
  const { output: text, truncated } = output.text();
  if (!running) await saveSnapshot(state);
  const exitCode = outcome.code ?? null;
  const urls = previewUrls(state);
  const summary = running ? `Started in the background${state.servers.size > servers ? "; preview ready" : ""}`
    : outcome.timedOut ? `Stopped after ${timeoutSeconds}s timeout`
    : `Exited with code ${exitCode}`;
  return {
    ok: true,
    summary,
    data: { sandbox: "browser", exitCode, timedOut: Boolean(outcome.timedOut && !running), running, durationMs: Date.now() - started, output: text, truncated,
      ...(urls.length ? { previewUrls: urls } : {}) },
  };
}

export async function copyIntoShell(blob, path, { boot = bootShell, server } = {}) {
  if (blob.size > shellFileLimit) throw new Error("The shell copies files up to 100 MB.");
  const target = shellPath(path);
  return putShellFile(blob, target, { boot, server });
}

export async function writeShellFile({ path, content }, { signal, boot = bootShell, server } = {}) {
  signal?.throwIfAborted();
  const target = shellPath(path);
  if (target === ".") throw new Error("Give a file path inside the shell workspace.");
  if (typeof content !== "string") throw new Error("Give the file content as text.");
  const blob = new Blob([content]);
  if (blob.size > shellFileLimit) throw new Error("The shell writes files up to 100 MB.");
  const data = await putShellFile(blob, target, { signal, boot, server, persist: true });
  return { ok: true, summary: `Wrote ${target}`, data };
}

async function putShellFile(blob, target, { signal, boot, server, persist }) {
  return withServer(server, `files?path=${encodeURIComponent(target)}`, {
    method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: blob, signal,
  }, async () => {
    signal?.throwIfAborted();
    if (persist && snapshotExcludedDirs.includes(target.split("/")[0])) {
      throw new Error(`The browser workspace does not save files under ${snapshotExcludedDirs.map(dir => `${dir}/`).join(", ")}. Write to another path such as slides/ or out/.`);
    }
    const state = await boot();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    signal?.throwIfAborted();
    const parent = target.includes("/") ? target.slice(0, target.lastIndexOf("/")) : "";
    if (parent) await state.container.fs.mkdir(parent, { recursive: true });
    signal?.throwIfAborted();
    await state.container.fs.writeFile(target, bytes);
    if (persist) await saveSnapshot(state);
    return { sandbox: "browser" };
  })
    .then(result => ({ path: target, bytes: blob.size, sandbox: result.sandbox ?? "server" }));
}

export async function readShellFile(path, name, { boot = bootShell, server } = {}) {
  const target = shellPath(path);
  const type = shellMediaType(target);
  if (!type) throw new Error("Import a video, audio or image file (for example .mp4, .wav, .png or .svg).");
  const fileName = safeFileName(name || target.split("/").pop());
  const bytes = await withServer(server, `files?path=${encodeURIComponent(target)}`, { method: "GET" },
    () => readBrowserShellFile(target, boot)).then(result => result instanceof Response ? result.arrayBuffer() : result);
  if (bytes.byteLength > shellFileLimit) throw new Error("The shell imports files up to 100 MB.");
  return new File([bytes], fileName, { type, lastModified: Date.now() });
}

async function readBrowserShellFile(target, boot) {
  const state = await boot();
  let bytes;
  try {
    bytes = await state.container.fs.readFile(target);
  } catch {
    throw new Error(`No file at ${target} in the shell workspace.`);
  }
  return bytes;
}

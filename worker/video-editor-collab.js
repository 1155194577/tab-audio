import { authenticate } from "./auth.js";
import { ProjectRoom } from "./openreel-room.js";
import { mediaSummary, projectSummary } from "../web/video-agent.js";

export const collabPath = "/api/video-editor-collab/rooms";
const socketPath = /^\/api\/video-editor-collab\/rooms\/(r_[a-f0-9]{32})\/(ticket|ws)$/;
const protocol = "tab-audio-collab";
const ticketPattern = /^ticket\.([a-f0-9]{48})$/;
const ticketLifetime = 30_000;
const maxTickets = 128;
const socketHeaders = ["upgrade", "connection", "sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions"];
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
const random = size => hex(crypto.getRandomValues(new Uint8Array(size)));
const sha256 = async text => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
export const collaboratorId = (roomId, subject) => sha256(`${roomId}:${subject}`);
const json = (body, status) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const fail = (error, status) => json({ error }, status);
const post = (url, body) => new Request(url, { method: "POST", body: JSON.stringify(body) });
const agentTimeout = 60_000;
const maxAgentRequests = 4;
const projectViews = { get_project_state: projectSummary, list_media: mediaSummary };

export async function handleVideoCollab(request, env, url) {
  const creating = url.pathname === collabPath;
  const [, roomId, operation] = socketPath.exec(url.pathname) ?? [];
  if (!creating && !roomId) return fail("Not found", 404);
  const socket = operation === "ws";
  if (request.method !== (socket ? "GET" : "POST")) return fail("Method not allowed", 405);
  const origin = request.headers.get("Origin");
  if ((socket || origin !== null) && origin !== url.origin) return fail("Origin not allowed", 403);
  if (!env.VIDEO_COLLAB_ROOMS) return fail("Collaboration is unavailable", 503);

  const room = id => env.VIDEO_COLLAB_ROOMS.getByName(id);
  try {
    if (socket) {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return fail("Expected WebSocket", 426);
      const [version, credential, ...extra] = request.headers.get("Sec-WebSocket-Protocol")?.split(",").map(value => value.trim()) ?? [];
      const ticket = ticketPattern.exec(credential)?.[1];
      if (version !== protocol || !ticket || extra.length) return fail("Collaboration ticket required", 401);
      const headers = new Headers({ "x-tab-audio-room-ticket": ticket });
      for (const name of socketHeaders) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
      }
      return await room(roomId).fetch(new Request("https://room/ws", { headers }));
    }

    const user = await authenticate(request, env.DB);
    if (!user) return fail("Sign in required", 401);
    if (env.VIDEO_COLLAB_LIMIT && !(await env.VIDEO_COLLAB_LIMIT.limit({ key: user.sub })).success) {
      return fail("Too many collaboration requests", 429);
    }
    if (!creating) return await room(roomId).fetch(post("https://room/ticket", { subject: await collaboratorId(roomId, user.sub) }));

    const id = `r_${random(16)}`;
    const editorKey = `editor_${random(24)}`;
    const viewerKey = `viewer_${random(24)}`;
    const result = await room(id).fetch(post("https://room/init", {
      editorHash: await sha256(editorKey), viewerHash: await sha256(viewerKey), owner: await collaboratorId(id, user.sub),
    }));
    if (!result.ok) return fail("Could not create a collaboration room", 503);
    return json({ roomId: id, editorKey, viewerKey }, 201);
  } catch {
    return fail("Collaboration is unavailable", 503);
  }
}

export class VideoEditorRoom extends ProjectRoom {
  pending = new Map();

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/agent" && request.method === "POST") return this.agent(request);
    if (path === "/ticket" && request.method === "POST") {
      if (!await this.state.storage.get("meta")) return fail("Room not found", 404);
      const { subject } = await request.json();
      return this.state.blockConcurrencyWhile(async () => {
        const now = Date.now();
        const tickets = (await this.state.storage.get("tickets") ?? []).filter(ticket => ticket.until > now);
        if (tickets.length >= maxTickets) return fail("Too many collaboration requests", 429);
        const ticket = random(24);
        tickets.push({ ticket, subject, until: now + ticketLifetime });
        await this.state.storage.put("tickets", tickets);
        return json({ ticket }, 201);
      });
    }
    if (path === "/verify-key" && request.method === "POST") {
      const meta = await this.state.storage.get("meta");
      if (!meta) return fail("Room not found", 404);
      const { key } = await request.json();
      const role = await this.roleFor(key, meta);
      return role ? json({ role }, 200) : fail("Invalid room key", 403);
    }
    if (path !== "/ws") return super.fetch(request);
    const ticket = request.headers.get("x-tab-audio-room-ticket");
    const subject = await this.state.blockConcurrencyWhile(async () => {
      const tickets = await this.state.storage.get("tickets") ?? [];
      const index = tickets.findIndex(entry => entry.ticket === ticket && entry.until > Date.now());
      if (index < 0) return null;
      const [entry] = tickets.splice(index, 1);
      await this.state.storage.put("tickets", tickets);
      return entry.subject;
    });
    if (!subject) return fail("Invalid or expired collaboration ticket", 401);
    const headers = new Headers(request.headers);
    headers.set("x-collab-user", subject);
    const upgrade = await super.fetch(new Request(request, { headers }));
    if (upgrade.status !== 101) return upgrade;
    return new Response(null, {
      status: 101, webSocket: upgrade.webSocket, headers: { "Sec-WebSocket-Protocol": protocol },
    });
  }

  // MCP tool calls forward here; the open editor tab executes them on its timeline.
  async agent(request) {
    if (!this.core || !this.meta) await this.state.blockConcurrencyWhile(() => this.load());
    if (!this.core || !this.meta) return fail("Room not found", 404);
    const owner = request.headers.get("x-agent-owner");
    if (!owner || owner !== this.meta.owner) {
      return fail("This room belongs to another account.", 403);
    }
    const { tab, ...call } = await request.json();
    const editor = [...this.liveSockets().values()].find(ws => {
      const member = ws.deserializeAttachment();
      return member?.role === "editor" && member.userId === owner &&
        (tab === undefined || tab === member.clientId) && this.core.isConnected(member.clientId);
    });
    if (!editor) {
      if (tab !== undefined && !projectViews[call.tool]) return fail("Reconnect the editor tab selected in Connect Agent.", 409);
      const view = projectViews[call.tool];
      const project = this.core.snapshot?.project;
      if (!view || !project) {
        return fail(call.readOnly ? "The room has no shared project yet. Open the editor tab." : "Open the editor tab in /video/editor to run edits.", 409);
      }
      return json({ ...view(project), seq: this.core.headSeq, connected: false, stale: true });
    }
    if (this.pending.size >= maxAgentRequests) return fail("Too many agent requests are waiting for the editor tab.", 429);
    const id = crypto.randomUUID();
    const deadline = Date.now() + agentTimeout;
    let resolve;
    const answer = new Promise(done => { resolve = done; });
    const timer = setTimeout(() => {
      this.pending.delete(id);
      resolve({ error: "The editor tab did not answer in time. Check that it is still open.", status: 504 });
    }, agentTimeout);
    this.pending.set(id, { editor, reply: result => { clearTimeout(timer); resolve(result); } });
    try {
      this.safeSend(editor, JSON.stringify({ type: "agent-request", id, ...call, deadline }));
      const { status, ...answerBody } = await answer;
      return json(answerBody, status ?? 200);
    } finally {
      this.pending.delete(id);
      clearTimeout(timer);
    }
  }

  async onMessage(ws, message) {
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    let msg;
    try { msg = JSON.parse(text); } catch { msg = null; }
    const member = ws.deserializeAttachment();
    if (member?.role === "viewer" && msg?.type !== "ping" && msg?.type !== "presence") {
      if (msg?.type !== "hello" || msg.clientId !== member.clientId) return;
      const meta = this.meta ?? await this.state.storage.get("meta");
      if (!meta || await this.roleFor(msg.key, meta) !== "viewer") return;
    }
    if (msg?.type !== "agent-result") return super.onMessage(ws, message);
    const pending = this.pending.get(msg.id);
    if (!pending || pending.editor !== ws || ws.deserializeAttachment()?.role !== "editor") return;
    this.pending.delete(msg.id);
    pending.reply(msg.ok ? { result: msg.result } : { error: msg.error ?? "The editor rejected this step.", status: 422 });
  }

  async roleFor(key, meta) {
    const role = await super.roleFor(key, meta);
    return role === "editor" && meta.editorHash === meta.viewerHash ? "viewer" : role;
  }
}

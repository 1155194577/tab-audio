import { authenticate } from "./auth.js";
import { ProjectRoom } from "./openreel-room.js";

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
const collaboratorId = (roomId, user) => sha256(`${roomId}:${user.sub}`);
const json = (body, status) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const fail = (error, status) => json({ error }, status);
const post = (url, body) => new Request(url, { method: "POST", body: JSON.stringify(body) });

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

    const user = await authenticate(request);
    if (!user) return fail("Sign in required", 401);
    if (env.VIDEO_COLLAB_LIMIT && !(await env.VIDEO_COLLAB_LIMIT.limit({ key: user.sub })).success) {
      return fail("Too many collaboration requests", 429);
    }
    if (!creating) return await room(roomId).fetch(post("https://room/ticket", { subject: await collaboratorId(roomId, user) }));

    const id = `r_${random(16)}`;
    const editorKey = random(24);
    const viewerKey = random(24);
    const result = await room(id).fetch(post("https://room/init", {
      editorHash: await sha256(editorKey), viewerHash: await sha256(viewerKey), owner: await collaboratorId(id, user),
    }));
    if (!result.ok) return fail("Could not create a collaboration room", 503);
    return json({ roomId: id, editorKey, viewerKey }, 201);
  } catch {
    return fail("Collaboration is unavailable", 503);
  }
}

export class VideoEditorRoom extends ProjectRoom {
  async fetch(request) {
    const path = new URL(request.url).pathname;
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
}

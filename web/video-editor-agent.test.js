import assert from "node:assert/strict";
import { test } from "node:test";
import { clientID, issuer } from "../worker/auth.js";
import worker, { VideoEditorRoom } from "../worker/index.js";
import { collabPath, collaboratorId } from "../worker/video-editor-collab.js";

async function fixture(t) {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const { privateKey, publicKey } = await crypto.subtle.generateKey({
    ...algorithm, modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1),
  }, true, ["sign", "verify"]);
  const jwk = { ...await crypto.subtle.exportKey("jwk", publicKey), kid: "fixture" };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, jwks_uri: `${issuer}/keys` });
    if (String(url) === `${issuer}/keys`) return Response.json({ keys: [jwk] });
    return Response.json({ sub: options.headers.Authorization.slice(7) });
  });
  const headersFor = async sub => {
    const now = Math.floor(Date.now() / 1000);
    const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = `${encode({ alg: "RS256", kid: jwk.kid })}.${encode({ iss: issuer, aud: clientID, sub, iat: now, exp: now + 60 })}`;
    const sig = await crypto.subtle.sign(algorithm, privateKey, Buffer.from(claims));
    return { Authorization: `Bearer ${sub}`, "X-Authgear-ID-Token": `${claims}.${Buffer.from(sig).toString("base64url")}` };
  };
  const rooms = new Map();
  const env = { VIDEO_COLLAB_ROOMS: { getByName(name) {
    if (!rooms.has(name)) {
      const values = new Map();
      let pending = Promise.resolve();
      const state = {
        storage: {
          get: async key => structuredClone(values.get(key)),
          put: async (key, value) => {
            for (const [name, entry] of typeof key === "string" ? [[key, value]] : Object.entries(key)) values.set(name, structuredClone(entry));
          },
          list: async () => new Map(),
          delete: async () => {},
          getAlarm: async () => null,
          setAlarm: async () => {},
        },
        blockConcurrencyWhile(callback) {
          const result = pending.then(callback);
          pending = result.catch(() => {});
          return result;
        },
      };
      rooms.set(name, new VideoEditorRoom(state, env));
    }
    return rooms.get(name);
  } } };
  const origin = "https://tab-audio.test";
  const create = async auth => {
    const response = await worker.fetch(new Request(origin + collabPath, { method: "POST", headers: auth }), env);
    assert.equal(response.status, 201);
    return response.json();
  };
  return { env, origin, headersFor, rooms, create };
}

test("agent RPC checks room ownership, forwards to the editor tab and falls back to the snapshot", async t => {
  const { env, origin, headersFor, rooms, create } = await fixture(t);
  const alice = await headersFor("alice");
  const bob = await headersFor("bob");
  const { roomId, editorKey, viewerKey } = await create(alice);
  assert.match(editorKey, /^editor_[a-f0-9]{48}$/);
  assert.match(viewerKey, /^viewer_[a-f0-9]{48}$/);
  assert.notEqual(editorKey, viewerKey);
  const room = rooms.get(roomId);
  const agent = async (subject, body) => room.fetch(new Request("https://room/agent", {
    method: "POST", headers: { "Content-Type": "application/json", "x-agent-owner": await collaboratorId(roomId, subject) }, body: JSON.stringify(body),
  }));

  assert.equal((await agent("bob", { tool: "get_project_state", readOnly: true })).status, 403);
  assert.equal((await agent("alice", { tool: "get_project_state", readOnly: true })).status, 409);

  // Join the editor tab and seed the room with its project.
  const accepted = [];
  const OriginalPair = globalThis.WebSocketPair;
  globalThis.WebSocketPair = class {
    constructor() {
      let attachment;
      const socket = {
        sent: [], closed: [],
        send: data => socket.sent.push(JSON.parse(data)),
        close: (...args) => socket.closed.push(args),
        serializeAttachment: value => { attachment = value; },
        deserializeAttachment: () => attachment,
      };
      accepted.push(socket);
      return [{}, socket];
    }
  };
  const OriginalResponse = globalThis.Response;
  globalThis.Response = class extends OriginalResponse {
    constructor(body, options) {
      if (options?.status === 101) return options;
      super(body, options);
    }
  };
  t.after(() => {
    globalThis.Response = OriginalResponse;
    if (OriginalPair) globalThis.WebSocketPair = OriginalPair;
    else delete globalThis.WebSocketPair;
  });
  room.state.acceptWebSocket = () => {};
  const join = async (auth, clientId, key) => {
    const ticket = (await (await worker.fetch(new Request(`${origin}${collabPath}/${roomId}/ticket`, { method: "POST", headers: auth }), env)).json()).ticket;
    assert.equal((await worker.fetch(new Request(`${origin}${collabPath}/${roomId}/ws`, { headers: {
      Origin: origin, Upgrade: "websocket", "Sec-WebSocket-Protocol": `tab-audio-collab, ticket.${ticket}`,
    } }), env)).status, 101);
    const socket = accepted.at(-1);
    await room.onMessage(socket, JSON.stringify({ type: "hello", clientId, key, name: clientId }));
    return socket;
  };
  const invitedEditor = await join(bob, "invited-editor", editorKey);
  const viewer = await join(bob, "viewer", viewerKey);
  const socket = await join(alice, "editor-tab", editorKey);
  assert.equal(invitedEditor.sent.find(message => message.type === "welcome").role, "editor");
  assert.equal(viewer.sent.find(message => message.type === "welcome").role, "viewer");
  const project = {
    settings: { width: 1280, height: 720, frameRate: 24 },
    timeline: { duration: 5, tracks: [{ id: "v1", name: "Video", type: "video", clips: [], transitions: [] }], subtitles: [] },
    mediaLibrary: { items: [] }, textClips: [],
  };
  await room.webSocketMessage(viewer, JSON.stringify({ type: "init", project }));
  assert.equal(room.core.snapshot, null);
  await room.onMessage(socket, JSON.stringify({ type: "init", project }));
  const messages = [
    { type: "hello", clientId: "viewer-rejoin", key: viewerKey },
    { type: "op", op: { opId: "viewer-op", baseSeq: 0, actions: [{ type: "edit" }], touches: [] } },
    { type: "lock", resource: "sequence:main", acquire: true },
    { type: "snapshot", seq: 0, project: {} },
    { type: "ping" },
  ];
  for (const message of messages) await room.webSocketMessage(viewer, JSON.stringify(message));
  assert.equal(viewer.deserializeAttachment().clientId, "viewer");
  assert.equal(room.core.headSeq, 0);
  assert.deepEqual(room.core.lockList(), []);
  assert.deepEqual(room.core.snapshot.project, project);
  assert.equal(viewer.sent.at(-1).type, "pong");
  await room.webSocketMessage(viewer, JSON.stringify({ type: "hello", clientId: "viewer", key: viewerKey, lastSeq: null }));
  assert.equal(viewer.sent.filter(message => message.type === "welcome").at(-1).role, "viewer");
  // Closing the tab leaves only the stored snapshot behind.
  await room.onClose(socket);

  const stale = await agent("alice", { tool: "get_project_state", readOnly: true });
  assert.equal(stale.status, 200);
  const state = await stale.json();
  assert.equal(state.stale, true);
  assert.equal(state.tracks.items[0].id, "v1");
  assert.equal((await agent("alice", { tool: "edit_timeline", readOnly: false })).status, 409);
  assert.equal((await agent("alice", { tool: "transcribe_clip", readOnly: false })).status, 409);

  // With the tab connected the request is forwarded and its answer becomes the HTTP result.
  await room.onMessage(socket, JSON.stringify({ type: "hello", clientId: "editor-tab", key: editorKey, name: "Alice" }));
  const pending = agent("alice", { tool: "get_project_state", readOnly: true });
  while (!socket.sent.some(message => message.type === "agent-request")) await new Promise(resolve => setTimeout(resolve, 0));
  const request = socket.sent.find(message => message.type === "agent-request");
  assert.equal(request.tool, "get_project_state");
  assert.ok(request.deadline > Date.now());
  assert.equal(invitedEditor.sent.some(message => message.type === "agent-request"), false);
  assert.equal(viewer.sent.some(message => message.type === "agent-request"), false);
  await room.onMessage(viewer, JSON.stringify({ type: "agent-result", id: request.id, ok: true, result: {} }));
  await room.onMessage(socket, JSON.stringify({ type: "agent-result", id: request.id, ok: true, result: { live: true } }));
  const live = await pending;
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { result: { live: true } });

  const secondTab = await join(alice, "second-editor-tab", editorKey);
  const targeted = agent("alice", { tool: "open_export", tab: "second-editor-tab" });
  while (!secondTab.sent.some(message => message.type === "agent-request")) await new Promise(resolve => setTimeout(resolve, 0));
  const targetedRequest = secondTab.sent.find(message => message.type === "agent-request");
  assert.equal(targetedRequest.tool, "open_export");
  assert.equal(socket.sent.filter(message => message.type === "agent-request").length, 1);
  await room.onMessage(secondTab, JSON.stringify({ type: "agent-result", id: targetedRequest.id, ok: true, result: { opened: true } }));
  assert.deepEqual(await (await targeted).json(), { result: { opened: true } });
  await room.onClose(secondTab);
  assert.equal((await agent("alice", { tool: "open_export", tab: "second-editor-tab" })).status, 409);

  // A result for an unknown request is ignored rather than crashing the room.
  await room.onMessage(socket, JSON.stringify({ type: "agent-result", id: "unknown", ok: true, result: {} }));
});

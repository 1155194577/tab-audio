import assert from "node:assert/strict";
import { test } from "node:test";
import { clientID, issuer } from "../worker/auth.js";
import worker, { VideoEditorRoom } from "../worker/index.js";
import { collabPath } from "../worker/video-editor-collab.js";

test("only verified accounts create rooms and obtain one-use room-specific socket tickets", async t => {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const { privateKey, publicKey } = await crypto.subtle.generateKey({
    ...algorithm, modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1),
  }, true, ["sign", "verify"]);
  const jwk = { ...await crypto.subtle.exportKey("jwk", publicKey), kid: "fixture" };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, jwks_uri: `${issuer}/keys` });
    if (String(url) === `${issuer}/keys`) return Response.json({ keys: [jwk] });
    assert.equal(url, `${issuer}/oauth2/userinfo`);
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
          put: async (key, value) => values.set(key, structuredClone(value)),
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
  const post = (suffix = "", headers = {}) => worker.fetch(new Request(origin + collabPath + suffix, { method: "POST", headers }), env);
  const alice = await headersFor("alice");
  const bob = await headersFor("bob");
  assert.equal((await post()).status, 401);
  assert.equal((await post("", { ...alice, Origin: "https://elsewhere.test" })).status, 403);
  assert.equal(rooms.size, 0);
  const created = await post("", alice);
  assert.equal(created.status, 201);
  const { roomId, editorKey, viewerKey } = await created.json();
  assert.match(roomId, /^r_[a-f0-9]{32}$/);
  assert.notEqual(editorKey, viewerKey);
  const another = await (await post("", alice)).json();
  assert.equal((await post(`/${roomId}/ticket`)).status, 401);
  const issued = await post(`/${roomId}/ticket`, bob);
  assert.equal(issued.status, 201);
  const { ticket } = await issued.json();
  const ws = (id, credential, sender = origin) => worker.fetch(new Request(`${origin}${collabPath}/${id}/ws`, { headers: {
    Origin: sender, Upgrade: "websocket", "Sec-WebSocket-Protocol": credential,
  } }), env);
  assert.equal((await ws(roomId, "tab-audio-collab")).status, 401);
  const credential = `tab-audio-collab, ticket.${ticket}`;
  assert.equal((await ws(roomId, credential, "https://elsewhere.test")).status, 403);
  assert.equal((await ws(another.roomId, credential)).status, 401);
  const accepted = [];
  const room = rooms.get(roomId);
  const OriginalPair = globalThis.WebSocketPair;
  globalThis.WebSocketPair = class {
    constructor() { return [{}, { serializeAttachment: value => accepted.push(value) }]; }
  };
  t.after(() => {
    if (OriginalPair) globalThis.WebSocketPair = OriginalPair;
    else delete globalThis.WebSocketPair;
  });
  room.state.acceptWebSocket = () => {};
  const OriginalResponse = globalThis.Response;
  globalThis.Response = class extends OriginalResponse {
    constructor(body, options) {
      if (options?.status === 101) return options;
      super(body, options);
    }
  };
  t.after(() => { globalThis.Response = OriginalResponse; });
  const upgraded = await ws(roomId, credential);
  assert.equal(upgraded.status, 101);
  assert.equal(upgraded.headers["Sec-WebSocket-Protocol"], "tab-audio-collab");
  assert.match(accepted[0].userId, /^[a-f0-9]{64}$/);
  assert.equal((await ws(roomId, credential)).status, 401);
});

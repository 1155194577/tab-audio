import { OPENREEL_CLOUD_URL } from "../config/api-endpoints";

const hosted = import.meta.env.BASE_URL === "/video/editor/";
const rooms = "/api/video-editor-collab/rooms";
const signIn = "Sign in to Tab Audio using the account button in the editor toolbar.";
const inviteStorage = "tab-audio.pending-collab-invite";
export const collabDefaultServer = hosted ? location.origin : OPENREEL_CLOUD_URL;
export const isTabAudioCollabServer = (server: string) => hosted && server === location.origin;
export class CollabJoinError extends Error {}
const joinedRoomKeys = new Map<string, string>();

/** The key of a Tab Audio room this tab joined, used to share and load room media. */
export const joinedRoomKey = (roomId: string) => joinedRoomKeys.get(roomId) ?? null;

export function rememberTabAudioInvite(invite?: { roomId: string; key: string }) {
  try {
    if (invite) joinedRoomKeys.set(invite.roomId, invite.key);
    if (invite) sessionStorage.setItem(inviteStorage, `#/editor?${new URLSearchParams({ collab: invite.roomId, ck: invite.key })}`);
    else sessionStorage.removeItem(inviteStorage);
  } catch { /* Storage may be unavailable. */ }
}

export function pendingTabAudioInvite() {
  try { return sessionStorage.getItem(inviteStorage) ?? ""; }
  catch { return ""; }
}

export async function tabAudioRoomRequest(path = "") {
  const bridge = await import("./tab-audio-account.js");
  const account = await bridge.initialize();
  if (account.failed) throw new Error("Could not check your Tab Audio sign-in. Try again.");
  if (!account.profile) throw new CollabJoinError(signIn);
  const response = await bridge.accountFetch(rooms + path, {
    method: "POST", redirect: "error", credentials: "omit",
  });
  if (response.status === 401) throw new CollabJoinError(signIn);
  if (response.status === 404) throw new CollabJoinError("This collaboration room was not found.");
  return response;
}

export async function tabAudioRoomTicket(roomId: string): Promise<string> {
  const response = await tabAudioRoomRequest(`/${roomId}/ticket`);
  if (!response.ok) throw new Error("Could not connect to the collaboration room.");
  const { ticket } = await response.json();
  return ticket;
}

export async function tabAudioRoomSocket(roomId: string, stopped: () => boolean, initialTicket?: string) {
  const ticket = initialTicket ?? await tabAudioRoomTicket(roomId);
  if (stopped()) return null;
  return new WebSocket(`${location.origin.replace(/^http/, "ws")}${rooms}/${roomId}/ws`,
    ["tab-audio-collab", `ticket.${ticket}`]);
}

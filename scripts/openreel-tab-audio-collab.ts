import { OPENREEL_CLOUD_URL } from "../config/api-endpoints";

const hosted = import.meta.env.BASE_URL === "/video/editor/";
const rooms = "/api/video-editor-collab/rooms";
const signIn = "Sign in to Tab Audio at /app, then reopen the editor.";
export const collabDefaultServer = hosted ? location.origin : OPENREEL_CLOUD_URL;
export const isTabAudioCollabServer = (server: string) => hosted && server === location.origin;
export class CollabJoinError extends Error {}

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

export async function tabAudioRoomSocket(roomId: string, stopped: () => boolean) {
  const response = await tabAudioRoomRequest(`/${roomId}/ticket`);
  if (!response.ok) throw new Error("Could not connect to the collaboration room.");
  const { ticket } = await response.json();
  if (stopped()) return null;
  return new WebSocket(`${location.origin.replace(/^http/, "ws")}${rooms}/${roomId}/ws`,
    ["tab-audio-collab", `ticket.${ticket}`]);
}

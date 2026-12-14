import { useAIConnectionStore } from "../stores/ai-connection-store";

const basePath = "/api/video-editor-ai";
const connection = () => ({ provider: "compatible" as const, baseUrl: location.origin + basePath, model: "Tab Audio AI", apiKey: "", remember: false });
export const tabAudioEditor = import.meta.env.BASE_URL === "/video/editor/";
const timelineTools = new Set([
  "get_editor_state", "list_media", "list_tracks", "list_clips", "get_clip", "list_text_clips",
  "add_clip", "remove_clip", "move_clip", "trim_clip", "split_clip", "set_clip_speed",
  "set_clip_volume", "set_clip_fade", "create_text_clip", "update_text_clip",
  "set_text_timing", "remove_text_clip", "rename_track", "open_export",
]);

export function tabAudioTools(tools: unknown[]): unknown[] {
  return tools.filter(tool => timelineTools.has((tool as { function: { name: string } }).function.name));
}

export function isTabAudioAI(baseUrl: string): boolean {
  return tabAudioEditor && baseUrl === location.origin + basePath;
}

async function account(signal?: AbortSignal) {
  const bridge = await import("./tab-audio-account.js");
  const result = await bridge.initialize();
  signal?.throwIfAborted();
  if (result.failed) throw new Error("Could not check your Tab Audio sign-in. Try again.");
  if (!result.profile) throw new Error("Sign in to Tab Audio, then reopen the editor.");
  return bridge;
}

export async function connectTabAudioAI(signal?: AbortSignal) {
  await account(signal);
  useAIConnectionStore.getState().configure(connection());
}

export async function tabAudioCompletion(body: unknown, signal?: AbortSignal): Promise<unknown> {
  const bridge = await account(signal);
  const result = await bridge.accountFetch(basePath + "/chat/completions", {
    method: "POST", redirect: "error", credentials: "omit",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
  if (result.status === 401) throw new Error("Sign in to Tab Audio, then reopen the editor.");
  if (result.status === 429) throw new Error("Your monthly Tab Audio AI allowance has been used.");
  if (!result.ok) throw new Error("Tab Audio AI could not complete this turn. Try a shorter request or start a new chat.");
  return result.json();
}

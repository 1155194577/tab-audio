import { useAIConnectionStore } from "../stores/ai-connection-store";
import { serializeTabAudioCompletion } from "./video-editor-ai.js";

const basePath = "/api/video-editor-ai";
const connection = () => ({ provider: "compatible" as const, baseUrl: location.origin + basePath, model: "Tab Audio AI", apiKey: "", remember: false });
export const tabAudioEditor = import.meta.env.BASE_URL === "/video/editor/";

export function isTabAudioAI(baseUrl: string): boolean {
  return tabAudioEditor && baseUrl === location.origin + basePath;
}

async function account(signal?: AbortSignal) {
  const bridge = await import("./tab-audio-account.js");
  const result = await bridge.initialize();
  signal?.throwIfAborted();
  if (result.failed) throw new Error("Could not check your Tab Audio sign-in. Try again.");
  if (!result.profile) throw new Error("Sign in to Tab Audio using the account button in the editor toolbar.");
  return bridge;
}

export async function connectTabAudioAI(signal?: AbortSignal) {
  await account(signal);
  useAIConnectionStore.getState().configure(connection());
}

export async function tabAudioCompletion(body: unknown, signal?: AbortSignal): Promise<unknown> {
  const payload = serializeTabAudioCompletion(body);
  const bridge = await account(signal);
  const result = await bridge.accountFetch(basePath + "/chat/completions", {
    method: "POST", redirect: "error", credentials: "omit",
    headers: { "Content-Type": "application/json" }, body: payload, signal,
  });
  if (result.status === 401) throw new Error("Sign in to Tab Audio using the account button in the editor toolbar.");
  if (result.status === 429) throw new Error("Your monthly Tab Audio AI allowance has been used.");
  if (result.status === 503) {
    const body = await result.json().catch(() => null);
    if (body?.code === "daily_ai_capacity") throw new Error(body.error);
  }
  if (!result.ok) throw new Error("Tab Audio AI could not complete this turn. Try a shorter request or start a new chat.");
  return result.json();
}

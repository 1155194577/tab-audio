import { serializeTabAudioCompletion } from "./video-editor-ai.js";
import { applyActiveWorkspacePrompt } from "./tab-audio-workspaces.js";

const basePath = "/api/video-editor-ai";
export const tabAudioEditor = import.meta.env.BASE_URL === "/video/editor/";
export const tabAudioModel = "Tab Audio AI";
export const tabAudioConnection = () => ({ provider: "compatible" as const, baseUrl: location.origin + basePath, model: tabAudioModel, apiKey: "", remember: false });
export const tabAudioSignInMessage = "Sign in to Tab Audio using the account button in the editor toolbar.";
export const tabAudioAccountError = "Could not check your Tab Audio sign-in. Try again.";

export function isTabAudioAI(baseUrl: string): boolean {
  return tabAudioEditor && baseUrl === location.origin + basePath;
}

export async function tabAudioAccount() {
  const bridge = await import("./tab-audio-account.js");
  const result = await bridge.initialize();
  return { bridge, status: result.failed ? "failed" as const : result.profile ? "ready" as const : "signed-out" as const };
}

export async function tabAudioAIAccountStatus() {
  return (await tabAudioAccount()).status;
}

export async function tabAudioCompletion(body: unknown, signal?: AbortSignal): Promise<unknown> {
  const payload = serializeTabAudioCompletion(applyActiveWorkspacePrompt(body));
  const { bridge, status } = await tabAudioAccount();
  signal?.throwIfAborted();
  if (status !== "ready") throw new Error(status === "failed" ? tabAudioAccountError : tabAudioSignInMessage);
  const result = await bridge.accountFetch(basePath + "/chat/completions", {
    method: "POST", redirect: "error", credentials: "omit",
    headers: { "Content-Type": "application/json" }, body: payload, signal,
  });
  if (result.status === 401) throw new Error(tabAudioSignInMessage);
  if (result.status === 429) throw new Error("Your monthly Tab Audio AI allowance has been used.");
  if (!result.ok) {
    const body = await result.json().catch(() => null);
    const detail = typeof body?.error === "string" ? body.error : `Tab Audio AI request failed (HTTP ${result.status}).`;
    throw new Error(`${detail} ${result.status === 413 ? "Try a shorter request in this chat." : "Try again in this chat to continue."}`);
  }
  return result.json();
}

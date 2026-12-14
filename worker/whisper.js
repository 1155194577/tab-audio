import { runWorkersAI } from "./ai-gateway.js";

export function transcribeWav(env, body, options = {}) {
  return runWorkersAI(env, "@cf/openai/whisper-large-v3-turbo", {
    audio: { body, contentType: "audio/wav" }, ...options,
  }, { skipCache: true, metadata: { surface: "whisper" } });
}

import { languages } from "./campus-script.js";

export function campusTtsModel(env) {
  return env.AI && env.CAMPUS_TTS_LIMIT && typeof env.CAMPUS_TTS_MODEL === "string" ? env.CAMPUS_TTS_MODEL.trim() : "";
}

export function validCampusSpeech(input) {
  return typeof input?.text === "string" && input.text.trim().length > 0 &&
    input.text.length <= 1200 && languages.includes(input.language);
}

export async function synthesizeCampusSpeech(ai, model, text) {
  const result = await ai.run(model, { prompt: text, lang: "zh" });
  if (result instanceof ReadableStream || result instanceof ArrayBuffer || result instanceof Uint8Array) return result;
  if (typeof result?.audio !== "string" || !result.audio.length) throw new Error("Workers AI returned no audio");
  return Uint8Array.from(atob(result.audio), char => char.charCodeAt(0));
}

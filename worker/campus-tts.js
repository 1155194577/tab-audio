import { languages } from "./campus-script.js";

export const campusTtsModel = "@cf/myshell-ai/melotts";

export function validCampusSpeech(input) {
  return typeof input?.text === "string" && input.text.trim().length > 0 &&
    input.text.length <= 1200 && languages.includes(input.language);
}

export async function synthesizeCampusSpeech(ai, text) {
  const result = await ai.run(campusTtsModel, { prompt: text, lang: "zh" });
  if (result instanceof ReadableStream || result instanceof ArrayBuffer || result instanceof Uint8Array) return result;
  if (typeof result?.audio !== "string" || !result.audio.length) throw new Error("Workers AI returned no audio");
  return Uint8Array.from(atob(result.audio), char => char.charCodeAt(0));
}

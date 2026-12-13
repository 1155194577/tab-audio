import { languages } from "./campus-script.js";

const elevenLabsModel = "eleven_multilingual_v2";
const elevenLabsVoice = "JBFqnCBsd6RMkjVDRZzb";

export function campusSpeechProvider(env) {
  if (!env.CAMPUS_TTS_LIMIT) return null;
  const model = env.CAMPUS_TTS_MODEL?.trim();
  if (model && env.AI) return { model, speak: text => workersAiSpeech(env.AI, model, text) };
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  if (apiKey) return { model: elevenLabsModel, speak: text => elevenLabsSpeech(apiKey, text) };
  return null;
}

export function validCampusSpeech(input) {
  return typeof input?.text === "string" && input.text.trim().length > 0 &&
    input.text.length <= 1200 && languages.includes(input.language);
}

async function elevenLabsSpeech(apiKey, text) {
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${elevenLabsVoice}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "audio/mpeg", "xi-api-key": apiKey },
    body: JSON.stringify({ text, model_id: elevenLabsModel }),
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || response.headers.get("Content-Type")?.split(";")[0].trim() !== "audio/mpeg" || !response.body) {
    throw new Error("ElevenLabs returned no MP3 audio");
  }
  return response.body;
}

async function workersAiSpeech(ai, model, text) {
  const result = await ai.run(model, { prompt: text, lang: "zh" });
  if (result instanceof ReadableStream || result instanceof ArrayBuffer || result instanceof Uint8Array) return result;
  if (typeof result?.audio !== "string" || !result.audio.length) throw new Error("Workers AI returned no audio");
  return Uint8Array.from(atob(result.audio), char => char.charCodeAt(0));
}

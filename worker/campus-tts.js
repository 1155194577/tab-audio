import { aiGatewayEndpoint, withAIGateway } from "./ai-gateway.js";
import { languages } from "./campus-script.js";

const elevenLabsModel = "eleven_multilingual_v2";
const elevenLabsVoice = "JBFqnCBsd6RMkjVDRZzb";
const elevenLabsPath = `v1/text-to-speech/${elevenLabsVoice}?output_format=mp3_44100_128`;
const elevenLabsEndpoint = `https://api.elevenlabs.io/${elevenLabsPath}`;

export function campusSpeechProvider(env) {
  if (!env.CAMPUS_TTS_LIMIT) return null;
  const model = env.CAMPUS_TTS_MODEL?.trim();
  if (model && env.AI) {
    const ai = withAIGateway(env, { metadata: { surface: "campus-tts" } });
    return { model, speak: text => workersAiSpeech(ai, model, text) };
  }
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  if (apiKey) {
    const target = aiGatewayEndpoint(env, `elevenlabs/${elevenLabsPath}`, elevenLabsEndpoint, {
      cacheTtl: 86_400,
      metadata: { surface: "campus-tts", provider: "elevenlabs" },
    });
    return { model: elevenLabsModel, speak: text => elevenLabsSpeech(apiKey, text, target) };
  }
  return null;
}

export function validCampusSpeech(input) {
  return typeof input?.text === "string" && input.text.trim().length > 0 &&
    input.text.length <= 1200 && languages.includes(input.language);
}

async function elevenLabsSpeech(apiKey, text, target) {
  const response = await fetch(target.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "audio/mpeg", "xi-api-key": apiKey, ...target.headers },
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

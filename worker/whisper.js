export function transcribeWav(env, body, options = {}) {
  return env.AI.run("@cf/openai/whisper-large-v3-turbo", {
    audio: { body, contentType: "audio/wav" }, ...options,
  });
}

export const formatJevRating = rating => rating.toFixed(2);

export function scoreWav(samples) {
  const data = new ArrayBuffer(44 + samples.length * 2);
  const bytes = new Uint8Array(data);
  const header = new DataView(data);
  const tag = (offset, name) => bytes.set(new TextEncoder().encode(name), offset);
  tag(0, "RIFF");
  header.setUint32(4, data.byteLength - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, 16_000, true);
  header.setUint32(28, 32_000, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  tag(36, "data");
  header.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => header.setInt16(44 + 2 * i,
    Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), true));
  return data;
}

export async function scoreSuggestion({ engine, request, revision, index, suggestion, signal }) {
  const clips = suggestion.takes ? [0, 1] : [];
  if (suggestion.joinContext) clips.push(2);
  const form = new FormData();
  for (const clip of clips) {
    signal.throwIfAborted();
    const samples = await engine.scoreAudio(revision, index, clip);
    form.append(clip === 2 ? "join" : "take", new Blob([scoreWav(samples)], { type: "audio/wav" }), "clip.wav");
  }
  let ratings = [];
  if (clips.length) {
    signal.throwIfAborted();
    const response = await request("/api/score", { method: "POST", body: form, signal });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not score the audio.");
    if (!Array.isArray(result.scores) || result.scores.length !== clips.length ||
        result.scores.some(score => !Number.isFinite(score?.rating) || score.rating < 1 - 1e-5 || score.rating > 5 + 1e-5)) {
      throw new Error("Jev did not return a valid rating.");
    }
    ratings = result.scores.map(({ rating }) => Math.max(1, Math.min(5, rating)));
  }
  const takes = suggestion.takes ? ratings.slice(0, 2) : [];
  const join = suggestion.joinContext ? ratings.at(-1) : null;
  const [first, second] = takes;
  const recommended = takes.length && formatJevRating(first) !== formatJevRating(second)
    ? (first > second ? 1 : 2) : null;
  return { takes, join, recommended, badCut: join !== null && join < 3 };
}

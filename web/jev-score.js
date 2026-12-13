const joinQuestion = "Rate how natural and continuous the audio sounds across the edit from 1 to 5.";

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
  async function rating(clip, question) {
    signal.throwIfAborted();
    const samples = await engine.scoreAudio(revision, index, clip);
    signal.throwIfAborted();
    const path = question ? `/api/score?${new URLSearchParams({ question })}` : "/api/score";
    const response = await request(path, {
      method: "POST", headers: { "Content-Type": "audio/wav" }, body: scoreWav(samples), signal,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not score the audio.");
    if (!Number.isFinite(result.rating) || result.rating < 1 - 1e-5 || result.rating > 5 + 1e-5) {
      throw new Error("Jev did not return a valid rating.");
    }
    return Math.max(1, Math.min(5, result.rating));
  }
  const takes = suggestion.takes ? [await rating(0), await rating(1)] : [];
  const join = suggestion.joinContext ? await rating(2, joinQuestion) : null;
  const [first, second] = takes;
  const recommended = takes.length && formatJevRating(first) !== formatJevRating(second)
    ? (first > second ? 1 : 2) : null;
  return { takes, join, recommended, badCut: join !== null && join < 3 };
}

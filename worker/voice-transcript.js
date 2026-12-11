import { VoiceError } from "./voice-wav.js";

export function alignTranscript(result, duration, glossary) {
  const words = [];
  const pauses = [];
  let previous = 0;
  for (const segment of result.segments ?? []) {
    for (const word of segment.words ?? []) {
      if (!Number.isFinite(word.start) || !Number.isFinite(word.end) || !word.word?.trim()) continue;
      const start = Math.min(duration, Math.max(previous, word.start));
      const end = Math.min(duration, word.end);
      if (end <= start) continue;
      const id = words.length + 1;
      if (start - previous >= 0.25) {
        pauses.push({ start: previous, end: start, before_word_id: id === 1 ? null : id - 1, after_word_id: id });
      }
      const score = word.probability;
      const segmentScore = segment.avg_logprob;
      words.push({
        id, text: word.word.trim(), start, end,
        confidence: Number.isFinite(score) ? Math.max(0, Math.min(score, 1)) :
          Number.isFinite(segmentScore) ? Math.exp(Math.min(0, segmentScore)) : null,
        confidence_source: Number.isFinite(score) ? "word" :
          Number.isFinite(segmentScore) ? "segment_estimate" : "unavailable",
      });
      previous = end;
    }
  }
  if (!words.length && result.text?.trim()) throw new VoiceError("Transcription did not return usable word alignment.");
  if (duration - previous >= 0.25) {
    pauses.push({ start: previous, end: duration, before_word_id: words.at(-1)?.id ?? null, after_word_id: null });
  }
  return {
    alignment: "Estimated Whisper timings in original WAV seconds; gaps are not verified silence.",
    language: result.transcription_info?.language ?? null, glossary, words, pauses,
  };
}

const fillers = new Set(["um", "umm", "uh", "uhh", "erm"]);

export function proposeCuts(transcript, kinds, pauseSeconds, keepSeconds, protectedIDs) {
  const protectedWords = new Set(protectedIDs);
  if (protectedIDs.some(id => !transcript.words[id - 1])) throw new VoiceError("Unknown protected word ID.");
  const edits = [];
  if (kinds.includes("fillers")) {
    for (const word of transcript.words) {
      if (!protectedWords.has(word.id) && fillers.has(word.text.toLowerCase().replace(/[^a-z]/g, ""))) {
        edits.push({ first_word_id: word.id, last_word_id: word.id, start: word.start, end: word.end,
          reason: `Possible filler: ${word.text}`, confidence: word.confidence });
      }
    }
  }
  if (kinds.includes("pauses") && transcript.words.length) {
    for (const pause of transcript.pauses) {
      if (pause.end - pause.start < pauseSeconds) continue;
      edits.push({ start: pause.start + keepSeconds / 2, end: pause.end - keepSeconds / 2,
        reason: "Gap between aligned words; verify before removing." });
    }
  }
  return edits.sort((a, b) => a.start - b.start);
}

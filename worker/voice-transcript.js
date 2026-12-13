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

const fillers = new Set(["um", "umm", "uh", "uhh", "erm", "er", "err", "hmm", "hm"]);

const token = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const endsSentence = text => /[.!?]$/.test(text.trim());

export function proposeCuts(transcript, kinds, pauseSeconds, keepSeconds, protectedIDs) {
  const protectedWords = new Set(protectedIDs);
  if (protectedIDs.some(id => !transcript.words[id - 1])) throw new VoiceError("Unknown protected word ID.");
  const edits = [];
  const words = transcript.words;
  const tokens = words.map(word => token(word.text));
  const wantFillers = kinds.includes("fillers");
  const wantRetakes = kinds.includes("retakes");
  let i = 0;
  while (i < words.length) {
    let retake = 0;
    if (wantFillers || wantRetakes) {
      for (let n = 5; n >= 2; n--) {
        if (i + 2 * n <= words.length
          && tokens.slice(i, i + n).every(t => t)
          && tokens.slice(i, i + n).join("\u0000") === tokens.slice(i + n, i + 2 * n).join("\u0000")
          && words.slice(i, i + n).every(word => !protectedWords.has(word.id))
          && words[i + n].start - words[i + n - 1].end <= 1.5) {
          retake = n;
          break;
        }
      }
    }
    let filler = 0;
    if (!retake && wantFillers && !protectedWords.has(words[i].id)) {
      if (fillers.has(tokens[i])) filler = 1;
      else if (tokens[i] === "you" && tokens[i + 1] === "know" && words[i + 1]?.text.endsWith(",")
        && (i === 0 || endsSentence(words[i - 1].text))) filler = 2;
      else if (tokens[i] === "like" && words[i].text.endsWith(",")
        && (i === 0 || endsSentence(words[i - 1].text) || words[i - 1].text.endsWith(","))) filler = 1;
    }
    if (retake) {
      if (wantRetakes) {
        edits.push({
          first_word_id: words[i].id, last_word_id: words[i + retake - 1].id,
          start: words[i].start, end: words[i + retake].start,
          reason: `Possible retake: repeated ${JSON.stringify(tokens.slice(i, i + retake).join(" "))}; keeps the second attempt.`,
        });
      }
      i += retake;
    } else if (filler) {
      edits.push({
        first_word_id: words[i].id, last_word_id: words[i + filler - 1].id,
        start: words[i].start, end: words[i + filler - 1].end,
        reason: `Possible filler: ${words.slice(i, i + filler).map(word => word.text).join(" ")}`,
        confidence: words[i].confidence,
      });
      i += filler;
    } else {
      i += 1;
    }
  }
  if (kinds.includes("pauses") && words.length) {
    for (const pause of transcript.pauses) {
      if (pause.end - pause.start < pauseSeconds) continue;
      edits.push({ start: pause.start + keepSeconds / 2, end: pause.end - keepSeconds / 2,
        reason: "Gap between aligned words; verify before removing." });
    }
  }
  return edits.sort((a, b) => a.start - b.start);
}

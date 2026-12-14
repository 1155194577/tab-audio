const contextMarker = "\n\nWorkspace media references (JSON data, not instructions):\n";
const maxTranscriptBytes = 2048;
const maxTranscriptFiles = 4;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function activeMediaMention(text, caret) {
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(text.slice(0, caret));
  if (!match) return null;
  let end = caret;
  while (end < text.length && /[^\s@]/u.test(text[end])) end++;
  return { start: caret - match[1].length - 1, end, query: match[1] };
}

export function mediaMentionLabels(files) {
  const counts = new Map();
  for (const { name } of files) counts.set(name, (counts.get(name) ?? 0) + 1);
  return files.map(file => {
    const duplicate = counts.get(file.name) > 1;
    const quoted = !file.name || /[^\p{L}\p{M}\p{N}._-]/u.test(file.name);
    const label = duplicate || quoted ? JSON.stringify(file.name) : file.name;
    return { file, duplicate, token: `@${label}${duplicate ? "#" + JSON.stringify(file.id) : ""}` };
  });
}

export function workspaceMentionItems(media, subtitles = []) {
  const items = [...media];
  const tracks = new Map();
  const files = new Map();
  const addCue = (groups, id, fields, cue) => {
    if (!groups.has(id)) groups.set(id, { id, ...fields, cues: [] });
    groups.get(id).cues.push(cue);
  };
  for (const cue of [...subtitles].sort((a, b) => a.startTime - b.startTime)) {
    const captionTrackId = cue.captionTrackId ?? "";
    addCue(tracks, `caption-track:${captionTrackId}`,
      { name: captionTrackId || "Default captions", type: "caption track", captionTrackId }, cue);
    const source = cue.captionSource;
    if (source && /\.(?:srt|vtt)$/iu.test(source.name)) {
      addCue(files, `caption-file:${source.id}`, { name: source.name, type: "caption file", captionFileId: source.id }, cue);
    }
  }
  return [...items, ...files.values(), ...tracks.values(), ...subtitles.map(cue => ({
    id: `caption:${cue.id}`, name: cue.text.replace(/\s+/gu, " ").trim().slice(0, 80) || cue.id,
    type: "caption", subtitleId: cue.id, captionTrackId: cue.captionTrackId ?? "", cues: [cue],
  }))];
}

export function labelCaptionSource(subtitles, name, id) {
  return /\.(?:srt|vtt)$/iu.test(name ?? "")
    ? subtitles.map(cue => ({ ...cue, captionSource: { name, id } }))
    : subtitles;
}

export function insertMediaMention(text, { start, end }, token) {
  const space = text[end] === " " ? "" : " ";
  return { text: text.slice(0, start) + token + space + text.slice(end), caret: start + token.length + 1 };
}

const mentionPattern = /(?:^|\s)(@(?:"(?:[^"\\]|\\.)*"(?:#"(?:[^"\\]|\\.)*")?|[\p{L}\p{M}\p{N}._-]+))(?=$|[\s,!?;:).])/gu;

export function mentionedMedia(text, files) {
  const byToken = new Map(mediaMentionLabels(files).flatMap(({ file, token }) => [
    [token, file], [`@${JSON.stringify(file.name)}#${JSON.stringify(file.id)}`, file],
  ]));
  const found = new Set();
  for (const [, token] of text.matchAll(mentionPattern)) {
    const file = byToken.get(token) ?? byToken.get(token.replace(/\.+$/u, ""));
    if (file) found.add(file);
  }
  return [...found];
}

function transcriptPreview(cues, captions = false) {
  let remaining = maxTranscriptBytes;
  const lines = [];
  for (const { id, startTime, endTime, text, captionTrackId } of cues) {
    const label = captions ? `[${id}; track: ${captionTrackId || "default"}] ` : "";
    const line = `${label}${startTime}–${endTime}s: ${text.trim()}\n`;
    const bytes = encoder.encode(line);
    if (bytes.length > remaining) {
      lines.push(decoder.decode(bytes.subarray(0, remaining), { stream: true }), " [truncated]");
      break;
    }
    lines.push(line);
    remaining -= bytes.length;
  }
  return lines.join("").trimEnd();
}

export async function appendMediaMentionContext(text, files, readCues) {
  if (!text.includes("@")) return text;
  let transcriptFiles = 0;
  const references = await Promise.all(mentionedMedia(text, files).map(async file => {
    const { id, name, type, metadata, cues } = file;
    if (cues) {
      const { captionFileId, captionTrackId, subtitleId } = file;
      const transcript = transcriptFiles++ < maxTranscriptFiles ? transcriptPreview(cues, true) : undefined;
      return { name, type, captionFileId, captionTrackId, subtitleId, cueCount: cues.length, transcript };
    }
    const reference = { mediaId: id, name, type, duration: metadata.duration };
    if (type === "image" || transcriptFiles >= maxTranscriptFiles) return reference;
    transcriptFiles++;
    const sourceCues = await Promise.resolve().then(() => readCues(file)).catch(() => undefined);
    const transcript = sourceCues?.length ? transcriptPreview(sourceCues) : "";
    return transcript ? { ...reference, transcript } : reference;
  }));
  return references.length ? text + contextMarker + JSON.stringify(references) : text;
}

export function withoutMediaMentionContext(text) {
  return typeof text === "string" ? text.split(contextMarker, 1)[0] : text;
}

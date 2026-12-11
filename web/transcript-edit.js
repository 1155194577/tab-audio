import { diffArrays } from "diff";

export function transcriptText(words) {
  return words.map((word, index) =>
    (index === 0 ? "" : words[index - 1].paragraph === word.paragraph ? " " : "\n") + word.text
  ).join("");
}

const wordKey = (text) => {
  const normalized = text.normalize("NFC").toLowerCase();
  return normalized.replace(/^[\p{P}]+|[\p{P}]+$/gu, "") || normalized;
};

export function alignTranscript(words, text) {
  const tokens = [...text.matchAll(/\r\n?|\n|\S+/g)].map((match) => {
    const [text] = match;
    const start = match.index;
    const span = { start, end: start + text.length };
    return /^[\r\n]/.test(text) ? { ...span, newline: true } : { ...span, text };
  });
  const target = tokens.filter((token) => !token.newline);
  const sourceKeys = words.map((word) => wordKey(word.text));
  const targetKeys = target.map((token) => wordKey(token.text));
  const used = new Set();
  let sourceIndex = 0;
  let targetIndex = 0;
  // Bound the diff cost for large replacements; unmatched tokens still reuse source clips.
  const changes = diffArrays(sourceKeys, targetKeys, { maxEditLength: 1024 }) ?? [];
  for (const { count, added, removed } of changes) {
    if (added) targetIndex += count;
    else if (removed) sourceIndex += count;
    else for (let i = 0; i < count; i++) {
      used.add(sourceIndex);
      target[targetIndex++].source = words[sourceIndex++].source;
    }
  }

  const options = new Map();
  sourceKeys.forEach((key, index) => {
    if (!options.has(key)) options.set(key, { all: [], unused: [], next: 0 });
    const group = options.get(key);
    group.all.push(words[index].source);
    if (!used.has(index)) group.unused.push(words[index].source);
  });
  target.forEach((token, index) => {
    if (token.source !== undefined) return;
    const group = options.get(targetKeys[index]);
    if (group) token.source = group.unused[group.next++] ?? group.all[0];
  });
  return tokens;
}

export function transcriptParts(words, text) {
  return alignTranscript(words, text).map(({ newline, text, source }) => newline ? { newline } : { text, source });
}

export function affectsWord(suggestion, word) {
  return (suggestion.timelineCuts ?? [suggestion.cut]).some((cut) => word.start < cut.end && cut.start < word.end);
}

export function suggestionEdits(words, text, suggestions) {
  const positions = alignTranscript(words, text);
  const bySource = new Map(words.map((word) => [word.source, word]));
  return suggestions.flatMap((suggestion, index) => {
    if (suggestion.decision !== "pending") return [];
    const ranges = [];
    for (const token of positions) {
      const word = bySource.get(token.source);
      if (!word || !affectsWord(suggestion, word)) continue;
      const end = token.end + (text.slice(token.end).match(/^[^\S\r\n]+/)?.[0].length ?? 0);
      const previous = ranges.at(-1);
      if (previous?.end === token.start) previous.end = end;
      else ranges.push({ start: token.start, end });
    }
    return ranges.length ? [{ index, title: suggestion.reason, ranges }] : [];
  });
}

import { diffArrays } from "diff";
import { unspokenToken } from "./alignment.js";

export function transcriptChanged(previous, text, reference) {
  return previous.text !== text || previous.reference !== reference;
}

export function transcriptText(words) {
  return words.map((word, index) =>
    (index === 0 ? "" : words[index - 1].paragraph === word.paragraph ? " " : "\n") + word.text
  ).join("");
}

const wordKey = (text) => {
  const spoken = (text.match(/\S+/g) ?? []).filter(token => !unspokenToken.test(token)).join(" ");
  const normalized = (spoken || text).normalize("NFC").toLowerCase();
  return normalized.replace(/^[\p{P}]+|[\p{P}]+$/gu, "") || normalized;
};

function* spanGroups(spans) {
  let group = [];
  let end = 0;
  for (const span of spans) {
    if (group.length && span.start >= end) {
      yield group;
      group = [];
    }
    group.push(span);
    end = Math.max(end, span.end);
  }
  if (group.length) yield group;
}

export function alignTranscript(words, text, reference = words) {
  const grouped = new Map();
  for (const { text } of [...words, ...reference]) {
    if (!/\s/.test(text)) continue;
    const first = text.match(/^\S+/)?.[0];
    if (first) grouped.set(first, (grouped.get(first) ?? new Set()).add(text));
  }
  const tokens = [...text.matchAll(/\r\n?|\n|\S+/g)].map((match) => {
    const [text] = match;
    const start = match.index;
    const span = { start, end: start + text.length };
    return /^[\r\n]/.test(text) ? { ...span, newline: true } : { ...span, text };
  });
  const spans = [];
  for (const [i, token] of tokens.entries()) {
    const candidates = grouped.get(token.text);
    if (!candidates) continue;
    for (const candidate of candidates) {
      const end = token.start + candidate.length;
      if (!text.startsWith(candidate, token.start) || (end !== text.length && !/\s/.test(text[end]))) continue;
      const priority = (candidate.includes("\n") ? 2 : 0) + (unspokenToken.test(token.text) ? 0 : 1);
      spans.push({ i, start: token.start, end, text: candidate, priority });
    }
  }
  spans.sort((a, b) => a.i - b.i || b.end - a.end);
  const groups = [...spanGroups(spans)];
  const covered = new Uint8Array(tokens.length);
  while (groups.length) {
    const group = groups.pop();
    let furthestEnd = 0;
    let best;
    for (const span of group) {
      if (span.end <= furthestEnd) continue;
      furthestEnd = span.end;
      if (!best || span.priority < best.priority) best = span;
    }
    const { i, start, end, text } = best;
    let next = i + 1;
    while (tokens[next]?.start < end) next++;
    tokens[i].text = text;
    tokens[i].end = end;
    covered.fill(1, i + 1, next);
    for (const remaining of spanGroups(group.filter(span => span.end <= start || span.start >= end))) {
      groups.push(remaining);
    }
  }
  const parts = tokens.filter((_, i) => covered[i] !== 1);
  const target = parts.filter((token) => !token.newline);
  const available = new Set(words.map((word) => word.source));
  const sourceKeys = reference.map((word) => wordKey(word.text));
  const targetKeys = target.map((token) => wordKey(token.text));
  const sourceForms = new Map();
  const targetCounts = new Map();
  sourceKeys.forEach((key, i) => {
    if (!sourceForms.has(key)) sourceForms.set(key, { indices: [], texts: new Set() });
    const forms = sourceForms.get(key);
    forms.indices.push(i);
    forms.texts.add(reference[i].text);
  });
  for (const key of targetKeys) targetCounts.set(key, (targetCounts.get(key) ?? 0) + 1);
  const preferredSources = new Map();
  const neighbors = sourceKeys.map((key, i) => [i - 1, i + 1]);
  for (let i = 1; i < sourceKeys.length; i++) {
    if (sourceKeys[i] === sourceKeys[i - 1]) neighbors[i][0] = neighbors[i - 1][0];
  }
  for (let i = sourceKeys.length - 2; i >= 0; i--) {
    if (sourceKeys[i] === sourceKeys[i + 1]) neighbors[i][1] = neighbors[i + 1][1];
  }
  targetKeys.forEach((key, i) => {
    const candidates = sourceForms.get(key)?.indices;
    if (targetCounts.get(key) !== 1 || !candidates || candidates.length < 2) return;
    let bestScore = -1;
    for (const j of candidates) {
      const context = neighbors[j].filter((index, side) =>
        sourceKeys[index] !== undefined && sourceKeys[index] === targetKeys[i + (side ? 1 : -1)]
      ).length;
      const score = 2 * context + Number(reference[j].text === target[i].text);
      if (score <= bestScore) continue;
      bestScore = score;
      preferredSources.set(key, j);
    }
  });
  const used = new Set();
  const matched = new Set();
  let sourceIndex = 0;
  let targetIndex = 0;
  // Bound the diff cost for large replacements; unmatched tokens still reuse source clips.
  const changes = diffArrays(reference.map(({ text }, i) => ({ text, key: sourceKeys[i], index: i })),
    target.map(({ text }, i) => ({ text, key: targetKeys[i] })), {
      maxEditLength: 1024,
      comparator: (source, target) => {
        if (source.key !== target.key) return false;
        const preferred = preferredSources.get(source.key);
        if (preferred !== undefined) return source.index === preferred;
        const forms = sourceForms.get(source.key);
        return source.text === target.text || forms.indices.length <= targetCounts.get(target.key) || !forms.texts.has(target.text);
      },
    }) ?? [];
  for (const { count, added, removed } of changes) {
    if (added) targetIndex += count;
    else if (removed) sourceIndex += count;
    else for (let i = 0; i < count; i++) {
      const source = reference[sourceIndex++].source;
      if (available.has(source) || source === undefined) {
        used.add(source);
        matched.add(targetIndex);
        target[targetIndex].source = source;
      }
      targetIndex++;
    }
  }

  const options = new Map();
  words.forEach(({ text, source }) => {
    const key = wordKey(text);
    if (!options.has(key)) options.set(key, { all: [], unused: [], next: 0 });
    const group = options.get(key);
    group.all.push(source);
    if (!used.has(source)) group.unused.push(source);
  });
  target.forEach((token, index) => {
    if (matched.has(index)) return;
    const group = options.get(targetKeys[index]);
    if (group) token.source = group.unused[group.next++] ?? group.all[0];
  });
  return parts;
}

export function transcriptParts(words, text, reference) {
  return alignTranscript(words, text, reference).map(({ newline, text, source }) => newline ? { newline } : { text, source });
}

export function playheadEditorOffset(session, applied, draft, reference, cursor) {
  const { editWords, removed, arrangedPreview } = session;
  const visible = removed.flatMap((isRemoved, i) => isRemoved ? [] : [i]);
  if (!visible.length) return;
  const next = visible.findIndex((i) => i >= cursor);
  const index = next === -1 ? visible.length - 1 : next;
  const preview = arrangedPreview ? applied : { words: editWords, text: transcriptText(editWords) };
  const played = alignTranscript(preview.words, preview.text, preview.reference).filter((part) => !part.newline)[index];
  if (!played) return;
  const words = alignTranscript(editWords, draft, reference).filter((part) => !part.newline);
  if (!transcriptChanged(preview, draft, reference)) return words[index]?.start;
  return words.filter((word) => played.source !== undefined ? word.source === played.source : word.text === played.text)
    .reduce((closest, word) =>
      !closest || Math.abs(word.start - played.start) < Math.abs(closest.start - played.start) ? word : closest
    , null)?.start;
}

export function affectsWord(suggestion, word) {
  return (suggestion.timelineCuts ?? [suggestion.cut]).some((cut) => word.start < cut.end && cut.start < word.end);
}

export function suggestionEdits(words, text, suggestions, reference, scopeFor) {
  const positions = alignTranscript(words, text, reference);
  const bySource = new Map(words.map((word) => [word.source, word]));
  return suggestions.flatMap((suggestion, index) => {
    if (suggestion.decision !== "pending") return [];
    const span = scopeFor?.(index);
    const ranges = [];
    let draftOnly = false;
    for (const token of positions) {
      const word = bySource.get(token.source);
      if (!word || !affectsWord(suggestion, word)) continue;
      if (span && !(token.start < span.end && span.start < token.end && span.start < span.end)) {
        draftOnly = true;
        continue;
      }
      const end = token.end + (text.slice(token.end).match(/^[^\S\r\n]+/)?.[0].length ?? 0);
      const previous = ranges.at(-1);
      if (previous?.end === token.start) previous.end = end;
      else ranges.push({ start: token.start, end });
    }
    return ranges.length ? [{ index, title: suggestion.reason, ranges, ...(draftOnly && { draftOnly }) }] : [];
  });
}

export function inlineReviews(words, text, suggestions, reference, scopeFor) {
  const removals = new Map(suggestionEdits(words, text, suggestions, reference, scopeFor).map((edit) => [edit.index, edit]));
  const positions = alignTranscript(words, text, reference);
  const bySource = new Map(words.map((word) => [word.source, word]));
  return suggestions.flatMap((suggestion, index) => {
    if (suggestion.decision !== "pending") return [];
    const removal = removals.get(index);
    if (removal) {
      const { ranges, draftOnly } = removal;
      return [{ index, start: ranges[0].start, ranges, ...(draftOnly && { draftOnly }) }];
    }
    if (words.some((word) => affectsWord(suggestion, word))) return [];
    const time = (suggestion.timelineCuts?.[0] ?? suggestion.cut).start;
    const tokens = positions.filter((token) => bySource.has(token.source));
    const before = tokens.filter((token) => bySource.get(token.source).end <= time).at(-1);
    const after = tokens.find((token) => bySource.get(token.source).start >= time);
    const start = before?.end ?? after?.start;
    return start == null ? [] : [{ index, start, ranges: [] }];
  });
}

export function nearestReview(reviews, offset) {
  const distance = (review) => Math.min(...(review.ranges.length ? review.ranges : [{ start: review.start, end: review.start }])
    .map(({ start, end }) => Math.max(start - offset, offset - end, 0)));
  return reviews.reduce((best, review) => !best || distance(review) < distance(best) ? review : best, null);
}

export function rewriteSelection(words, text, reference, { start, end }) {
  const sources = alignTranscript(words, text, reference)
    .filter((part) => !part.newline && part.start < end && start < part.end)
    .map((part) => part.source).filter((source) => source !== undefined);
  return { text: text.slice(start, end), sources };
}

export function plannerScope(words, text, reference, span) {
  const parts = alignTranscript(words, text, reference).filter((part) => part.source !== undefined);
  const sources = (items) => [...new Set(items.map((part) => part.source))];
  return {
    visible: sources(parts),
    selected: span ? sources(parts.filter((part) => part.start < span.end && span.start < part.end)) : null,
    ...(span && { span }),
  };
}

export function sameRewriteScope(a, b) {
  return a.text === b.text && a.sources.length === b.sources.length && a.sources.every((source, i) => source === b.sources[i]);
}

export function keptAfterCut(words, text, ranges, reference) {
  let cut = 0;
  return alignTranscript(words, text, reference).flatMap((token) => {
    while (ranges[cut]?.end <= token.start) cut++;
    if (token.newline || ranges[cut]?.start <= token.start) return [];
    return [{ text: token.text, source: token.source }];
  });
}

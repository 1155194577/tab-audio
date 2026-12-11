export const sampleRate = 16000;
export const maxAlignmentSeconds = 600;
const alphabet = " ETAONIHSRDLUMWCFGYPBVK'XJQZ";
const ids = Object.fromEntries([...alphabet].map((char, i) => [char, i + 4]));
const vocabSize = 32;
export const unspokenToken = /^[\p{P}\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f]+$/u;

export function spokenLineIndex(lines) {
  return Math.max(0, lines.findIndex(line => line.match(/\S+/g)?.some(token => !unspokenToken.test(token))));
}

export function transcriptWords(text) {
  const words = [];
  let leading = "";
  let leadingParagraph;
  const separator = (paragraph) => leadingParagraph === paragraph ? " " : "\n";
  text.trim().split(/\n\s*\n/).forEach((line, paragraph) => {
    for (const [text] of line.matchAll(/\S+/g)) {
      if (unspokenToken.test(text)) {
        const previous = words.at(-1);
        if (previous?.paragraph === paragraph) previous.text += " " + text;
        else {
          leading += (leading ? separator(paragraph) : "") + text;
          leadingParagraph = paragraph;
        }
      } else {
        words.push({ text: leading ? leading + separator(paragraph) + text : text, paragraph });
        leading = "";
      }
    }
  });
  if (words.length && leading) words.at(-1).text += "\n" + leading;
  return words;
}

export function ctcTarget(words) {
  const spans = [];
  const tokens = [];
  for (const { text } of words) {
    const normalized = text.normalize("NFD").replace(/[\p{Mark}\u200d]/gu, "").replaceAll("’", "'").toUpperCase();
    if (/[^A-Z'\s\p{P}\p{S}]/u.test(normalized)) throw new Error("Unsupported transcript characters");
    const letters = normalized.replace(/[^A-Z']/g, "").replace(/^'+|'+$/g, "");
    if (!letters) throw new Error("No English letters to align");
    if (tokens.length) tokens.push(ids[" "]);
    const start = tokens.length;
    for (const char of letters) tokens.push(ids[char]);
    spans.push([start, tokens.length - 1]);
  }
  return { tokens, spans };
}

export function alignCtc(words, target, logits, frameTimes, duration) {
  const { tokens, spans } = target;
  const frames = frameTimes.length;
  const states = tokens.length * 2 + 1;
  if (tokens.length > frames || states * frames > 40_000_000 || logits.length !== frames * vocabSize) {
    throw new Error("Transcript exceeds the model alignment budget");
  }
  const symbols = new Uint8Array(states);
  tokens.forEach((token, i) => { symbols[2 * i + 1] = token; });
  const skip = symbols.map((symbol, s) => Number(symbol !== 0 && s > 1 && symbol !== symbols[s - 2]));
  let previous = new Float32Array(states).fill(-Infinity);
  let next = new Float32Array(states);
  previous[0] = 0;
  const back = new Uint8Array(frames * states);
  for (let t = 0; t < frames; t++) {
    for (let s = 0; s < states; s++) {
      let score = previous[s];
      let step = 0;
      if (s > 0 && previous[s - 1] > score) {
        score = previous[s - 1];
        step = 1;
      }
      if (skip[s] && previous[s - 2] > score) {
        score = previous[s - 2];
        step = 2;
      }
      next[s] = score + logits[t * vocabSize + symbols[s]];
      back[t * states + s] = step;
    }
    [previous, next] = [next, previous];
  }
  let state = previous[states - 1] > previous[states - 2] ? states - 1 : states - 2;
  if (!Number.isFinite(previous[state])) throw new Error("Transcript cannot fit the recording");
  const starts = new Int32Array(tokens.length);
  const ends = new Int32Array(tokens.length).fill(-1);
  const margins = new Float32Array(tokens.length).fill(Infinity);
  for (let t = frames - 1; t >= 0; t--) {
    if (state % 2) {
      const token = (state - 1) / 2;
      starts[token] = t;
      if (ends[token] < 0) ends[token] = t;
      const row = logits.subarray(t * vocabSize, (t + 1) * vocabSize);
      margins[token] = Math.min(margins[token], Math.max(...row) - row[tokens[token]]);
    }
    state -= back[t * states + state];
  }
  const meanMargin = margins.reduce((sum, margin) => sum + margin, 0) / tokens.length;
  if (meanMargin > 5) throw new Error("Transcript does not closely match the recording");

  const boundary = (t) => t === 0 ? Math.max(0, frameTimes[0] - 0.01)
    : t === frames ? Math.min(duration, frameTimes[t - 1] + 0.01)
      : (frameTimes[t - 1] + frameTimes[t]) / 2;
  return spans.map(([first, last], i) => ({
    ...words[i],
    start: boundary(starts[first]),
    end: boundary(ends[last] + 1),
  }));
}

export function alignBySpeech(words, audio, duration) {
  const window = sampleRate / 50;
  const levels = [];
  for (let i = 0; i < audio.length; i += window) {
    const end = Math.min(i + window, audio.length);
    let energy = 0;
    for (let j = i; j < end; j++) energy += audio[j] ** 2;
    levels.push(Math.sqrt(energy / (end - i)));
  }
  const sorted = [...levels].sort((a, b) => a - b);
  const peak = sorted.at(-1);
  if (!(peak > 0.0001)) throw new Error("No speech detected. Check the recording and try again.");
  const threshold = Math.max(0.0001, Math.min(peak * 0.2, sorted[Math.floor(levels.length * 0.2)] * 3), peak * 0.035);
  const voiced = [];
  for (let i = 0; i < levels.length; i++) {
    if (levels[i] >= threshold || levels[i - 1] >= threshold || levels[i + 1] >= threshold) voiced.push(i * window);
  }
  const weights = words.map(({ text }) => {
    const letters = text.toLowerCase().replace(/[^a-z]/g, "").replace(/(.)e$/, "$1");
    return Math.max(1, letters.match(/[aeiouy]+/g)?.length ?? Math.ceil(text.length / 4));
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const lastFrame = Math.min(window, audio.length - voiced.at(-1));
  const voicedSamples = (voiced.length - 1) * window + lastFrame;
  const time = (units, end) => {
    const position = units / total * voicedSamples;
    const frame = Math.min(voiced.length - 1, end ? Math.ceil(position / window) - 1 : Math.floor(position / window));
    return Math.min(duration, (voiced[frame] + position - frame * window) / sampleRate);
  };
  let units = 0;
  return words.map((word, i) => ({ ...word, start: time(units, false), end: time(units += weights[i], true) }));
}

import { maxSlides, validVideoBullets } from "../worker/video-draft.js";

export const clampVideoSlideIndex = (index, count) => Math.max(0, Math.min(index, count - 1));

export const normalizeVideoBullets = bullets => bullets.map(bullet => bullet.trim()).filter(Boolean);

export function editVideoBullets(text) {
  const lines = text.split("\n");
  return validVideoBullets(normalizeVideoBullets(lines)) ? lines : null;
}

export function moveVideoSlide(slides, from, to) {
  if (from === to || !slides[from] || !slides[to]) return slides;
  const ordered = [...slides];
  const [moved] = ordered.splice(from, 1);
  ordered.splice(to, 0, moved);
  return ordered.map((slide, i) => slide === slides[i] ? slide :
    { ...slide, firstWord: slides[i].firstWord, lastWord: slides[i].lastWord });
}

export function insertVideoSlide(slides, words, index) {
  if (slides.length >= maxSlides || !slides[index] || !words.length) return null;
  const { firstWord, lastWord } = slides[index];
  const first = words.findIndex(word => word.id === firstWord);
  const last = words.findIndex(word => word.id === lastWord);
  const next = slides[index + 1];
  const nextStart = next ? words.findIndex(word => word.id === next.firstWord) : words.length;
  if (first < 0 || last < first || nextStart <= last) return null;
  const result = [...slides];
  let start = last + 1;
  let end = nextStart - 1;
  if (start > end) {
    if (first === last) return null;
    start = first + Math.ceil((last - first + 1) / 2);
    end = last;
    result[index] = { ...slides[index], lastWord: words[start - 1].id };
  }
  result.splice(index + 1, 0, {
    firstWord: words[start].id, lastWord: words[end].id, title: "New slide", bullets: [], notes: "",
  });
  return result;
}

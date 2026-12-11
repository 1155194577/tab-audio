export function retainModifyDraft(draft, session) {
  if (!draft || !session.canEditTranscript || session.words.length !== draft.words.length ||
      !session.words.slice(draft.start, draft.end).some((_, i) => !session.removed[draft.start + i])) {
    return null;
  }
  const unchanged = session.words.every(({ text, start, end, paragraph }, i) => {
    const previous = draft.words[i];
    return text === previous.text && start === previous.start &&
      end === previous.end && paragraph === previous.paragraph;
  });
  return unchanged ? draft : null;
}

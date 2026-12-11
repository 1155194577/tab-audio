export function retainModifyDraft(draft, session) {
  if (!draft || !session.canEditTranscript || draft.end > session.words.length ||
      !session.words.slice(draft.start, draft.end).some((_, i) => !session.removed[draft.start + i])) {
    return null;
  }
  const unchanged = session.words.slice(draft.start, draft.end).every(({ text, start, end, paragraph }, i) => {
    const previous = draft.words[draft.start + i];
    return text === previous.text && start === previous.start &&
      end === previous.end && paragraph === previous.paragraph;
  });
  return unchanged ? draft : null;
}

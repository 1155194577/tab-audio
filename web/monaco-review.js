import { nearestReview } from "./transcript-edit.js";

export function trackPlannerRanges(model, selections, indexes, decoration) {
  model.changeDecorations(({ removeDecoration, addDecoration }) => {
    for (const index of indexes) {
      const old = selections.get(index);
      if (old) removeDecoration(old);
      if (decoration) selections.set(index, addDecoration(decoration.range, decoration.options));
      else selections.delete(index);
    }
  });
}

export function capturePlannerRanges(model, selections) {
  return [...selections.values()].map((id) => [id, model.getDecorationRange(id)]);
}

export function restorePlannerRanges(model, ranges) {
  if (!ranges.length) return;
  model.changeDecorations(({ changeDecoration }) => {
    for (const [id, range] of ranges) {
      if (range && model.getDecorationRange(id)) changeDecoration(id, range);
    }
  });
}

export function installInlineReview(monaco, editor, model, { proposed, current, review }) {
  const marks = editor.createDecorationsCollection();
  const reviewVisible = editor.createContextKey("tabAudioReviewVisible", false);
  let timer, snoozeTimer, active, pill, menu, spot;
  let jumped = false, collapsed = false, snoozed = false;
  const caret = () => model.getOffsetAt(editor.getPosition());
  const position = () => model.getPositionAt(active.start);
  const range = ({ start, end }) => monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end));
  const available = () => current().visible && !current().readOnly && !current().modifying() && !menu;
  const closeMenu = () => {
    if (menu) editor.removeContentWidget(menu);
    menu = null;
    reviewVisible.set(Boolean(active && !snoozed && available()));
  };
  const paint = () => {
    marks.clear();
    if (pill) editor.removeGlyphMarginWidget(pill);
    pill = null;
    reviewVisible.set(Boolean(active && !snoozed && available()));
    if (!active || !current().visible) return;
    const node = document.createElement("button");
    node.type = "button";
    node.className = "tab-audio-pill";
    node.textContent = snoozed ? "Ⅱ" : "Tab⇥";
    node.title = snoozed ? "Resume suggestions" : "Inline Suggestion (Tab)";
    node.setAttribute("aria-label", node.title);
    node.onmousedown = (event) => event.preventDefault();
    node.onclick = () => snoozed ? resume() : openMenu();
    pill = {
      getId: () => "tab-audio-pill", getDomNode: () => node,
      getPosition: () => ({ lane: monaco.editor.GlyphMarginLane.Left, zIndex: 1,
        range: monaco.Range.fromPositions(position()) }),
    };
    editor.addGlyphMarginWidget(pill);
    if (collapsed || snoozed) return;
    const last = active.ranges.at(-1);
    const end = last?.end ?? active.start;
    const following = model.getValue().slice(end).match(/^[^\S\r\n]*([^\s]+(?:[^\S\r\n]+[^\s]+){0,3})/)?.[1];
    marks.set([...active.ranges.map((part) => ({
      range: range(part), options: { inlineClassName: "tab-audio-cut-ghost" },
    })), {
      range: range({ start: end, end }),
      options: { showIfCollapsed: true, before: {
        content: last ? `  ↳ ${following || "Remove"}  ` : "  ↳ Shorter gap  ",
        inlineClassName: "tab-audio-cut-note", cursorStops: monaco.editor.InjectedTextCursorStops.None,
      } },
    }]);
  };
  const hide = () => {
    clearTimeout(timer);
    if (snoozed) return;
    closeMenu();
    if (active) current().onProposal(null);
    active = null;
    jumped = false;
    paint();
  };
  const watch = (offset, force = false) => {
    if (!force && offset === spot) return;
    spot = offset;
    hide();
    if (offset == null || snoozed || !available() || !editor.getSelection().isEmpty()) return;
    timer = setTimeout(() => {
      if (!available() || !editor.getSelection().isEmpty()) return;
      active = nearestReview(proposed(), offset);
      if (active) {
        current().onProposal(active.index);
        paint();
      }
    }, 1000);
  };
  const resume = () => {
    clearTimeout(snoozeTimer);
    snoozed = false;
    watch(spot ?? caret(), true);
  };
  const decide = (accept) => {
    if (!active || snoozed) return;
    if (accept && !jumped && caret() !== active.start) {
      jumped = true;
      editor.setPosition(position());
      editor.revealPositionInCenterIfOutsideViewport(position());
      editor.focus();
      return;
    }
    review(active.index, accept);
  };
  const openMenu = () => {
    if (menu || !active) return;
    const node = document.createElement("div");
    node.className = "tab-audio-suggestion-menu";
    node.setAttribute("aria-label", "Inline Suggestion");
    node.onkeydown = (event) => {
      if (event.key === "Escape") { event.stopPropagation(); closeMenu(); editor.focus(); }
    };
    for (const [label, run] of [
      ["Go To / Accept", () => decide(true)], ["Reject", () => decide(false)],
      [collapsed ? "Show Expanded" : "Show Collapsed", () => { collapsed = !collapsed; paint(); }],
      ["Snooze", () => {
        snoozed = true;
        current().onProposal(null);
        paint();
        snoozeTimer = setTimeout(resume, 300000);
      }],
      ["Feedback", () => current().onFeedback(active.index)],
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.onclick = () => { closeMenu(); editor.focus(); run(); };
      node.append(button);
    }
    menu = {
      getId: () => "tab-audio-suggestion-menu", getDomNode: () => node,
      getPosition: () => ({ position: position(), preference: [monaco.editor.ContentWidgetPositionPreference.BELOW,
        monaco.editor.ContentWidgetPositionPreference.ABOVE] }),
    };
    editor.addContentWidget(menu);
    reviewVisible.set(false);
    editor.render();
    node.firstChild.focus();
  };
  const reviewWhen = "editorTextFocus && tabAudioReviewVisible && !inlineSuggestionVisible";
  editor.addCommand(monaco.KeyCode.Tab, () => decide(true), reviewWhen);
  editor.addCommand(monaco.KeyCode.Escape, () => decide(false), reviewWhen);
  const subscriptions = [
    editor.onKeyDown((event) => {
      if (event.browserEvent.repeat && reviewVisible.get() &&
          (event.keyCode === monaco.KeyCode.Tab || event.keyCode === monaco.KeyCode.Escape)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }),
    editor.onDidChangeCursorSelection(({ selection }) => {
      if (!(jumped && caret() === active?.start)) watch(selection.isEmpty() ? caret() : null, true);
    }),
    editor.onMouseMove(({ target }) => {
      if (active || !available() || !editor.getSelection().isEmpty()) return;
      if (target.type === monaco.editor.MouseTargetType.CONTENT_TEXT) watch(model.getOffsetAt(target.position));
      else watch(null);
    }),
    editor.onMouseLeave(() => {
      if (!active) watch(null);
    }),
  ];
  return {
    hide,
    watchCaret: () => watch(caret(), true),
    active: () => active && !snoozed,
    decide,
    sync() {
      if (!current().visible || current().readOnly) {
        closeMenu();
        hide();
        paint();
      } else if (active && !snoozed) {
        const updated = proposed().find(({ index }) => index === active.index);
        if (!updated) { closeMenu(); watch(spot, true); }
        else if (JSON.stringify(updated) !== JSON.stringify(active)) { active = updated; paint(); }
      }
    },
    dispose() {
      clearTimeout(timer);
      clearTimeout(snoozeTimer);
      subscriptions.forEach((subscription) => subscription.dispose());
    },
  };
}

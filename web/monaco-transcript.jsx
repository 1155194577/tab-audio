import { Box, Typography } from "@mui/material";
import * as monaco from "monaco-editor/editor/editor.main.js";
import { useEffect, useRef } from "react";
import { keptAfterCut, suggestionEdits } from "./transcript-edit.js";

globalThis.MonacoEnvironment = {
  getWorker: () => new Worker(new URL("./monaco-worker.js", import.meta.url), { type: "module" }),
};

function rangeAt(model, { start, end }) {
  return monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end));
}

export function MonacoTranscript({ visible, text, reference: initialReference, theme, readOnly,
  onChange, onSave, onReview, onReviewHistory, words, suggestions, actions }) {
  const host = useRef(null);
  const editor = useRef(null);
  const current = useRef(null);
  current.current = { onChange, onSave, onReview, onReviewHistory, words, suggestions };
  useEffect(() => {
    const model = monaco.editor.createModel(text, "plaintext");
    const instance = monaco.editor.create(host.current, {
      model, theme, ariaLabel: "Edit transcript", automaticLayout: true, wordWrap: "on",
      minimap: { enabled: false }, scrollBeyondLastLine: false, fontSize: 15,
      lightbulb: { enabled: "on" },
      quickSuggestions: false, wordBasedSuggestions: "off", tabFocusMode: true,
    });
    editor.current = instance;
    instance.addAction({
      id: "tab-audio-save", label: "Save transcript edits",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => current.current.onSave(),
    });
    let reference = initialReference;
    let version = model.getAlternativeVersionId();
    let textBefore = model.getValue();
    const reviews = new Map();
    const proposed = () => suggestionEdits(current.current.words, model.getValue(), current.current.suggestions, reference);
    const review = (index, accept) => {
      const ranges = accept ? proposed().find((item) => item.index === index)?.ranges : undefined;
      const before = version;
      const beforeReference = reference;
      const afterReference = ranges ? keptAfterCut(current.current.words, model.getValue(), ranges, reference) : reference;
      if (!current.current.onReview(index, accept)) return;
      instance.pushUndoStop();
      if (ranges) {
        reference = afterReference;
        instance.executeEdits("tab-audio-suggestion", ranges.map((part) => ({
          range: rangeAt(model, part), text: "",
        })));
      } else {
        // Give an audio-only review a native undo step without changing the transcript.
        const first = model.getValue().match(/^\r\n|^[\s\S]/u)?.[0];
        if (first) {
          instance.executeEdits("tab-audio-review", [{ range: rangeAt(model, { start: 0, end: first.length }), text: first }]);
        } else {
          model.pushEOL(model.getEOL() === "\n" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
        }
      }
      instance.pushUndoStop();
      reviews.set(version, { before, beforeReference, afterReference: reference });
    };
    const commandId = `tab-audio-review:${model.uri}`;
    const reviewCommand = monaco.editor.registerCommand(commandId, (_, index, actionVersion) => {
      if (model.getVersionId() === actionVersion) review(index, true);
    });
    const codeActions = monaco.languages.registerCodeActionProvider("plaintext", {
      provideCodeActions(target, range) {
        const actions = target === model ? proposed().filter(({ ranges }) =>
          ranges.some((part) => monaco.Range.areIntersectingOrTouching(range, rangeAt(model, part)))
        ).map(({ index, title }) => ({
          title: `✦ ${title}`, kind: "quickfix",
          command: { id: commandId, title, arguments: [index, model.getVersionId()] },
        })) : [];
        return { actions, dispose() {} };
      },
    });
    const ghost = instance.createDecorationsCollection();
    const showGhost = () => {
      const position = instance.getPosition();
      const part = proposed().flatMap(({ ranges }) => ranges).find((candidate) =>
        rangeAt(model, candidate).containsPosition(position)
      );
      ghost.set(part ? [{
        range: rangeAt(model, part),
        options: {
          inlineClassName: "tab-audio-cut-ghost",
          after: {
            content: " ✦ cut",
            inlineClassName: "tab-audio-cut-note",
            cursorStops: monaco.editor.InjectedTextCursorStops.None,
          },
        },
      }] : []);
    };
    const cursor = instance.onDidChangeCursorPosition(showGhost);
    const changes = model.onDidChangeContent(() => {
      const next = model.getAlternativeVersionId();
      const undone = reviews.get(version);
      const redone = reviews.get(next);
      const referenceBefore = reference;
      let history;
      if (undone && undone.before === next) {
        reference = undone.beforeReference;
        history = "undo";
      } else if (redone && redone.before === version) {
        reference = redone.afterReference;
        history = "redo";
      }
      version = next;
      const text = model.getValue();
      current.current.onChange(text, reference);
      if (history) current.current.onReviewHistory(history, textBefore, referenceBefore, text, reference);
      textBefore = text;
      showGhost();
    });
    actions.current = {
      offset() {
        return model.getOffsetAt(instance.getPosition());
      },
      reveal(offset) {
        const position = model.getPositionAt(offset);
        instance.setPosition(position);
        instance.revealPositionInCenterIfOutsideViewport(position);
        instance.focus();
      },
      review,
      history(redo) {
        if (redo) model.redo();
        else model.undo();
      },
    };
    return () => {
      actions.current = null;
      editor.current = null;
      cursor.dispose();
      codeActions.dispose();
      changes.dispose();
      reviewCommand.dispose();
      instance.dispose();
      model.dispose();
    };
  }, [actions]);

  useEffect(() => { monaco.editor.setTheme(theme); }, [theme]);
  useEffect(() => { editor.current.updateOptions({ readOnly }); }, [readOnly]);
  useEffect(() => {
    if (visible) {
      editor.current.layout();
      editor.current.focus();
    }
  }, [visible]);

  return (
    <Box hidden={!visible}>
      <Typography variant="body2" color="text.secondary" sx={{ my: 1 }}>
        Enter adds a short pause. New words are marked for infill. Use the sparkle actions to review suggested cuts.
      </Typography>
      <Box ref={host} sx={{
        height: { xs: 280, md: 400 }, border: 1, borderColor: "divider", borderRadius: 1, overflow: "hidden",
        "& .tab-audio-cut-ghost": { textDecoration: "line-through", opacity: 0.6 },
        "& .tab-audio-cut-note": { color: "text.secondary", opacity: 0.7 },
      }} />
    </Box>
  );
}

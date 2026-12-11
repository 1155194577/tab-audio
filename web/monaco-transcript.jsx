import { Box, Typography } from "@mui/material";
import * as monaco from "monaco-editor/editor/editor.main.js";
import { useEffect, useRef } from "react";
import { suggestionEdits } from "./transcript-edit.js";

globalThis.MonacoEnvironment = {
  getWorker: () => new Worker(new URL("./monaco-worker.js", import.meta.url), { type: "module" }),
};

function rangeAt(model, { start, end }) {
  return monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end));
}

export function MonacoTranscript({ visible, text, theme, readOnly, onChange, onSave, words, suggestions, actions }) {
  const host = useRef(null);
  const editor = useRef(null);
  const current = useRef(null);
  current.current = { onChange, onSave, words, suggestions };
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
    const proposed = () => suggestionEdits(current.current.words, model.getValue(), current.current.suggestions);
    const codeActions = monaco.languages.registerCodeActionProvider("plaintext", {
      provideCodeActions(target, range) {
        const actions = target === model ? proposed().filter(({ ranges }) =>
          ranges.some((part) => monaco.Range.areIntersectingOrTouching(range, rangeAt(model, part)))
        ).map(({ title, ranges }) => ({
          title: `✦ ${title}`, kind: "quickfix",
          edit: { edits: ranges.map((part) => ({
            resource: model.uri, versionId: model.getVersionId(),
            textEdit: { range: rangeAt(model, part), text: "" },
          })) },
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
      current.current.onChange(model.getValue());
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
      apply(index) {
        const suggestion = proposed().find((item) => item.index === index);
        if (!suggestion) return false;
        instance.pushUndoStop();
        instance.executeEdits("tab-audio-suggestion", suggestion.ranges.map((part) => ({
          range: rangeAt(model, part), text: "",
        })));
        instance.pushUndoStop();
        return true;
      },
    };
    return () => {
      actions.current = null;
      editor.current = null;
      cursor.dispose();
      codeActions.dispose();
      changes.dispose();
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

import { Box, Typography } from "@mui/material";
import * as monaco from "monaco-editor/editor/editor.main.js";
import { useEffect, useRef } from "react";
import { capturePlannerRanges, installInlineReview, restorePlannerRanges, trackPlannerRanges } from "./monaco-review.js";
import { installRewrite } from "./monaco-rewrite.js";
import { linearity } from "./theme.js";
import { inlineReviews, keptAfterCut, plannerScope } from "./transcript-edit.js";

globalThis.MonacoEnvironment = {
  getWorker: () => new Worker(new URL("./monaco-worker.js", import.meta.url), { type: "module" }),
};

const mono = '"Roboto Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

// Linearity editor themes: black canvas, silver text, molten orange cursor and selection.
monaco.editor.defineTheme("linearity", {
  base: "vs-dark", inherit: true,
  rules: [
    { token: "", foreground: "bfbfbf", background: "000000" },
    { token: "comment", foreground: "666666", fontStyle: "italic" },
    { token: "string", foreground: "ffd900" },
    { token: "keyword", foreground: "ff5e23" },
    { token: "number", foreground: "ffd900" },
  ],
  colors: {
    "editor.background": linearity.void,
    "editor.foreground": linearity.silver,
    "editorCursor.foreground": linearity.orange,
    "editor.selectionBackground": "#ff480055",
    "editor.inactiveSelectionBackground": linearity.carbon,
    "editor.selectionHighlightBackground": linearity.carbon,
    "editor.lineHighlightBackground": linearity.nearBlack,
    "editorLineNumber.foreground": linearity.graphite,
    "editorLineNumber.activeForeground": linearity.silver,
    "editorGutter.background": linearity.void,
    "editorWidget.background": linearity.nearBlack,
    "editorWidget.border": linearity.carbon,
    "editorSuggestWidget.background": linearity.nearBlack,
    "editorSuggestWidget.border": linearity.carbon,
    "editorSuggestWidget.selectedBackground": linearity.carbon,
    "editorHoverWidget.background": linearity.nearBlack,
    "editorHoverWidget.border": linearity.carbon,
    "editorGhostText.foreground": linearity.ash,
    "editorIndentGuide.background1": linearity.carbon,
    "editorOverviewRuler.border": linearity.void,
    "scrollbarSlider.background": linearity.carbon,
    "scrollbarSlider.hoverBackground": linearity.graphite,
    "scrollbarSlider.activeBackground": linearity.ash,
  },
});
monaco.editor.defineTheme("linearity-light", {
  base: "vs", inherit: true,
  rules: [{ token: "", foreground: "050505", background: "fdfcfc" }],
  colors: {
    "editor.background": "#fdfcfc",
    "editor.foreground": linearity.nearBlack,
    "editorCursor.foreground": linearity.orange,
    "editor.selectionBackground": "#ff480033",
    "editor.lineHighlightBackground": "#f4f4f4",
    "editorWidget.background": linearity.white,
    "editorWidget.border": "#e5e5e5",
    "editorGhostText.foreground": linearity.fog,
  },
});
const monacoTheme = (mode) => (mode === "vs" ? "linearity-light" : "linearity");

function rangeAt(model, { start, end }) {
  return monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end));
}

export function MonacoTranscript({ visible, text, reference: initialReference, theme, readOnly,
  onChange, onSave, onReview, onReviewDone, onReviewHistory, onProposal, onRewrite, onRewriteDraft, onRewriteClose, onFeedback, completion, words, suggestions, actions, mac }) {
  const host = useRef(null);
  const editor = useRef(null);
  const current = useRef(null);
  current.current = { onChange, onSave, onReview, onReviewDone, onReviewHistory, onProposal, onRewrite, onRewriteDraft, onRewriteClose, onFeedback,
    completion, words, suggestions, visible, readOnly };
  useEffect(() => {
    const model = monaco.editor.createModel(text, "plaintext");
    const instance = monaco.editor.create(host.current, {
      model, theme: monacoTheme(theme), ariaLabel: "Edit transcript", automaticLayout: true, wordWrap: "on",
      minimap: { enabled: false }, scrollBeyondLastLine: false, fontSize: 15,
      lightbulb: { enabled: "off" }, glyphMargin: true, lineNumbers: "off",
      quickSuggestions: false, wordBasedSuggestions: "off",
      inlineSuggest: { enabled: true, minShowDelay: 300, showToolbar: "never" },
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
    let reviewFlow;
    const plannerSelections = new Map();
    let typedVersion;
    const scopeFor = (index) => {
      const id = plannerSelections.get(index);
      if (!id) return;
      const range = model.getDecorationRange(id);
      return range ? {
        start: model.getOffsetAt(range.getStartPosition()),
        end: model.getOffsetAt(range.getEndPosition()),
      } : { start: 0, end: 0 };
    };
    const proposed = () => inlineReviews(current.current.words, model.getValue(), current.current.suggestions, reference, scopeFor);
    const review = async (index, accept) => {
      const proposal = accept ? proposed().find((item) => item.index === index) : undefined;
      if (accept && plannerSelections.has(index) && !proposal) return;
      const ranges = proposal?.ranges;
      const before = version;
      const beforeReference = reference;
      const afterReference = ranges?.length ? keptAfterCut(current.current.words, model.getValue(), ranges, reference) : reference;
      const flow = await current.current.onReview(index, accept, Boolean(proposal?.draftOnly));
      if (!flow) return;
      inline.hide();
      instance.pushUndoStop();
      const beforePlannerRanges = capturePlannerRanges(model, plannerSelections);
      reviewFlow = flow;
      if (ranges?.length) {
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
      reviewFlow = undefined;
      instance.pushUndoStop();
      reviews.set(version, { before, beforeReference, afterReference: reference, beforePlannerRanges, flow });
      current.current.onReviewDone(index, accept, model.getValue(), flow);
      typedVersion = undefined;
      inline.watchCaret();
    };
    const inline = installInlineReview(monaco, instance, model, {
      proposed, current: () => ({ ...current.current, modifying: () => rewrite.active() }), review,
    });
    const rewrite = installRewrite(monaco, instance, model, () => current.current, () => reference, mac,
      inline.hide, () => {
        instance.setPosition(instance.getPosition());
        inline.watchCaret();
      });
    const completions = monaco.languages.registerInlineCompletionsProvider("plaintext", {
      async provideInlineCompletions(target, position) {
        if (target !== model || !current.current.visible || current.current.readOnly || rewrite.active() ||
            inline.active() || typedVersion !== model.getVersionId() || !instance.getSelection().isEmpty() ||
            position.column !== model.getLineMaxColumn(position.lineNumber)) return { items: [] };
        const insertText = await current.current.completion(model.getLineContent(position.lineNumber));
        return { items: insertText ? [{ insertText, range: monaco.Range.fromPositions(position) }] : [] };
      },
      handleItemDidShow() { inline.hide(); },
      disposeInlineCompletions() {},
    });
    const changes = model.onDidChangeContent((event) => {
      typedVersion = !event.isUndoing && !event.isRedoing && event.changes.some(({ text }) => text.length)
        ? model.getVersionId() : undefined;
      const next = model.getAlternativeVersionId();
      const undone = reviews.get(version);
      const redone = reviews.get(next);
      const referenceBefore = reference;
      let history;
      let flow = reviewFlow;
      if (undone && undone.before === next) {
        reference = undone.beforeReference;
        restorePlannerRanges(model, undone.beforePlannerRanges);
        history = "undo";
        flow = undone.flow;
      } else if (redone && redone.before === version) {
        reference = redone.afterReference;
        history = "redo";
        flow = redone.flow;
      }
      version = next;
      const text = model.getValue();
      current.current.onChange(text, reference, flow);
      if (history) current.current.onReviewHistory(history, textBefore, referenceBefore, text, reference, flow);
      textBefore = text;
      rewrite.sync();
      inline.watchCaret();
    });
    actions.current = {
      trackPlan(indexes, span) {
        trackPlannerRanges(model, plannerSelections, indexes, span && {
          range: rangeAt(model, span),
          options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
        });
      },
      planningScope() {
        const selection = instance.getSelection();
        const span = selection && !selection.isEmpty() ? {
          start: model.getOffsetAt(selection.getStartPosition()),
          end: model.getOffsetAt(selection.getEndPosition()),
        } : null;
        return plannerScope(current.current.words, model.getValue(), reference, span);
      },
      offset() {
        return model.getOffsetAt(instance.getPosition());
      },
      reveal(offset) {
        const position = model.getPositionAt(offset);
        instance.setPosition(position);
        instance.revealPositionInCenterIfOutsideViewport(position);
        instance.focus();
      },
      review: (_index, accept) => inline.decide(accept),
      sync() { rewrite.sync(); inline.sync(); },
      history(redo) {
        if (redo) model.redo();
        else model.undo();
      },
    };
    return () => {
      actions.current = null;
      editor.current = null;
      changes.dispose();
      rewrite.dispose();
      inline.dispose();
      completions.dispose();
      instance.dispose();
      model.dispose();
    };
  }, [actions, mac]);

  useEffect(() => { actions.current.sync(); }, [actions, words, suggestions, readOnly, visible]);
  useEffect(() => { monaco.editor.setTheme(monacoTheme(theme)); }, [theme]);
  useEffect(() => { editor.current.updateOptions({ readOnly }); }, [readOnly]);
  useEffect(() => {
    if (visible) {
      editor.current.layout();
    }
  }, [visible]);

  return (
    <Box hidden={!visible}>
      <Typography variant="caption" color="text.secondary" sx={{
        display: "block", my: 1, fontFamily: mono, fontSize: 11, letterSpacing: "0.02em",
      }}>
        Enter adds a short pause. New words are marked for infill. Use the sparkle actions to review suggested cuts.
      </Typography>
      <Box ref={host} sx={{
        height: { xs: 280, md: 400 }, border: "1px solid", borderColor: linearity.carbon,
        borderRadius: "17px", overflow: "hidden", bgcolor: linearity.void,
        "& .tab-audio-cut-ghost": {
          textDecoration: "line-through", color: linearity.ember, bgcolor: "rgba(255, 72, 0, 0.12)",
        },
        "& .tab-audio-cut-note": {
          color: theme === "vs" ? linearity.amberInk : linearity.yellow,
          outline: "1px solid", outlineColor: linearity.carbon,
          borderRadius: "9999px", px: 0.5, fontFamily: mono,
        },
        "& .ghost-text, & .ghost-text-decoration": { fontStyle: "italic", textDecoration: "underline dotted" },
        "& :is(.tab-audio-pill, .tab-audio-sparkle)": {
          cursor: "pointer", p: 0, borderRadius: "9999px", fontSize: 10, zIndex: 1,
          fontFamily: mono, lineHeight: 1,
        },
        "& .tab-audio-pill": {
          bgcolor: linearity.orange, color: linearity.void, border: "1px solid", borderColor: linearity.orange,
          whiteSpace: "nowrap", minWidth: "32px", boxShadow: "none",
          "&:hover": { bgcolor: linearity.ember, borderColor: linearity.ember },
        },
        "& .tab-audio-sparkle": {
          bgcolor: linearity.nearBlack, color: linearity.orange, border: "1px solid", borderColor: linearity.carbon,
          fontSize: 14,
          "&:hover": { borderColor: linearity.orange },
        },
        "& :is(.tab-audio-suggestion-menu, .tab-audio-modify)": {
          bgcolor: linearity.nearBlack, color: linearity.white, border: "1px solid", borderColor: linearity.carbon,
          borderRadius: "17px", p: 1, boxShadow: "none", fontFamily: mono, fontSize: 11,
          "& button, & input": { font: "inherit", color: "inherit", bgcolor: "transparent" },
          "& button": {
            cursor: "pointer", borderRadius: "9999px", border: "1px solid transparent",
            "&:hover": { bgcolor: linearity.carbon },
            "&:focus-visible": { outline: `1px solid ${linearity.orange}` },
          },
        },
        "& .tab-audio-suggestion-menu button": {
          display: "block", width: "100%", textAlign: "left", px: 1, py: 0.5,
        },
        "& .tab-audio-modify": { p: 1 },
        "& .tab-audio-modify input": {
          width: "75%", minWidth: 80, bgcolor: linearity.carbon, border: "1px solid", borderColor: linearity.graphite,
          borderRadius: "9999px", px: 1.5, py: 0.5, outline: "none",
          "&:focus": { borderColor: linearity.orange },
          "&::placeholder": { color: linearity.fog },
        },
        "& .tab-audio-modify small": {
          display: "block", mt: 0.5, width: "100%", color: linearity.fog, fontSize: 10,
        },
      }} />
    </Box>
  );
}

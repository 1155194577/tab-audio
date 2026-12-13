import { rewriteSelection, sameRewriteScope } from "./transcript-edit.js";

export function installRewrite(monaco, editor, model, current, reference, mac, onOpen, onDone) {
  let modify, sparkle;
  const offsets = (range) => ({ start: model.getOffsetAt(range.getStartPosition()), end: model.getOffsetAt(range.getEndPosition()) });
  const scopeAt = (range) => rewriteSelection(current().words, model.getValue(), reference(), range);
  const close = (focus = true) => {
    if (!modify) return;
    editor.changeViewZones((zones) => zones.removeZone(modify.zone));
    modify = null;
    current().onRewriteClose();
    if (focus) editor.focus();
  };
  const open = (range) => {
    onOpen();
    close(false);
    const span = offsets(range);
    const scope = scopeAt(span);
    const form = document.createElement("form");
    form.className = "tab-audio-modify";
    const control = (tag, label, text) => {
      const node = document.createElement(tag);
      node.setAttribute("aria-label", label);
      if (text) node.textContent = text;
      form.append(node);
      return node;
    };
    const input = control("input", "Rewrite selected words");
    input.placeholder = "Rewrite selected words";
    input.maxLength = 1000;
    input.oninput = () => current().onRewriteDraft(input.value);
    control("button", "Send instruction", "↑").type = "submit";
    const dismiss = control("button", "Close Modify", "×");
    dismiss.type = "button";
    dismiss.onclick = () => close();
    control("small", "Rewrite hint", "Describe how the selected words should be rewritten.");
    const error = control("span", "Modify error");
    error.setAttribute("role", "alert");
    form.onkeydown = (event) => {
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); close(); }
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (!input.value.trim()) return;
      if (!sameRewriteScope(scope, scopeAt(span))) { close(); return; }
      const result = await current().onRewrite(scope.sources, input.value.trim());
      if (result) error.textContent = result;
      else { close(); onDone(); }
    };
    editor.changeViewZones((zones) => {
      modify = { span, scope, zone: zones.addZone({
        afterLineNumber: range.startLineNumber - 1, heightInPx: 72, domNode: form, suppressMouseDown: false,
      }) };
    });
    editor.render();
    input.focus({ preventScroll: true });
  };
  const commandId = `tab-audio-rewrite:${model.uri}`;
  const command = monaco.editor.registerCommand(commandId, async (_, action, value, version) => {
    if (model.getVersionId() !== version || current().readOnly) return;
    const range = monaco.Range.lift(value);
    if (action === "Modify") open(range);
    else {
      const result = await current().onRewrite(scopeAt(offsets(range)).sources);
      if (!result) onDone();
    }
  });
  const actions = monaco.languages.registerCodeActionProvider("plaintext", {
    provideCodeActions(target, range) {
      return { actions: target === model && !range.isEmpty() && !current().readOnly ? ["Modify", "Review"].map((action) => ({
        title: `Rewrite: ${action}`, kind: "quickfix",
        command: { id: commandId, title: action, arguments: [action, range, model.getVersionId()] },
      })) : [], dispose() {} };
    },
  });
  const selection = editor.onDidChangeCursorSelection(({ selection }) => {
    if (sparkle) editor.removeGlyphMarginWidget(sparkle);
    sparkle = null;
    if (selection.isEmpty() || current().readOnly) return;
    const node = document.createElement("button");
    node.type = "button";
    node.className = "tab-audio-sparkle";
    node.textContent = "✦";
    node.title = `Show Code Actions (${mac ? "⌘." : "Ctrl+."})`;
    node.setAttribute("aria-label", node.title);
    node.onmousedown = (event) => event.preventDefault();
    node.onclick = () => { editor.focus(); editor.trigger("rewrite", "editor.action.quickFix", null); };
    sparkle = {
      getId: () => "tab-audio-rewrite", getDomNode: () => node,
      getPosition: () => ({ lane: monaco.editor.GlyphMarginLane.Right, zIndex: 1, range: selection }),
    };
    editor.addGlyphMarginWidget(sparkle);
  });
  return {
    active: () => Boolean(modify),
    sync() {
      if (!modify) return;
      if (!current().visible || current().readOnly) close(false);
      else if (!sameRewriteScope(modify.scope, scopeAt(modify.span))) close();
    },
    dispose() { if (modify) current().onRewriteClose(); command.dispose(); actions.dispose(); selection.dispose(); },
  };
}

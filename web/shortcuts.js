const navigation = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

export function typingShortcut(event, drafting, reviewingTyping) {
  const { key, shiftKey, ctrlKey, metaKey, altKey } = event;
  if (shiftKey || ctrlKey || metaKey || altKey || !(drafting || reviewingTyping)) return null;
  if (key === "Tab") return "applyTyping";
  if (key === "Escape") return "skipTyping";
  return null;
}

export function transcriptText({ key, ctrlKey, metaKey, altKey, isComposing }) {
  return !ctrlKey && !metaKey && !altKey && !isComposing &&
    [...key].length === 1 && key.trim() ? key : null;
}

export function editorShortcut(event, reviewing, mac) {
  const { key, shiftKey, ctrlKey, metaKey, altKey, repeat } = event;
  const command = mac ? metaKey && !ctrlKey : ctrlKey && !metaKey;
  const plain = !ctrlKey && !metaKey && !altKey;
  if (altKey) return null;
  if (navigation.has(key)) return "move";
  if (command && !shiftKey && key.toLowerCase() === "s") return "save";
  if (repeat && key !== "Delete" && key !== "Backspace") return null;
  if (command) {
    switch (key.toLowerCase()) {
      case "z": return shiftKey ? "redo" : "undo";
      case "y": return shiftKey ? null : "redo";
      case "a": return shiftKey ? null : "selectAll";
      case "c": return shiftKey ? null : "copy";
      case "x": return shiftKey ? null : "cut";
      case "i": return shiftKey ? null : "agent";
      case ".": return shiftKey ? null : "rewrite";
      default: return null;
    }
  }
  if (!plain) return null;
  if (key === "Tab" && reviewing) return shiftKey ? "previous" : "apply";
  if (shiftKey) return null;
  switch (key) {
    case "Escape": return reviewing ? "skip" : null;
    case " ": return "play";
    case "Backspace": return "backspace";
    case "Delete": return "delete";
    case "F6": return "controls";
    default: return null;
  }
}

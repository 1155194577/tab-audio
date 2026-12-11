export function confirmAccountNavigation(saveState, confirm) {
  return !["dirty", "saving", "failed"].includes(saveState) ||
    confirm("You have unsaved edits. Leave without saving?");
}

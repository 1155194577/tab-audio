import { useSyncExternalStore } from "react";
import { Box, Button, ThemeProvider } from "@mui/material";
import { createRoot } from "react-dom/client";
import { editorTheme } from "./theme.js";
import { WorkspacesDialog } from "./video-editor-workspaces.jsx";
import { buildWorkspacePrompt, getActiveWorkspace, getAllSkills, injectWorkspaceSystemPrompt, subscribeWorkspaces } from "./video-editor-workspaces.js";

let root;

export function openWorkspacesDialog() {
  if (root) return;
  const mount = document.body.appendChild(document.createElement("div"));
  root = createRoot(mount);
  const close = () => {
    root.unmount();
    root = undefined;
    mount.remove();
  };
  const mode = document.documentElement.classList.contains("dark") ? "dark" : "light";
  root.render(<ThemeProvider theme={editorTheme(mode)}><WorkspacesDialog onClose={close} /></ThemeProvider>);
}

export function getActiveWorkspaceLabel() {
  const workspace = getActiveWorkspace();
  if (!workspace) return "Workspace";
  const count = workspace.skillIds.length;
  return `${workspace.name} · ${count} ${count === 1 ? "skill" : "skills"}`;
}

export const subscribeWorkspaceLabel = subscribeWorkspaces;

export function WorkspaceControl() {
  const label = useSyncExternalStore(subscribeWorkspaceLabel, getActiveWorkspaceLabel);
  const separator = label.lastIndexOf(" · ");
  const name = separator < 0 ? label : label.slice(0, separator);
  return <Button variant="outlined" size="small" onClick={openWorkspacesDialog} title={label} aria-label={`Channel workspaces: ${label}`}
    sx={{ borderColor: "var(--border)", borderRadius: 2, color: "inherit", flex: "0 1 auto", fontSize: 12, minWidth: 0,
      maxWidth: { xs: 104, sm: 190 }, px: 1, textTransform: "none", WebkitAppRegion: "no-drag" }}>
    <Box component="span" sx={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</Box>
    {separator >= 0 && <Box component="span" sx={{ flexShrink: 0, whiteSpace: "pre" }}>{label.slice(separator)}</Box>}
  </Button>;
}

export function applyActiveWorkspacePrompt(body) {
  const workspaceContext = buildWorkspacePrompt(getActiveWorkspace(), getAllSkills());
  const completion = injectWorkspaceSystemPrompt(body, workspaceContext);
  return completion === body ? body : { ...completion, workspaceContext };
}

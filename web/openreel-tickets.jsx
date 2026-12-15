import { ThemeProvider } from "@mui/material";
import { createRoot } from "react-dom/client";
import { editorTheme } from "./theme.js";
import { TicketDialog } from "./tickets.jsx";

let root;

export function openTicketDialog(t) {
  if (root) return;
  const mount = document.body.appendChild(document.createElement("div"));
  root = createRoot(mount);
  const close = () => {
    root.unmount();
    root = undefined;
    mount.remove();
  };
  const mode = document.documentElement.classList.contains("dark") ? "dark" : "light";
  root.render(<ThemeProvider theme={editorTheme(mode)}><TicketDialog page="/video/editor" onClose={close} t={t} /></ThemeProvider>);
}

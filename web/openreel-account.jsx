import { Alert, Snackbar, ThemeProvider } from "@mui/material";
import { useMemo, useState } from "react";
import { confirmAccountNavigation } from "./account-navigation.js";
import { AccountPanel } from "./account-panel.jsx";
import { useAccount } from "./account.js";
import { editorTheme } from "./theme.js";

export function VideoEditorAccount({ dark, hasUnsavedChanges }) {
  const [open, setOpen] = useState(null);
  const theme = useMemo(() => editorTheme(dark ? "dark" : "light"), [dark]);
  const account = useAccount(() => confirmAccountNavigation(
    hasUnsavedChanges() ? "dirty" : "saved", window.confirm.bind(window),
  ));

  return <div className="tab-audio-editor-account" onKeyDown={open ? event => event.stopPropagation() : undefined}>
    <ThemeProvider theme={theme}>
      <AccountPanel account={account} open={open} setOpen={setOpen} />
      {!account.user && account.error && <Snackbar open key={account.error}>
        <Alert severity="warning">{account.error}</Alert>
      </Snackbar>}
    </ThemeProvider>
  </div>;
}

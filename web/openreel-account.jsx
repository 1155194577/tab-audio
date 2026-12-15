import { Alert, Snackbar, ThemeProvider } from "@mui/material";
import { useMemo, useState } from "react";
import { confirmAccountNavigation } from "./account-navigation.js";
import { AccountPanel } from "./account-panel.jsx";
import { useAccount } from "./account.js";
import { editorTheme } from "./theme.js";

export function VideoEditorAccount({ dark, hasUnsavedChanges, t }) {
  const [open, setOpen] = useState(null);
  const theme = useMemo(() => editorTheme(dark ? "dark" : "light"), [dark]);
  const account = useAccount(() => confirmAccountNavigation(
    hasUnsavedChanges() ? "dirty" : "saved", message => window.confirm(t(message)),
  ));

  return <div className="tab-audio-editor-account" onKeyDown={open ? event => event.stopPropagation() : undefined}>
    <ThemeProvider theme={theme}>
      <AccountPanel account={account} open={open} setOpen={setOpen} t={t} />
      {!account.user && account.error && <Snackbar open key={account.error}>
        <Alert severity="warning">{t(account.error)}</Alert>
      </Snackbar>}
    </ThemeProvider>
  </div>;
}

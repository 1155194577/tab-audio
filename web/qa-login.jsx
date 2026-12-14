import { Alert, Button, Container, CssBaseline, Stack, TextField, ThemeProvider, Typography } from "@mui/material";
import { useState } from "react";
import { saveQASession } from "./qa-session.js";
import { editorTheme } from "./theme.js";

export function QALogin() {
  const [grant, setGrant] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function signIn(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/qa/redeem", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grant: grant.trim() }), redirect: "error", credentials: "omit",
      });
      if (!response.ok) {
        setError(response.status === 429 ? "Too many attempts. Try again in a minute."
          : response.status < 500 ? "That grant is invalid, expired, or already used." : "QA sign-in is unavailable.");
        return;
      }
      saveQASession(window.sessionStorage, await response.json());
      window.location.replace("/video/editor/#/editor");
    } catch {
      setError("Could not start a QA session. Try a new grant.");
    } finally {
      setGrant("");
      setBusy(false);
    }
  }

  return <ThemeProvider theme={editorTheme("dark")}>
    <CssBaseline />
    <Container maxWidth="xs" component="main" sx={{ py: 8 }}>
      <Stack component="form" spacing={2} onSubmit={signIn}>
        <Typography variant="h4" component="h1">QA sign-in</Typography>
        <Typography color="text.secondary">Paste a one-time grant. This signs in to the QA account in this tab only.</Typography>
        <TextField label="One-time grant" type="password" autoComplete="off" value={grant}
          onChange={event => setGrant(event.target.value)} disabled={busy} required />
        {error && <Alert severity="error">{error}</Alert>}
        <Button type="submit" variant="contained" loading={busy} disabled={!grant.trim()}>Sign in to QA</Button>
      </Stack>
    </Container>
  </ThemeProvider>;
}

import { Alert, Button, Stack, Typography } from "@mui/material";
import { useState } from "react";

export function EditLogExport({ log, request, scope = "this browser" }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function save() {
    setBusy(true);
    setError(false);
    try {
      const url = URL.createObjectURL(await log.export(request));
      const link = document.createElement("a");
      link.href = url;
      link.download = "tab-audio-edit-log.jsonl";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError(true); }
    finally { setBusy(false); }
  }

  return <Stack alignItems="start">
    <Typography variant="caption" color="text.secondary">
      Tab Audio stores editor inputs, AI drafts, edit decisions, and file metadata (not media files) for {scope}.
    </Typography>
    <Button size="small" onClick={save} loading={busy}>Download input &amp; edit log (JSONL)</Button>
    {error && <Alert severity="error">Could not export input and edit history. Try again.</Alert>}
  </Stack>;
}

import FeedbackOutlined from "@mui/icons-material/FeedbackOutlined";
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, MenuItem, Stack,
  Tab, Tabs, TextField, Tooltip, Typography,
} from "@mui/material";
import { useId, useState } from "react";
import { workspaceToken } from "./video-api.js";

const types = { issue: "Report an issue", feature: "Request a feature" };
const statuses = { open: "Open", triaged: "Triaged", in_progress: "In progress", done: "Done", wontfix: "Won’t fix" };
const blank = { kind: "issue", title: "", description: "", contact: "" };

async function ticketRequest(path = "", body, screenshot = false) {
  const response = await fetch(`/api/tickets${path}`, {
    method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${workspaceToken()}` }, body,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "Tickets are unavailable. Try again.");
  }
  return screenshot ? response.blob() : response.json();
}

export function TicketButton({ page, compact = false }) {
  const [open, setOpen] = useState(false);
  return <>
    {compact ? <Tooltip title="Report an issue or request a feature">
      <IconButton aria-label="Report an issue or request a feature" onClick={() => setOpen(true)}><FeedbackOutlined /></IconButton>
    </Tooltip> : <Button startIcon={<FeedbackOutlined />} onClick={() => setOpen(true)}>Report an issue / Request a feature</Button>}
    {open && <TicketDialog page={page} onClose={() => setOpen(false)} />}
  </>;
}

export function TicketDialog({ page, onClose, t = source => source }) {
  const heading = useId();
  const [tab, setTab] = useState("new");
  const [form, setForm] = useState(blank);
  const [screenshot, setScreenshot] = useState(null);
  const [list, setList] = useState(null);
  const [detail, setDetail] = useState(null);
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const change = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function run(action) {
    setError("");
    setBusy(true);
    try { await action(); }
    catch (failure) { setError(failure.message || "Tickets are unavailable. Try again."); }
    finally { setBusy(false); }
  }

  function loadList(cursor) {
    setDetail(null);
    return run(async () => {
      const next = await ticketRequest(cursor ? `?before=${encodeURIComponent(cursor)}` : "");
      setList(previous => cursor ? { ...next, tickets: [...previous.tickets, ...next.tickets] } : next);
    });
  }

  function submit(event) {
    event.preventDefault();
    void run(async () => {
      const data = new FormData();
      for (const [key, value] of Object.entries({ ...form, page })) data.set(key, value);
      if (screenshot) {
        if (screenshot.size > 5 * 1024 * 1024) throw new Error("Screenshots must be no larger than 5 MiB.");
        data.set("screenshot", screenshot);
      }
      const created = await ticketRequest("", data);
      setSaved(created);
      setForm(blank);
      setScreenshot(null);
      setList(null);
      setDetail(created);
      setTab("mine");
    });
  }

  function downloadScreenshot(ticket) {
    void run(async () => {
      const blob = await ticketRequest(`/${ticket.id}/screenshot`, undefined, true);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const extension = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[blob.type];
      link.href = url;
      link.download = extension ? `screenshot.${extension}` : "screenshot";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  return <Dialog open onClose={busy ? undefined : onClose} aria-labelledby={heading} fullWidth maxWidth="sm"
    onKeyDown={event => event.stopPropagation()}>
    <DialogTitle id={heading}>{t("Tab Audio feedback")}</DialogTitle>
    <DialogContent>
      <Tabs value={tab} onChange={(_, next) => {
        setTab(next);
        setError("");
        setSaved(null);
        if (next === "mine") void loadList();
      }} aria-label={t("Feedback views")} sx={{ mb: 2 }}>
        <Tab value="new" label={t("New ticket")} disabled={busy} />
        <Tab value="mine" label={t("My tickets")} disabled={busy} />
      </Tabs>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{t(error)}</Alert>}
      {saved && <Alert severity="success" sx={{ mb: 2 }}>{t("Ticket submitted. You can track its status in My tickets.")}</Alert>}
      {tab === "new" ? <Stack component="form" id={`${heading}-form`} spacing={2} onSubmit={submit}>
        <TextField select label={t("Ticket type")} value={form.kind} onChange={change("kind")} disabled={busy}>
          {Object.entries(types).map(([kind, label]) => <MenuItem key={kind} value={kind}>{t(label)}</MenuItem>)}
        </TextField>
        <TextField required label={t("Title")} value={form.title} onChange={change("title")} disabled={busy} slotProps={{ htmlInput: { maxLength: 120 } }} />
        <TextField required multiline minRows={4} label={t("Description")} value={form.description} onChange={change("description")} disabled={busy}
          slotProps={{ htmlInput: { maxLength: 4000 } }} helperText={t("Title and description may be posted on GitHub. Don’t include private information.")} />
        <TextField type="email" label={t("Contact email (optional)")} value={form.contact} onChange={change("contact")} disabled={busy}
          slotProps={{ htmlInput: { maxLength: 254 } }} />
        <Stack direction="row" flexWrap="wrap" alignItems="center" gap={1}>
          <Button component="label" variant="outlined" disabled={busy}>{t("Attach screenshot")}
            <Box component="input" type="file" accept="image/png,image/jpeg,image/webp" aria-label={t("Attach screenshot")}
              sx={{ position: "absolute", width: 1, height: 1, clipPath: "inset(50%)" }}
              onChange={event => { setScreenshot(event.target.files[0] ?? null); event.target.value = ""; }} />
          </Button>
          {screenshot ? <>
            <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{screenshot.name}</Typography>
            <Button disabled={busy} onClick={() => setScreenshot(null)}>{t("Remove")}</Button>
          </> : <Typography variant="caption" color="text.secondary">{t("PNG, JPEG or WebP · up to 5 MiB")}</Typography>}
        </Stack>
      </Stack> : <Stack spacing={1.5} aria-busy={busy}>
        <Typography variant="body2" color="text.secondary">{t("Tickets are linked to this browser’s workspace. Clearing site data removes access.")}</Typography>
        {detail ? <>
          <Button sx={{ alignSelf: "start" }} disabled={busy} onClick={() => { setSaved(null); void loadList(); }}>{t("Back to My tickets")}</Button>
          <Typography variant="h4" sx={{ overflowWrap: "anywhere" }}>{detail.title}</Typography>
          <Stack direction="row" spacing={1} alignItems="center">
            <Chip size="small" label={t(statuses[detail.status])} />
            <Typography variant="caption">{detail.page} · {new Date(detail.createdAt).toLocaleDateString()}</Typography>
          </Stack>
          <Typography sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{detail.description}</Typography>
          <Stack direction="row" flexWrap="wrap" gap={1}>
            {detail.hasScreenshot && <Button disabled={busy} onClick={() => downloadScreenshot(detail)}>{t("Download screenshot")}</Button>}
            {detail.githubUrl && <Button href={detail.githubUrl} target="_blank" rel="noopener noreferrer">{t("View on GitHub")}</Button>}
          </Stack>
        </> : <>
          <Button sx={{ alignSelf: "start" }} disabled={busy} onClick={() => { void loadList(); }}>{t("Refresh")}</Button>
          {!busy && list?.tickets.length === 0 && <Typography>{t("No tickets yet.")}</Typography>}
          {list?.tickets.map(ticket => <Stack key={ticket.id} direction="row" alignItems="center" justifyContent="space-between" gap={1}>
            <Button disabled={busy} sx={{ textAlign: "left", justifyContent: "flex-start", overflowWrap: "anywhere", minWidth: 0 }}
              onClick={() => { void run(async () => setDetail(await ticketRequest(`/${ticket.id}`))); }}>{ticket.title}</Button>
            <Chip size="small" label={t(statuses[ticket.status])} />
          </Stack>)}
          {list?.nextCursor && <Button disabled={busy} onClick={() => { void loadList(list.nextCursor); }}>{t("Load more")}</Button>}
        </>}
        {busy && <Typography role="status">{t("Loading…")}</Typography>}
      </Stack>}
    </DialogContent>
    <DialogActions>
      <Button disabled={busy} onClick={onClose}>{t("Close")}</Button>
      {tab === "new" && <Button type="submit" form={`${heading}-form`} variant="contained" disabled={busy}>
        {busy ? t("Submitting…") : t("Submit ticket")}
      </Button>}
    </DialogActions>
  </Dialog>;
}

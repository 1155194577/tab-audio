import "@fontsource-variable/roboto";
import { Alert, AppBar, Box, Button, Card, CardContent, Chip, CircularProgress, Container, CssBaseline, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, FormControlLabel, IconButton, ListItemIcon, Menu, MenuItem, Stack, Switch, TextField, ThemeProvider, ToggleButton, ToggleButtonGroup, Toolbar, Tooltip, Typography } from "@mui/material";
import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import AudioFileOutlinedIcon from "@mui/icons-material/AudioFileOutlined";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import DarkModeOutlinedIcon from "@mui/icons-material/DarkModeOutlined";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import GraphicEqRoundedIcon from "@mui/icons-material/GraphicEqRounded";
import LightModeOutlinedIcon from "@mui/icons-material/LightModeOutlined";
import MicNoneRoundedIcon from "@mui/icons-material/MicNoneRounded";
import SaveOutlinedIcon from "@mui/icons-material/SaveOutlined";
import StopCircleOutlinedIcon from "@mui/icons-material/StopCircleOutlined";
import TableChartOutlinedIcon from "@mui/icons-material/TableChartOutlined";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useAccount } from "./account.js";
import { AccountPanel } from "./account-panel.jsx";
import { confirmAccountNavigation } from "./account-navigation.js";
import { planSuggestion } from "./agent-plan.js";
import { Alignment } from "./alignment.jsx";
import { Suggestions, Transcript, Transport } from "./editor.jsx";
import { MonacoTranscript } from "./monaco-transcript.jsx";
import { editorShortcut } from "./shortcuts.js";
import { editorTheme } from "./theme.js";
import { affectsWord, alignTranscript, playheadEditorOffset, suggestionEdits, transcriptChanged, transcriptParts, transcriptText } from "./transcript-edit.js";
import { wordRect } from "./transcript-pointer.js";

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const saveLabels = {
  clean: "No unsaved changes",
  dirty: "Unsaved changes",
  saving: "Saving…",
  saved: "Saved",
  failed: "Save failed — retry",
};
const preferredMode = () => {
  try {
    const saved = localStorage.getItem("tab-audio-theme");
    if (saved === "dark" || saved === "light") return saved;
  } catch { /* Storage may be unavailable in private contexts. */ }
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
};

const transcriptKey = (session) => `${session.sourceKey}-transcript`;
const renderTranscript = (engine, session, text, reference) => {
  const { editWords } = session;
  const parts = transcriptParts(editWords, text, reference);
  const sameSources = parts.filter((part) => !part.newline).every((part, i) => part.source === editWords[i]?.source);
  engine.set_transcript(text === transcriptText(editWords) && sameSources ? undefined : JSON.stringify(parts));
};

function openDocument(engine, session = JSON.parse(engine.snapshot())) {
  const initial = transcriptText(session.editWords);
  let draft = initial;
  let reference;
  let saved = false;
  let error = null;
  try {
    const key = transcriptKey(session);
    const stored = session.hasTranscript ? localStorage.getItem(key) : null;
    if (stored !== null) {
      const alignment = JSON.parse(localStorage.getItem(`${key}-alignment`));
      if (alignment?.text === stored) reference = alignment.reference;
      if (stored !== initial || reference) renderTranscript(engine, session, stored, reference);
      draft = stored;
      saved = true;
      session = JSON.parse(engine.snapshot());
    }
  } catch (reason) {
    error = String(reason);
  }
  return { session, draft, reference, saved, error };
}

function App({ engine, startupError }) {
  const [mode, setMode] = useState(preferredMode);
  const theme = useMemo(() => editorTheme(mode), [mode]);
  const [initial] = useState(() => engine && openDocument(engine));
  const [session, setSession] = useState(initial?.session);
  const [draft, setDraft] = useState(initial?.draft ?? "");
  const [savedDraft, setSavedDraft] = useState({ text: initial?.draft ?? "", reference: initial?.reference });
  const [textSaved, setTextSaved] = useState(initial?.saved ?? false);
  const [textError, setTextError] = useState(initial?.error ?? null);
  const [layout, setLayout] = useState(() => initial?.session.hasTranscript ? "split" : "preview");
  const [autoRender, setAutoRender] = useState(false);
  const [transport, setTransport] = useState(() => engine?.transport());
  const playback = useMemo(() => transport && JSON.parse(transport), [transport]);
  const [menu, setMenu] = useState(null);
  const [goal, setGoal] = useState(null);
  const [planError, setPlanError] = useState(null);
  const [proposal, setProposal] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [feedbackError, setFeedbackError] = useState(null);
  const [planning, setPlanning] = useState(false);
  const [accountOpen, setAccountOpen] = useState(null);
  const transcript = useRef(null);
  const monacoActions = useRef(null);
  const reference = useRef(initial?.reference);
  const sourceRevision = useRef(initial?.session.sourceRevision);
  const applied = useRef({ text: initial?.draft, reference: initial?.reference,
    words: initial?.session.editWords, cuts: JSON.stringify(initial?.session.sourceCuts) });
  const workspace = useRef(null);
  const sourceButton = useRef(null);
  const refresh = useCallback((aligned) => {
    let next = JSON.parse(engine.snapshot());
    if (aligned === true || next.sourceRevision !== sourceRevision.current) {
      const document = openDocument(engine, next);
      next = document.session;
      sourceRevision.current = next.sourceRevision;
      reference.current = document.reference;
      applied.current = { text: document.draft, reference: document.reference,
        words: next.editWords, cuts: JSON.stringify(next.sourceCuts) };
      setLayout(next.hasTranscript ? "split" : "preview");
      setDraft(document.draft);
      setSavedDraft({ text: document.draft, reference: document.reference });
      setTextSaved(document.saved);
      setTextError(document.error);
    }
    setSession(next);
    setTransport(engine.transport());
  }, [engine]);

  useEffect(() => {
    if (!engine) return;
    const timer = setInterval(() => setTransport(engine.transport()), 40);
    const flushSave = () => engine.finish_save();
    const flushWhenHidden = () => {
      if (document.visibilityState === "hidden") flushSave();
    };
    window.addEventListener("pagehide", flushSave);
    document.addEventListener("visibilitychange", flushWhenHidden);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", flushSave);
      document.removeEventListener("visibilitychange", flushWhenHidden);
    };
  }, [engine]);
  useEffect(() => {
    if (session?.saveState !== "saving") return;
    const timer = setTimeout(() => {
      engine.finish_save();
      refresh();
    }, 40);
    return () => clearTimeout(timer);
  }, [engine, refresh, session?.saveState]);
  useEffect(() => {
    if (session?.source !== "pending") return;
    const timer = setInterval(refresh, 80);
    return () => clearInterval(timer);
  }, [refresh, session?.source]);

  const commit = useCallback(() => {
    const cuts = JSON.stringify(session.sourceCuts);
    try {
      if (transcriptChanged(applied.current, draft, reference.current) || cuts !== applied.current.cuts) {
        renderTranscript(engine, session, draft, reference.current);
        applied.current = { text: draft, reference: reference.current, words: session.editWords, cuts };
      }
      setTextError(null);
      return true;
    } catch (reason) {
      setTextError(String(reason));
      return false;
    }
  }, [draft, engine, session]);
  const editing = layout !== "preview";
  const previewing = layout !== "editor";
  const suggestion = session?.suggestions[proposal];
  const suggestionHasWords = !!suggestion && session.editWords.some((word) => affectsWord(suggestion, word));
  const suggestionInEditor = useMemo(() =>
    suggestionHasWords && suggestionEdits(session.editWords, draft, [suggestion], reference.current).length > 0
  , [draft, session, suggestion, suggestionHasWords]);
  const needsSave = transcriptChanged(savedDraft, draft, reference.current);
  const needsRender = !!session && (transcriptChanged(applied.current, draft, reference.current) ||
    JSON.stringify(session.sourceCuts) !== applied.current.cuts);

  useEffect(() => {
    if (!autoRender || !needsRender || session.source !== "idle") return;
    const timer = setTimeout(() => {
      if (commit()) refresh();
    }, 450);
    return () => clearTimeout(timer);
  }, [autoRender, commit, needsRender, refresh, session?.source]);

  const review = (index, accept) => {
    if (!engine.review_suggestion(index, accept)) return false;
    refresh();
    return true;
  };
  const rewrite = (sources, instruction) => {
    const error = engine.rewrite(Uint32Array.from(sources), instruction);
    refresh();
    if (error && instruction == null) setTextError(error);
    return error;
  };
  const openFeedback = (index) => {
    if (engine.open_feedback(index)) {
      setFeedback("");
      setFeedbackError(null);
    }
  };
  const closeFeedback = () => {
    engine.cancel_feedback();
    setFeedback(null);
  };
  const reviewHistory = (action, before, beforeReference, text, alignment) => {
    engine.command(action);
    if (applied.current.text === before && applied.current.reference === beforeReference) {
      const next = JSON.parse(engine.snapshot());
      try {
        renderTranscript(engine, next, text, alignment);
        applied.current = { text, reference: alignment, words: next.editWords, cuts: JSON.stringify(next.sourceCuts) };
        setTextError(null);
      } catch (reason) {
        setTextError(String(reason));
      }
    }
    refresh();
  };

  const command = useCallback((action) => {
    if (action === "save") {
      if (session.source !== "idle" || !commit()) return;
      if (needsSave) {
        try {
          const key = transcriptKey(session);
          localStorage.setItem(key, draft);
          localStorage.setItem(`${key}-alignment`, JSON.stringify({ text: draft, reference: reference.current }));
          setSavedDraft({ text: draft, reference: reference.current });
          setTextSaved(true);
        } catch (reason) {
          setTextError(String(reason));
        }
      }
    }
    if (action === "export" && !commit()) return;
    if (action === "apply" || action === "skip") {
      if (action === "apply" && !editing) return;
      if (!suggestion || session.source !== "idle") return;
      if (monacoActions.current) {
        monacoActions.current.review(proposal, action === "apply");
      }
    } else if ((action === "undo" || action === "redo") && monacoActions.current) {
      monacoActions.current.history(action === "redo");
    } else {
      engine.command(action);
    }
    refresh();
  }, [commit, draft, editing, engine, needsSave, proposal, refresh, session, suggestion]);

  const selectLayout = (_, next) => {
    if (!next || (next !== "editor" && !commit())) return;
    if (next === "editor") engine.pause();
    setLayout(next);
    if (next === "preview") {
      requestAnimationFrame(() => transcript.current?.focus({ preventScroll: true }));
    }
    refresh();
  };

  const jumpToPreview = () => {
    const offset = monacoActions.current?.offset();
    if (offset == null) return;
    const words = alignTranscript(session.editWords, draft, reference.current).filter((part) => !part.newline);
    const index = words.findLastIndex((word) => word.start <= offset);
    if (!words.length || !commit()) return;
    const next = JSON.parse(engine.snapshot());
    const visible = next.words.flatMap((_, i) => next.removed[i] ? [] : [i]);
    engine.jump_word(visible[Math.max(0, index)]);
    refresh();
    transcript.current.focus({ preventScroll: true });
  };

  const jumpToEditor = () => {
    const cursor = playback.playingWord ?? playback.caret?.index;
    if (cursor == null) return;
    const offset = playheadEditorOffset(session, applied.current, draft, reference.current, cursor);
    if (offset != null) monacoActions.current?.reveal(offset);
  };

  const prompting = goal !== null;
  useEffect(() => {
    if (!prompting) setPlanError(null);
  }, [prompting]);

  useEffect(() => {
    if (!engine) return;
    const onKey = (event) => {
      if (event.defaultPrevented || event.isComposing || (event.target instanceof Node && !event.target.isConnected)) return;
      if (accountOpen || planning || event.target?.closest?.("[data-account-controls]")) return;
      const action = editorShortcut(event, false, mac);
      if (action === "save") {
        event.preventDefault();
        if (!event.repeat) command(action);
        return;
      }
      if (action === "agent" && !menu) {
        if (!editing) return;
        event.preventDefault();
        setGoal((previous) => previous === null ? "" : null);
        return;
      }
      if (prompting || menu) return;
      const targets = [document.body, transcript.current, workspace.current];
      if (action === "controls" && sourceButton.current && !sourceButton.current.disabled) {
        event.preventDefault();
        sourceButton.current.focus();
        return;
      }
      if (!targets.includes(event.target) || action === "controls") return;
      if (!previewing && ["move", "play", "copy", "selectAll"].includes(action)) return;
      if (["cut", "delete", "backspace"].includes(action)) {
        event.preventDefault();
        return;
      }
      if (event.repeat && event.key === " ") {
        event.preventDefault();
      }
      if (!action) return;
      event.preventDefault();
      if (action === "move") {
        const elements = Array.from(transcript.current?.querySelectorAll("[data-word]") ?? []);
        const rects = new Float32Array(elements.flatMap((word) => {
          const rect = wordRect(word);
          if (!rect) return [];
          const { left, top, right, bottom } = rect;
          return [Number(word.dataset.word), left, top, right, bottom];
        }));
        engine.move_caret(event.key, event.shiftKey, event.ctrlKey || event.metaKey, rects);
        refresh();
      } else if (action === "copy") {
        const text = engine.selection_text();
        if (text) navigator.clipboard?.writeText(text).catch(() => {});
      } else {
        command(action);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine, editing, previewing, prompting, menu, command, refresh, accountOpen, planning]);

  const toggleMode = () => {
    const next = mode === "dark" ? "light" : "dark";
    setMode(next);
    try { localStorage.setItem("tab-audio-theme", next); } catch { /* Nonessential preference. */ }
  };
  const saveState = textError ? "failed" : session?.saveState === "saving" ? "saving"
    : needsSave ? "dirty" : session?.saveState === "clean" && textSaved ? "saved" : session?.saveState;
  const account = useAccount(() => confirmAccountNavigation(saveState, window.confirm.bind(window)));

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <AppBar position="static" color="transparent" elevation={0}
        sx={{ bgcolor: "background.paper", borderBottom: 1, borderColor: "divider", backgroundImage: "none" }}>
        <Toolbar disableGutters sx={{ width: "100%", maxWidth: 1280, mx: "auto", px: { xs: 2, sm: 3 }, gap: 1 }}>
          <Box sx={{
            width: 36, height: 36, borderRadius: 2, display: "grid", placeItems: "center",
            bgcolor: "primary.main", color: "primary.contrastText",
          }}><GraphicEqRoundedIcon /></Box>
          <Typography variant="h3" component="div" sx={{ fontWeight: 700, whiteSpace: "nowrap" }}>Tab Audio</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: { xs: "none", sm: "block" }, ml: 1 }}>
            Local audio studio
          </Typography>
          <Box sx={{ flexGrow: 1 }} />
          <Tooltip title={`Switch to ${mode === "dark" ? "light" : "dark"} theme`}>
            <IconButton aria-label={`Switch to ${mode === "dark" ? "light" : "dark"} theme`} onClick={toggleMode}>
              {mode === "dark" ? <LightModeOutlinedIcon /> : <DarkModeOutlinedIcon />}
            </IconButton>
          </Tooltip>
          <Button variant="contained" startIcon={<DownloadRoundedIcon />} disabled={!session}
            aria-haspopup="menu" aria-controls={menu ? "exports" : undefined} aria-expanded={Boolean(menu)}
            onClick={(event) => setMenu(event.currentTarget)}>Export</Button>
          <Menu id="exports" anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}>
            <MenuItem onClick={() => { setMenu(null); command("export"); }}>
              <ListItemIcon><AudioFileOutlinedIcon fontSize="small" /></ListItemIcon>Export WAV
            </MenuItem>
            <MenuItem onClick={() => { setMenu(null); command("exportDataset"); }}>
              <ListItemIcon><TableChartOutlinedIcon fontSize="small" /></ListItemIcon>Export edit dataset
            </MenuItem>
          </Menu>
          <AccountPanel account={account} open={accountOpen} setOpen={setAccountOpen} />
        </Toolbar>
      </AppBar>
      <Container maxWidth={false} component="main" tabIndex={-1} ref={workspace} aria-label="Editing workspace"
        sx={{ maxWidth: 1280, mx: "auto", px: { xs: 2, sm: 3 }, py: { xs: 3, md: 4 }, outline: "none" }}>
        {!account.user && account.error && <Alert severity="warning" sx={{ mb: 2 }}>{account.error}</Alert>}
        {startupError && <Alert severity="error">Could not start Tab Audio: {startupError}</Alert>}
        {!startupError && !session && <Stack role="status" direction="row" spacing={2} sx={{ alignItems: "center" }}>
          <CircularProgress size={20} /><Typography>Loading Tab Audio…</Typography>
        </Stack>}
        {session && <Stack spacing={2.5}>
          <Stack direction={{ xs: "column", md: "row" }} spacing={2}
            sx={{ alignItems: { xs: "start", md: "end" }, justifyContent: "space-between" }}>
            <Box>
              <Typography variant="overline" color="primary.main">Editing session</Typography>
              <Typography variant="h1" sx={{ mt: 0.5, overflowWrap: "anywhere" }}>{session.title}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                Review suggested cuts and listen to the joins without changing the original audio.
              </Typography>
            </Box>
            <Stack direction="row" useFlexGap sx={{ alignItems: "center", flexWrap: "wrap", flexShrink: 0 }} spacing={1}>
              {session.source === "recording" ? <>
                <Chip color="error" label="Recording" />
                <Button ref={sourceButton} color="error" variant="outlined" startIcon={<StopCircleOutlinedIcon />}
                  onClick={() => command("stopRecording")}>Stop recording</Button>
              </> : <>
                <Button ref={sourceButton} variant="outlined" startIcon={<AudioFileOutlinedIcon />}
                  disabled={session.source !== "idle"} onClick={() => command("import")}>Import audio file</Button>
                <Button variant="outlined" startIcon={<MicNoneRoundedIcon />}
                  disabled={session.source !== "idle"} onClick={() => command("record")}>Record voice</Button>
              </>}
            </Stack>
          </Stack>
          {session.sourceMessage && <Alert severity="info">{session.sourceMessage}…</Alert>}
          {session.sourceError && <Alert severity="warning">{session.sourceError}</Alert>}
          <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
            <Button variant="contained" startIcon={<SaveOutlinedIcon />}
              disabled={session.source !== "idle" || (!needsRender && !session.canSave && !needsSave)}
              aria-keyshortcuts={mac ? "Meta+S" : "Control+S"} onClick={() => command("save")}>Render Audio</Button>
            <FormControlLabel control={<Switch size="small" checked={autoRender}
              onChange={(event) => setAutoRender(event.target.checked)} />} label="Auto-render" />
            <Tooltip title={textError ?? session.saveError ?? ""}>
              <Chip role="status" size="small" label={saveLabels[saveState]}
                color={saveState === "failed" ? "warning" : saveState === "saved" ? "success" : "default"} />
            </Tooltip>
          </Stack>
          {textError && <Alert severity="warning">{textError}</Alert>}
          <Stack direction="row" spacing={1} sx={{ alignItems: "center", justifyContent: "space-between" }}>
            <ToggleButtonGroup exclusive value={layout} onChange={selectLayout} aria-label="Layout" size="small">
              <ToggleButton value="split" disabled={!session.hasTranscript}>Split</ToggleButton>
              <ToggleButton value="editor" disabled={!session.hasTranscript}>Editor</ToggleButton>
              <ToggleButton value="preview">Preview</ToggleButton>
            </ToggleButtonGroup>
            {editing && <Button size="small" variant="outlined" startIcon={<AutoAwesomeIcon />}
              onClick={() => setGoal("")}>Ask agent</Button>}
          </Stack>
          <Box sx={{
            display: "grid", alignItems: "start", gap: 1.5,
            gridTemplateColumns: layout === "split" ? { xs: "minmax(0, 1fr)", md: "minmax(0, 1fr) auto minmax(0, 1fr)" }
              : "minmax(0, 1fr)",
          }}>
            {session.hasTranscript && <Card component="section" aria-label="Transcript editor"
              sx={{ display: editing ? "block" : "none", minWidth: 0 }}>
              <CardContent>
                <Typography variant="h2">Editor</Typography>
                <MonacoTranscript key={session.sourceRevision} visible={editing} text={draft} theme={mode === "dark" ? "vs-dark" : "vs"}
                  readOnly={session.source !== "idle"}
                  reference={reference.current} onChange={(text, alignment) => {
                    reference.current = alignment;
                    setDraft(text);
                  }} onSave={() => command("save")} onReview={review} onReviewHistory={reviewHistory} words={session.editWords}
                  suggestions={session.suggestions} actions={monacoActions} mac={mac}
                  onProposal={setProposal} onRewrite={rewrite} onFeedback={openFeedback}
                  completion={(text) => engine.completion(text)} />
              </CardContent>
            </Card>}
            {layout === "split" && <Stack direction={{ xs: "row", md: "column" }}
              sx={{ justifyContent: "center", alignSelf: "center" }}>
              <Tooltip title="Jump audio to editor cursor">
                <IconButton aria-label="Jump audio to editor cursor" onClick={jumpToPreview}><ArrowForwardRoundedIcon /></IconButton>
              </Tooltip>
              <Tooltip title="Jump editor to playhead">
                <IconButton aria-label="Jump editor to playhead" onClick={jumpToEditor}><ArrowBackRoundedIcon /></IconButton>
              </Tooltip>
            </Stack>}
            {previewing && <Stack spacing={1.5} sx={{ minWidth: 0 }}>
              <Transport session={session} transport={playback} onCommand={command} onSeek={(time) => {
                engine.seek(time);
                refresh();
              }} />
              <Transcript session={session} transport={playback} root={transcript}
                alignment={<Alignment key={session.sourceRevision}
                  engine={engine} session={session} onAligned={() => refresh(true)} />}
                onDragState={(dragging) => engine.set_dragging(dragging)}
                onPlaceWord={(...args) => {
                  engine.place_word(...args);
                  refresh();
                }} />
            </Stack>}
          </Box>
          {editing && <Suggestions session={session} focus={proposal} onCommand={command} mac={mac}
            alreadyRemoved={suggestionHasWords && !suggestionInEditor} />}
          <Typography variant="body2" color="text.secondary" role="status">{session.status}</Typography>
          {session.feedbackError && <Alert severity="warning">Some edit feedback could not be saved: {session.feedbackError}</Alert>}
        </Stack>}
      </Container>
      <Dialog open={feedback !== null} onClose={closeFeedback} aria-labelledby="feedback-title" fullWidth maxWidth="sm">
        <Box component="form" onSubmit={(event) => {
          event.preventDefault();
          const error = engine.save_feedback(feedback);
          if (error) setFeedbackError(error);
          else { closeFeedback(); refresh(); }
        }}>
          <DialogTitle id="feedback-title">Suggestion feedback</DialogTitle>
          <DialogContent>
            <TextField autoFocus fullWidth multiline label="Feedback" value={feedback ?? ""}
              onChange={(event) => setFeedback(event.target.value)} error={Boolean(feedbackError)} helperText={feedbackError} />
          </DialogContent>
          <DialogActions><Button onClick={closeFeedback}>Cancel</Button>
            <Button type="submit" disabled={!feedback?.trim()}>Save feedback</Button></DialogActions>
        </Box>
      </Dialog>
      <Dialog open={prompting} onClose={() => { if (!planning) setGoal(null); }} aria-labelledby="agent-title" fullWidth maxWidth="sm">
        <Box component="form" onSubmit={async (event) => {
          event.preventDefault();
          if (!goal?.trim() || planning) return;
          setPlanning(true);
          let error;
          try {
            error = await planSuggestion(engine, goal, account.user ? account.requestPlan : null);
          } finally {
            setPlanning(false);
          }
          setPlanError(error ?? null);
          refresh();
          if (!error) setGoal(null);
        }}>
          <DialogTitle id="agent-title"><Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
            <AutoAwesomeIcon color="primary" /><span>Plan edits with the agent</span>
          </Stack></DialogTitle>
          <DialogContent>
            <DialogContentText sx={{ mb: 2 }}>
              Describe the edits you want. {account.user
                ? `Workers AI receives your goal and ${session?.selection ? "the selected words" : "the transcript"} (not audio). If AI is unavailable, the agent plans offline.`
                : `The offline agent reviews ${session?.selection ? "the selected words" : "the entire take"}. Sign in to use Workers AI.`}
              {" "}You decide which suggestions to apply.
            </DialogContentText>
            <TextField fullWidth autoFocus disabled={planning} label="Editing goal" placeholder="Remove filler words and tighten long pauses"
              error={!!planError} helperText={planError}
              value={goal ?? ""} onChange={(event) => setGoal(event.target.value)} />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setGoal(null)} disabled={planning}>Cancel</Button>
            <Button type="submit" variant="contained" loading={planning} disabled={!goal?.trim()}>Plan edits</Button>
          </DialogActions>
        </Box>
      </Dialog>
    </ThemeProvider>
  );
}

const root = createRoot(document.getElementById("tab-audio"));
const start = () => {
  try {
    root.render(<App key="editor" engine={new window.wasmBindings.BrowserEditor()} />);
  } catch (error) {
    root.render(<App key="error" startupError={String(error)} />);
  }
};
if (window.wasmBindings) start();
else {
  root.render(<App key="loading" />);
  window.addEventListener("TrunkApplicationStarted", start, { once: true });
}

import "@fontsource-variable/roboto";
import { Alert, AppBar, Box, Button, Chip, CircularProgress, Container, CssBaseline, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, ListItemIcon, Menu, MenuItem, Stack, TextField, ThemeProvider, Toolbar, Tooltip, Typography } from "@mui/material";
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
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Suggestions, Transcript, Transport } from "./editor.jsx";
import { retainModifyDraft } from "./modify.js";
import { editorShortcut, transcriptText, typingShortcut } from "./shortcuts.js";
import { editorTheme } from "./theme.js";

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

function App({ engine, startupError }) {
  const [mode, setMode] = useState(preferredMode);
  const theme = useMemo(() => editorTheme(mode), [mode]);
  const [session, setSession] = useState(() => engine && JSON.parse(engine.snapshot()));
  const [transport, setTransport] = useState(() => engine?.transport());
  const playback = useMemo(() => transport && JSON.parse(transport), [transport]);
  const [menu, setMenu] = useState(null);
  const [goal, setGoal] = useState(null);
  const [planError, setPlanError] = useState(null);
  const [rewrite, setRewrite] = useState(null);
  const [modify, setModify] = useState(null);
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState(null);
  const transcript = useRef(null);
  const workspace = useRef(null);
  const sourceButton = useRef(null);
  const refresh = useCallback(() => {
    const next = JSON.parse(engine.snapshot());
    setSession(next);
    setModify((draft) => retainModifyDraft(draft, next));
    setTransport(engine.transport());
  }, [engine]);

  useEffect(() => {
    if (!engine) return;
    workspace.current.focus({ preventScroll: true });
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
  useEffect(() => {
    if ((!session?.suggestionWaiting && !session?.snoozed) || session.focus != null || session.draft) return;
    const timer = setTimeout(refresh, session.snoozed ? 1000 : 100);
    return () => clearTimeout(timer);
  }, [refresh, session]);

  const command = useCallback((action) => {
    engine.command(action);
    if (["apply", "skip", "previous"].includes(action) &&
        !transcript.current.contains(document.activeElement)) {
      workspace.current.focus({ preventScroll: true });
    }
    refresh();
  }, [engine, refresh]);

  const recording = session?.source === "recording";
  const reviewing = !recording && session?.focus != null;
  const prompting = goal !== null || modify !== null || session?.feedbackOpen;
  useEffect(() => {
    if (!prompting) setPlanError(null);
  }, [prompting]);
  const drafting = session?.draft != null;
  const canEditTranscript = session?.canEditTranscript;
  const typeText = useCallback((value) => {
    engine.type_text(value);
    refresh();
  }, [engine, refresh]);
  const hoverSuggestion = useCallback((index) => {
    engine.hover_suggestion(index);
    refresh();
  }, [engine, refresh]);
  const decideTyping = useCallback((action) => {
    transcript.current.focus({ preventScroll: true });
    command(action);
  }, [command]);
  const goToOrAccept = useCallback(() => {
    const index = session.focus;
    const anchor = session.suggestions[index]?.anchor;
    const region = transcript.current;
    const word = region.querySelector(`[data-word="${anchor}"]`);
    const bounds = region.getBoundingClientRect();
    const rect = word?.getBoundingClientRect();
    if (word && (session.selection || playback.caret?.index !== anchor ||
        rect.top < bounds.top || rect.bottom > bounds.bottom)) {
      engine.focus_suggestion(index);
      word.scrollIntoView({ block: "nearest" });
      region.focus({ preventScroll: true });
      refresh();
    } else {
      command("apply");
    }
  }, [command, engine, playback, refresh, session]);
  const openRewrite = useCallback(() => {
    const anchor = session?.selection && transcript.current.querySelector("[data-rewrite]");
    if (anchor && !drafting) setRewrite(anchor);
  }, [session, drafting]);
  useEffect(() => {
    if (!engine) return;
    const onKey = (event) => {
      if (event.defaultPrevented || event.isComposing || (event.target instanceof Node && !event.target.isConnected)) return;
      const action = editorShortcut(event, reviewing, mac);
      if (action === "save") {
        event.preventDefault();
        if (!event.repeat) command(action);
        return;
      }
      const targets = [document.body, transcript.current, workspace.current,
        transcript.current.querySelector("[data-transcript-input]")];
      const typingAction = !prompting && !menu && typingShortcut(event,
        drafting && transcript.current.contains(event.target), false);
      if (typingAction) {
        event.preventDefault();
        if (!event.repeat) decideTyping(typingAction);
        return;
      }
      if (drafting && targets.includes(event.target)) return;
      if (drafting && transcript.current.contains(event.target)) return;
      if (action === "agent" && !menu) {
        event.preventDefault();
        setGoal((previous) => previous === null ? "" : null);
        return;
      }
      if (prompting || menu || rewrite) return;
      if (action === "controls" && sourceButton.current && !sourceButton.current.disabled) {
        event.preventDefault();
        sourceButton.current.focus();
        return;
      }
      if (!targets.includes(event.target) || action === "controls") return;
      const text = canEditTranscript && transcriptText(event);
      if (text) {
        event.preventDefault();
        typeText(text);
        return;
      }
      if (event.repeat && (event.key === " " || (event.key === "Tab" && reviewing))) {
        event.preventDefault();
      }
      if (!action) return;
      event.preventDefault();
      if (action === "move") {
        const elements = Array.from(transcript.current.querySelectorAll("[data-word]"));
        const rects = new Float32Array(elements.flatMap((word) => {
          const { left, top, right, bottom } = word.getBoundingClientRect();
          return [Number(word.dataset.word), left, top, right, bottom];
        }));
        engine.move_caret(event.key, event.shiftKey, event.ctrlKey || event.metaKey, rects);
        refresh();
      } else if (action === "rewrite") {
        openRewrite();
      } else if (action === "apply") {
        goToOrAccept();
      } else if (action === "copy" || action === "cut") {
        const text = engine.selection_text();
        if (text) navigator.clipboard?.writeText(text).catch(() => {});
        if (action === "cut") command("cut");
      } else {
        command(action);
      }
    };
    const onPaste = (event) => {
      if (!canEditTranscript || drafting || prompting || menu ||
          ![document.body, transcript.current, workspace.current,
            transcript.current.querySelector("[data-transcript-input]")].includes(event.target)) return;
      const text = event.clipboardData?.getData("text/plain");
      if (!text?.trim()) return;
      event.preventDefault();
      typeText(text);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
    };
  }, [engine, reviewing, prompting, menu, command, refresh, drafting,
    canEditTranscript, typeText, decideTyping, rewrite, openRewrite, goToOrAccept]);

  const toggleMode = () => {
    const next = mode === "dark" ? "light" : "dark";
    setMode(next);
    try { localStorage.setItem("tab-audio-theme", next); } catch { /* Nonessential preference. */ }
  };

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
          <Typography variant="h3" component="div" sx={{ fontWeight: 700 }}>Tab Audio</Typography>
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
        </Toolbar>
      </AppBar>
      <Container maxWidth={false} component="main" tabIndex={-1} ref={workspace} aria-label="Editing workspace"
        sx={{ maxWidth: 1280, mx: "auto", px: { xs: 2, sm: 3 }, py: { xs: 3, md: 4 }, outline: "none" }}>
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
            <Button variant="outlined" startIcon={<SaveOutlinedIcon />} disabled={!session.canSave}
              aria-keyshortcuts={mac ? "Meta+S" : "Control+S"} onClick={() => command("save")}>Save edits</Button>
            <Tooltip title={session.saveError ?? ""}>
              <Chip role="status" size="small" label={saveLabels[session.saveState]}
                color={session.saveState === "failed" ? "warning" : session.saveState === "saved" ? "success" : "default"} />
            </Tooltip>
          </Stack>
          <Transport session={session} transport={playback} onCommand={command} onSeek={(time) => {
            engine.seek(time);
            refresh();
          }} />
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1fr) 300px" }, gap: 2.5, alignItems: "start" }}>
            <Transcript session={session} transport={playback} root={transcript}
              onType={typeText} onDecideTyping={decideTyping} onHoverSuggestion={hoverSuggestion}
              completion={(value) => engine.completion(value)}
              modify={modify} onModifyChange={(goal) => setModify((draft) => draft && { ...draft, goal })}
              onModifyClose={() => setModify(null)} onModifySubmit={() => {
                const error = engine.rewrite(modify.start, modify.end, modify.goal);
                setModify(error ? { ...modify, error } : null);
                refresh();
              }}
              onRewrite={openRewrite} mac={mac}
              onSuggestion={(action) => {
                if (action === "goTo") goToOrAccept();
                else {
                  if (action === "feedback") { setNote(""); setNoteError(null); }
                  command(action);
                }
              }}
              onCommand={command} onAgent={() => setGoal("")} onDragState={(dragging) => engine.set_dragging(dragging)}
              onPlaceWord={(...args) => {
                engine.place_word(...args);
                refresh();
              }} />
            <Suggestions session={session} onCommand={command} mac={mac} />
          </Box>
          <Typography variant="body2" color="text.secondary" role="status">{playback.status}</Typography>
          {session.feedbackError && <Alert severity="warning">Some edit feedback could not be saved: {session.feedbackError}</Alert>}
        </Stack>}
      </Container>
      <Menu anchorEl={rewrite} open={Boolean(rewrite)} disableRestoreFocus disableEnforceFocus onClose={() => setRewrite(null)}>
        <Typography variant="overline" sx={{ px: 2 }}>Rewrite</Typography>
        <MenuItem onClick={() => {
          flushSync(() => {
            setRewrite(null);
            if (session.selection) {
              setModify({ ...session.selection, words: session.words, goal: "" });
            }
          });
          transcript.current.querySelector("[data-modify-input]")?.focus({ preventScroll: true });
        }}>Modify</MenuItem>
        <MenuItem onClick={() => {
          setRewrite(null);
          if (!session.selection) return;
          const error = engine.rewrite(session.selection.start, session.selection.end);
          if (error) setModify({ ...session.selection, words: session.words, goal: "", error });
          else transcript.current.focus({ preventScroll: true });
          refresh();
        }}>Review</MenuItem>
      </Menu>
      <Dialog open={Boolean(session?.feedbackOpen)} onClose={() => command("cancelFeedback")} fullWidth maxWidth="xs">
        <Box component="form" onSubmit={(event) => {
          event.preventDefault();
          if (!note.trim()) return;
          setNoteError(engine.save_feedback(note) ?? null);
          refresh();
        }}>
          <DialogTitle>Suggestion feedback</DialogTitle>
          <DialogContent>
            <TextField autoFocus multiline rows={3} fullWidth value={note}
              placeholder="What should this suggestion do differently?"
              error={Boolean(noteError)} helperText={noteError}
              slotProps={{ htmlInput: { maxLength: 500, "aria-label": "Suggestion feedback" } }}
              onChange={(event) => setNote(event.target.value)} />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => command("cancelFeedback")}>Cancel</Button>
            <Button type="submit" disabled={!note.trim()}>Save feedback</Button>
          </DialogActions>
        </Box>
      </Dialog>
      <Dialog open={goal !== null} onClose={() => setGoal(null)} aria-labelledby="agent-title" fullWidth maxWidth="sm">
        <Box component="form" onSubmit={(event) => {
          event.preventDefault();
          if (!goal?.trim()) return;
          const error = engine.plan(goal);
          setPlanError(error ?? null);
          refresh();
          if (!error) setGoal(null);
        }}>
          <DialogTitle id="agent-title"><Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
            <AutoAwesomeIcon color="primary" /><span>Plan edits with the agent</span>
          </Stack></DialogTitle>
          <DialogContent>
            <DialogContentText sx={{ mb: 2 }}>
              Describe the edits you want. The offline agent reviews {session?.selection ? "the selected words" : "the entire take"};
              you decide which suggestions to apply.
            </DialogContentText>
            <TextField fullWidth autoFocus label="Editing goal" placeholder="Remove filler words and tighten long pauses"
              error={!!planError} helperText={planError}
              value={goal ?? ""} onChange={(event) => setGoal(event.target.value)} />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setGoal(null)}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={!goal?.trim()}>Plan edits</Button>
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

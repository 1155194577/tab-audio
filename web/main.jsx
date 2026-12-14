import "@fontsource-variable/roboto";
import { Alert, AppBar, Box, Button, Card, CardContent, Chip, CircularProgress, Container, CssBaseline, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, FormControlLabel, IconButton, ListItemIcon, Menu, MenuItem, Stack, Switch, TextField, ThemeProvider, ToggleButton, ToggleButtonGroup, Toolbar, Tooltip, Typography } from "@mui/material";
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
import { accountFetch, useAccount } from "./account.js";
import { takeCheckoutReturn } from "./account-session.js";
import { AccountPanel } from "./account-panel.jsx";
import { confirmAccountNavigation } from "./account-navigation.js";
import { planSuggestion } from "./agent-plan.js";
import { Alignment } from "./alignment.jsx";
import { createEditLog, flowId, workspaceFetch } from "./edit-log.js";
import { EditLogExport } from "./edit-log-export.jsx";
import { Suggestions, Transport } from "./editor.jsx";
import ClickSpark from "./react-bits/ClickSpark.jsx";
import { createTauriEngine, createWasmEngine, isTauri } from "./engine.js";
import { MonacoTranscript } from "./monaco-transcript.jsx";
import { QALogin } from "./qa-login.jsx";
import { RecordingFeedback } from "./recording-feedback.jsx";
import { editorShortcut } from "./shortcuts.js";
import { SplitDivider } from "./split-divider.jsx";
import { defaultSplit, readSplit, splitStorageKey } from "./split-resize.js";
import { editorTheme, linearity } from "./theme.js";
import { TicketButton } from "./tickets.jsx";
import { affectsWord, alignTranscript, playheadEditorOffset, suggestionEdits, transcriptChanged, transcriptParts, transcriptText } from "./transcript-edit.js";

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const editLog = createEditLog("audio", null);
const saveLabels = {
  clean: "No unsaved changes",
  dirty: "Unsaved changes",
  saving: "Saving…",
  saved: "Saved",
  failed: "Save failed — retry",
};
const codecHints = {
  mimi: "Build with --features mimi and set MIMI_MODEL",
  speechtokenizer: "Set SPEECHTOKENIZER_CONFIG and SPEECHTOKENIZER_MODEL",
};
const ghostButton = {
  borderColor: "divider",
  color: "text.primary",
  "&:hover": { borderColor: "text.secondary", bgcolor: "action.hover" },
};
const pillGroup = {
  "& .MuiToggleButton-root": {
    borderColor: "divider",
    color: "text.secondary",
    px: 1.75,
    py: 0.25,
    textTransform: "none",
  },
  "& .MuiToggleButton-root.Mui-selected": {
    bgcolor: "text.primary",
    color: "background.default",
    "&:hover": { bgcolor: "text.primary" },
  },
};
const preferredMode = () => {
  try {
    const saved = localStorage.getItem("tab-audio-theme");
    if (saved === "dark" || saved === "light") return saved;
  } catch { /* Storage may be unavailable in private contexts. */ }
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
};

const transcriptKey = (session) => `${session.sourceKey}-transcript`;
const renderTranscript = async (engine, session, text, reference) => {
  const { editWords } = session;
  const parts = transcriptParts(editWords, text, reference);
  const sameSources = parts.filter((part) => !part.newline).every((part, i) => part.source === editWords[i]?.source);
  await engine.setTranscript(text === transcriptText(editWords) && sameSources ? undefined : JSON.stringify(parts));
};

async function openDocument(engine, session) {
  session = session ?? (await engine.snapshot());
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
      if (stored !== initial || reference) await renderTranscript(engine, session, stored, reference);
      draft = stored;
      saved = true;
      session = await engine.snapshot();
    }
  } catch (reason) {
    error = String(reason);
  }
  return { session, draft, reference, saved, error };
}

function App({ engine, initial, initialTransport, startupError }) {
  const [mode, setMode] = useState(preferredMode);
  const theme = useMemo(() => editorTheme(mode), [mode]);
  const [session, setSession] = useState(initial?.session);
  const [draft, setDraft] = useState(initial?.draft ?? "");
  const [savedDraft, setSavedDraft] = useState({ text: initial?.draft ?? "", reference: initial?.reference });
  const [textSaved, setTextSaved] = useState(initial?.saved ?? false);
  const [textError, setTextError] = useState(initial?.error ?? null);
  const [layout, setLayout] = useState(() => initial?.session.hasTranscript ? "split" : "preview");
  const [splitRatio, setSplitRatio] = useState(() => {
    try { return readSplit(localStorage); } catch { return defaultSplit; }
  });
  const [autoRender, setAutoRender] = useState(false);
  const [playback, setPlayback] = useState(initialTransport);
  const transportActive = !!playback?.playing || session?.source === "recording" || session?.source === "pending";
  const [menu, setMenu] = useState(null);
  const [goal, setGoal] = useState(null);
  const [planError, setPlanError] = useState(null);
  const [planCount, setPlanCount] = useState(null);
  const [proposal, setProposal] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [feedbackError, setFeedbackError] = useState(null);
  const [planning, setPlanning] = useState(false);
  const [accountOpen, setAccountOpen] = useState(null);
  const playbackCard = useRef(null);
  const splitGrid = useRef(null);
  const monacoActions = useRef(null);
  const reference = useRef(initial?.reference);
  const sourceRevision = useRef(initial?.session.sourceRevision);
  const applied = useRef({ text: initial?.draft, reference: initial?.reference,
    words: initial?.session.editWords, cuts: JSON.stringify(initial?.session.sourceCuts) });
  const workspace = useRef(null);
  const sourceButton = useRef(null);
  const desktop = Boolean(engine?.isDesktop);
  const needsSave = transcriptChanged(savedDraft, draft, reference.current);
  const saveState = textError ? "failed" : session?.saveState === "saving" ? "saving"
    : needsSave ? "dirty"
    : session?.saveState === "clean" && textSaved ? "saved" : session?.saveState;
  const account = useAccount(() => confirmAccountNavigation(saveState, window.confirm.bind(window)), !desktop);
  const logRequest = desktop || !account.ready ? null : account.user ? accountFetch : account.guestHistory ? workspaceFetch : null;
  const pendingSourceLog = useRef(null);
  const sourceLog = useRef(null);
  sourceLog.current ??= { id: flowId(), plans: new Map(), last: null };
  const logContext = sourceLog.current;
  const log = useCallback((kind, data, flow, field) => {
    if (!logRequest) return;
    const options = { contextId: logContext.id, request: logRequest };
    const id = flow ?? logContext.id;
    if (field) editLog.draft(field, kind, id, data, options);
    else editLog.record(kind, id, data, options);
  }, [logContext, logRequest]);
  const promptFlow = useRef(null);
  const rewriteFlow = useRef(null);
  const feedbackTarget = useRef(null);
  useEffect(() => {
    if (!engine || desktop) return;
    const onUpload = event => {
      const id = flowId();
      pendingSourceLog.current = id;
      if (logRequest) editLog.record("upload", id, event.detail, { contextId: id, request: logRequest });
    };
    window.addEventListener("tab-audio:source-upload", onUpload);
    return () => window.removeEventListener("tab-audio:source-upload", onUpload);
  }, [engine, desktop, logRequest]);
  const refresh = useCallback(async (aligned) => {
    let next = await engine.snapshot();
    if (aligned === true || next.sourceRevision !== sourceRevision.current) {
      const document = await openDocument(engine, next);
      next = document.session;
      if (next.sourceRevision !== sourceRevision.current) {
        sourceLog.current = { id: pendingSourceLog.current ?? flowId(), plans: new Map(), last: null };
        pendingSourceLog.current = null;
      }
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
    setPlayback(await engine.transport());
    return next;
  }, [engine]);

  useEffect(() => {
    if (!engine) return;
    let active = true;
    let inFlight = false;
    const timer = transportActive ? setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await engine.transport();
        if (active) setPlayback(next);
      } finally {
        inFlight = false;
      }
    }, 40) : null;
    const flushSave = () => { void engine.finishSave(); };
    const flushWhenHidden = () => {
      if (document.visibilityState === "hidden") flushSave();
    };
    window.addEventListener("pagehide", flushSave);
    document.addEventListener("visibilitychange", flushWhenHidden);
    return () => {
      active = false;
      if (timer) clearInterval(timer);
      window.removeEventListener("pagehide", flushSave);
      document.removeEventListener("visibilitychange", flushWhenHidden);
    };
  }, [engine, transportActive]);
  useEffect(() => {
    if (!engine || engine.isDesktop) return;
    const cancel = () => { void engine.command("cancelRecording"); };
    const restore = (event) => { if (event.persisted) void refresh(); };
    window.addEventListener("pagehide", cancel);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("pageshow", restore);
      cancel();
    };
  }, [engine, refresh]);
  useEffect(() => {
    if (session?.saveState !== "saving") return;
    const timer = setTimeout(async () => {
      await engine.finishSave();
      await refresh();
    }, 40);
    return () => clearTimeout(timer);
  }, [engine, refresh, session?.saveState]);
  useEffect(() => {
    if (session?.source !== "pending" && !session?.codecBusy && !session?.agentBusy) return;
    let inFlight = false;
    const timer = setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        await refresh();
      } finally {
        inFlight = false;
      }
    }, 100);
    return () => clearInterval(timer);
  }, [refresh, session?.source, session?.codecBusy, session?.agentBusy]);

  const commit = useCallback(async () => {
    const cuts = JSON.stringify(session.sourceCuts);
    try {
      if (transcriptChanged(applied.current, draft, reference.current) || cuts !== applied.current.cuts) {
        await renderTranscript(engine, session, draft, reference.current);
        applied.current = { text: draft, reference: reference.current, words: session.editWords, cuts };
      }
      setTextError(null);
      return true;
    } catch (reason) {
      setTextError(String(reason));
      return false;
    }
  }, [draft, engine, session]);
  useEffect(() => {
    try { localStorage.setItem(splitStorageKey, String(splitRatio)); } catch { /* Storage may be unavailable. */ }
  }, [splitRatio]);

  const editing = layout !== "preview";
  const previewing = layout !== "editor";
  const suggestion = session?.suggestions[proposal];
  const suggestionHasWords = !!suggestion && session.editWords.some((word) => affectsWord(suggestion, word));
  const suggestionInEditor = useMemo(() =>
    suggestionHasWords && suggestionEdits(session.editWords, draft, [suggestion], reference.current).length > 0
  , [draft, session, suggestion, suggestionHasWords]);
  const needsRender = !!session && (transcriptChanged(applied.current, draft, reference.current) ||
    JSON.stringify(session.sourceCuts) !== applied.current.cuts);

  useEffect(() => {
    if (!autoRender || !needsRender || session.source !== "idle") return;
    const timer = setTimeout(async () => {
      if (await commit()) await refresh();
    }, 450);
    return () => clearTimeout(timer);
  }, [autoRender, commit, needsRender, refresh, session?.source]);

  const review = async (index, accept, draftOnly) => {
    const flow = logContext.plans.get(session.suggestions[index]?.proposalId) ?? logContext.id;
    log("action", { action: "review", index, accept }, flow);
    if (!(await engine.reviewSuggestion(index, accept, draftOnly))) return null;
    await refresh();
    return flow;
  };
  const reviewDone = (index, accepted, text, flow) => {
    log(accepted ? "approval" : "rejection", { index, text, suggestion: session.suggestions[index] }, flow);
  };
  const rewrite = async (sources, instruction) => {
    const flow = (instruction != null && rewriteFlow.current) || flowId();
    if (instruction != null) rewriteFlow.current = null;
    log("input", { action: "rewrite", sources, instruction }, flow);
    const before = session.suggestions;
    const error = await engine.rewrite(sources, instruction);
    const next = await refresh();
    if (!error && logRequest) {
      const suggestions = next.suggestions.flatMap((suggestion, index) => {
        if (suggestion.proposalId == null || suggestion.proposalId === before[index]?.proposalId) return [];
        logContext.plans.set(suggestion.proposalId, flow);
        return [{ index, ...suggestion }];
      });
      logContext.last = flow;
      log("output", { action: "rewrite", suggestions }, flow);
    }
    if (error && instruction == null) setTextError(error);
    return error;
  };
  const openFeedback = async (index) => {
    if (await engine.openFeedback(index)) {
      feedbackTarget.current = { index, flow: logContext.plans.get(session.suggestions[index]?.proposalId) };
      setFeedback("");
      setFeedbackError(null);
    }
  };
  const closeFeedback = async () => {
    await engine.cancelFeedback();
    setFeedback(null);
  };
  const reviewHistory = async (action, before, beforeReference, text, alignment, flow) => {
    log("edit", { action, text }, flow);
    await engine.command(action);
    if (applied.current.text === before && applied.current.reference === beforeReference) {
      const next = await engine.snapshot();
      try {
        await renderTranscript(engine, next, text, alignment);
        applied.current = { text, reference: alignment, words: next.editWords, cuts: JSON.stringify(next.sourceCuts) };
        setTextError(null);
      } catch (reason) {
        setTextError(String(reason));
      }
    }
    await refresh();
  };

  const command = useCallback(async (action) => {
    if (action === "import" || action === "record") pendingSourceLog.current = null;
    if (action !== "apply" && action !== "skip") {
      log("action", { action }, action === "undo" || action === "redo" ? undefined : logContext.last);
    }
    if (action === "save") {
      if (session.source !== "idle" || !(await commit())) return;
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
    if (action === "export" && !(await commit())) return;
    if (action === "apply" || action === "skip") {
      if (action === "apply" && !editing) return;
      if (!suggestion || session.source !== "idle") return;
      if (monacoActions.current) {
        await monacoActions.current.review(proposal, action === "apply");
      }
    } else if ((action === "undo" || action === "redo") && monacoActions.current) {
      monacoActions.current.history(action === "redo");
    } else {
      await engine.command(action);
    }
    const saved = await refresh();
    if (action === "save" && logRequest) {
      log("edit", { action, text: draft, cuts: saved.sourceCuts }, logContext.last);
    }
  }, [commit, draft, editing, engine, log, logContext, logRequest, needsSave, proposal, refresh, session, suggestion]);

  const selectCodec = async (_, next) => {
    if (!next || next === session?.codec) return;
    log("input", { field: "preview engine", value: next });
    try {
      await engine.setCodec(next);
      setTextError(null);
    } catch (reason) {
      setTextError(String(reason));
    }
    await refresh();
  };

  const selectLayout = async (_, next) => {
    if (next) log("input", { field: "layout", value: next });
    if (!next || (next !== "editor" && !(await commit()))) return;
    if (next === "editor") await engine.pause();
    setLayout(next);
    if (next === "preview") {
      requestAnimationFrame(() => playbackCard.current?.focus({ preventScroll: true }));
    }
    await refresh();
  };

  const jumpToPreview = async () => {
    const offset = monacoActions.current?.offset();
    if (offset == null) return;
    const words = alignTranscript(session.editWords, draft, reference.current).filter((part) => !part.newline);
    const index = words.findLastIndex((word) => word.start <= offset);
    if (!words.length || !(await commit())) return;
    const next = await engine.snapshot();
    const visible = next.words.flatMap((_, i) => next.removed[i] ? [] : [i]);
    await engine.jumpWord(visible[Math.max(0, index)]);
    await refresh();
    playbackCard.current?.focus({ preventScroll: true });
  };

  const jumpToEditor = () => {
    const cursor = playback?.playingWord ?? playback?.caret?.index;
    if (cursor == null) return;
    const offset = playheadEditorOffset(session, applied.current, draft, reference.current, cursor);
    if (offset != null) monacoActions.current?.reveal(offset);
  };

  const prompting = goal !== null;
  useEffect(() => {
    if (!prompting) { setPlanError(null); promptFlow.current = null; }
    else setPlanCount(null);
  }, [prompting]);

  useEffect(() => {
    if (!engine) return;
    const onAgent = (event) => {
      if (event.defaultPrevented || event.isComposing || !editing || menu || accountOpen || planning ||
          event.target?.closest?.("[data-account-controls]") ||
          editorShortcut(event, false, mac) !== "agent") return;
      event.preventDefault();
      event.stopPropagation();
      setGoal((previous) => previous === null ? "" : null);
    };
    const onKey = (event) => {
      if (event.defaultPrevented || event.isComposing || (event.target instanceof Node && !event.target.isConnected)) return;
      if (accountOpen || planning || event.target?.closest?.("[data-account-controls]")) return;
      const action = editorShortcut(event, false, mac);
      if (action === "save") {
        event.preventDefault();
        if (!event.repeat) void command(action);
        return;
      }
      if (prompting || menu) return;
      const targets = [document.body, playbackCard.current, workspace.current];
      if (action === "controls" && sourceButton.current && !sourceButton.current.disabled) {
        event.preventDefault();
        sourceButton.current.focus();
        return;
      }
      if (!targets.includes(event.target)) return;
      if (previewing && event.repeat && event.key === " ") event.preventDefault();
      if ((previewing && action === "play") || action === "undo" || action === "redo") {
        event.preventDefault();
        void command(action);
      }
    };
    window.addEventListener("keydown", onAgent, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onAgent, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [engine, editing, previewing, prompting, menu, command, accountOpen, planning]);

  const toggleMode = () => {
    const next = mode === "dark" ? "light" : "dark";
    log("input", { field: "theme", value: next });
    setMode(next);
    try { localStorage.setItem("tab-audio-theme", next); } catch { /* Nonessential preference. */ }
  };
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <AppBar position="static" color="transparent" elevation={0}
        sx={{ bgcolor: "background.default", borderBottom: 1, borderColor: "divider", backgroundImage: "none" }}>
        <Toolbar disableGutters sx={{ width: "100%", maxWidth: 1280, mx: "auto", px: { xs: 2, sm: 3 },
          gap: { xs: 0.5, sm: 1.5 }, flexWrap: { xs: "wrap", sm: "nowrap" }, minHeight: 64 }}>
          <Box sx={{
            width: 34, height: 34, borderRadius: "50%", display: "grid", placeItems: "center",
            border: 1, borderColor: "divider", color: "text.primary", bgcolor: "transparent",
          }}><GraphicEqRoundedIcon fontSize="small" /></Box>
          <Typography variant="h3" component="div"
            sx={{ fontWeight: 400, letterSpacing: "-0.02em", whiteSpace: "nowrap" }}>Tab Audio</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: { xs: "none", sm: "block" }, ml: 0.5 }}>
            Local audio studio
          </Typography>
          <Box sx={{ flexGrow: 1 }} />
          <Tooltip title={`Switch to ${mode === "dark" ? "light" : "dark"} theme`}>
            <IconButton aria-label={`Switch to ${mode === "dark" ? "light" : "dark"} theme`} onClick={toggleMode}
              sx={{ border: 1, borderColor: "divider", borderRadius: 9999, color: "text.secondary",
                "&:hover": { color: "text.primary", borderColor: "text.secondary", bgcolor: "action.hover" } }}>
              {mode === "dark" ? <LightModeOutlinedIcon fontSize="small" /> : <DarkModeOutlinedIcon fontSize="small" />}
            </IconButton>
          </Tooltip>
          <Button variant="contained" startIcon={<DownloadRoundedIcon />} disabled={!session || session.canPreview === false}
            aria-haspopup="menu" aria-controls={menu ? "exports" : undefined} aria-expanded={Boolean(menu)}
            onClick={(event) => setMenu(event.currentTarget)}
            sx={{ px: 2.5, borderRadius: 9999, boxShadow: `0 0 0 1px ${linearity.orange}33, 0 0 22px ${linearity.orange}26`,
              "&:hover": { bgcolor: linearity.ember, boxShadow: `0 0 0 1px ${linearity.yellow}44, 0 0 26px ${linearity.orange}40` } }}>Export</Button>
          <Menu id="exports" anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}
            sx={{ "& .MuiPaper-root": { mt: 1, minWidth: 220, borderRadius: 3, border: 1, borderColor: "divider", boxShadow: "none" } }}>
            <MenuItem onClick={() => { setMenu(null); void command("export"); }}>
              <ListItemIcon><AudioFileOutlinedIcon fontSize="small" /></ListItemIcon>Export WAV
            </MenuItem>
            <MenuItem onClick={() => { setMenu(null); void command("exportDataset"); }}>
              <ListItemIcon><TableChartOutlinedIcon fontSize="small" /></ListItemIcon>Export edit dataset
            </MenuItem>
          </Menu>
          {!desktop && <TicketButton page="/app" compact />}
          {!desktop && <AccountPanel account={account} open={accountOpen} setOpen={setAccountOpen} />}
        </Toolbar>
      </AppBar>
      <Container maxWidth={false} component="main" tabIndex={-1} ref={workspace} aria-label="Editing workspace"
        sx={{ maxWidth: 1280, mx: "auto", px: { xs: 2, sm: 3 }, py: { xs: 3, md: 4 }, outline: "none" }}>
        {!desktop && !account.user && account.error && <Alert severity="warning" sx={{ mb: 2 }}>{account.error}</Alert>}
        {logRequest && session && <EditLogExport log={editLog} request={logRequest} scope={account.user ? "your signed-in account" : "this browser"} />}
        {startupError && <Alert severity="error">Could not start Tab Audio: {startupError}</Alert>}
        {!startupError && !session && <Stack role="status" direction="row" spacing={2} sx={{ alignItems: "center" }}>
          <CircularProgress size={20} /><Typography>Loading Tab Audio…</Typography>
        </Stack>}
        {session && <Stack spacing={2.5}>
          <Stack direction={{ xs: "column", md: "row" }} spacing={2}
            sx={{ alignItems: { xs: "start", md: "end" }, justifyContent: "space-between" }}>
            <Box>
              <Typography variant="overline" color="text.secondary">Editing session</Typography>
              <Typography variant="h1" sx={{ mt: 0.5, overflowWrap: "anywhere", fontWeight: 400 }}>{session.title}</Typography>
            </Box>
            <Stack direction="row" useFlexGap sx={{ alignItems: "center", flexWrap: "wrap", flexShrink: 0 }} spacing={1}>
              {session.source === "recording" ? <>
                {desktop ? <Chip color="error" variant="outlined" label="Recording" /> :
                  <RecordingFeedback engine={engine} onEnded={refresh} />}
                <Button ref={sourceButton} color="error" variant="outlined" startIcon={<StopCircleOutlinedIcon />}
                  onClick={() => void command("stopRecording")} sx={ghostButton}>Stop recording</Button>
              </> : <>
                <Button ref={sourceButton} variant="outlined" startIcon={<AudioFileOutlinedIcon />}
                  disabled={session.source !== "idle"} onClick={() => void command("import")} sx={ghostButton}>Import audio file</Button>
                <Button variant="outlined" startIcon={<MicNoneRoundedIcon />}
                  disabled={session.source !== "idle"} onClick={() => void command("record")} sx={ghostButton}>Record voice</Button>
              </>}
            </Stack>
          </Stack>
          {session.sourceMessage && <Alert severity="info">{session.sourceMessage}…</Alert>}
          {session.sourceError && <Alert severity="warning">{session.sourceError}</Alert>}
          <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
            <Button variant="contained" startIcon={<SaveOutlinedIcon />}
              disabled={session.source !== "idle" || (!needsRender && !session.canSave && !needsSave)}
              aria-keyshortcuts={mac ? "Meta+S" : "Control+S"} onClick={() => void command("save")}
              sx={{ borderRadius: 9999, px: 2.5 }}>Save edits</Button>
            <FormControlLabel control={<Switch size="small" checked={autoRender}
              onChange={(event) => {
                log("input", { field: "auto-render", value: event.target.checked });
                setAutoRender(event.target.checked);
              }} />} label="Auto-render" />
            <Tooltip title={textError ?? session.saveError ?? ""}>
              <Chip role="status" size="small" variant="outlined" label={saveLabels[saveState]}
                color={saveState === "failed" ? "warning" : saveState === "saved" ? "success" : "default"} />
            </Tooltip>
            {session.codecs?.length > 1 && <Stack direction="row" spacing={1} sx={{ alignItems: "center", ml: { sm: "auto" } }}>
              <Typography variant="caption" color="text.secondary">Preview engine</Typography>
              <ToggleButtonGroup exclusive size="small" value={session.codec} onChange={selectCodec} aria-label="Preview engine" sx={pillGroup}>
                {session.codecs.map((item) => (
                  <Tooltip key={item.id} title={item.available ? item.label : (codecHints[item.id] ?? `${item.label} unavailable`)}>
                    <span>
                      <ToggleButton value={item.id} disabled={!item.available || session.source !== "idle"}>
                        {item.label}
                      </ToggleButton>
                    </span>
                  </Tooltip>
                ))}
              </ToggleButtonGroup>
              {session.codecBusy && <CircularProgress size={16} aria-label="Decoding codec preview" />}
            </Stack>}
          </Stack>
          {textError && <Alert severity="warning">{textError}</Alert>}
          <Stack direction="row" spacing={1} sx={{ alignItems: "center", justifyContent: "space-between" }}>
            <ToggleButtonGroup exclusive value={layout} onChange={selectLayout} aria-label="Layout" size="small" sx={pillGroup}>
              <ToggleButton value="split" disabled={!session.hasTranscript}>Split</ToggleButton>
              <ToggleButton value="editor" disabled={!session.hasTranscript}>Editor</ToggleButton>
              <ToggleButton value="preview">Preview</ToggleButton>
            </ToggleButtonGroup>
            {editing && <Button size="small" variant="outlined" startIcon={<AutoAwesomeIcon />}
              disabled={session.agentBusy} onClick={() => setGoal("")} sx={ghostButton}>
              {session.agentBusy ? "Planning…" : "Ask agent"}
            </Button>}
          </Stack>
          {planCount > 0 && <Alert severity="success" role="status">
            {planCount} {planCount === 1 ? "suggestion" : "suggestions"} to review. Look for sparkle actions in the transcript.
          </Alert>}
          <Box ref={splitGrid} style={{ "--editor-fr": `${splitRatio}fr`, "--playback-fr": `${100 - splitRatio}fr` }} sx={{
            display: "grid", alignItems: "start", gap: 1.5,
            gridTemplateColumns: layout === "split" ? { xs: "minmax(0, 1fr)", md: "minmax(0, var(--editor-fr)) auto minmax(0, var(--playback-fr))" }
              : "minmax(0, 1fr)",
          }}>
            {session.hasTranscript && <Card component="section" id="transcript-editor" aria-label="Transcript editor"
              sx={{ display: editing ? "block" : "none", minWidth: 0 }}>
              <CardContent>
                <Typography variant="h2">Editor</Typography>
                <MonacoTranscript key={session.sourceRevision} visible={editing} text={draft} theme={mode === "dark" ? "vs-dark" : "vs"}
                  readOnly={session.source !== "idle"}
                  reference={reference.current} onChange={(text, alignment, reviewFlow) => {
                    log("edit", { text }, reviewFlow ?? logContext.last, "transcript");
                    reference.current = alignment;
                    setDraft(text);
                  }} onSave={() => void command("save")} onReview={review} onReviewDone={reviewDone} onReviewHistory={reviewHistory} words={session.editWords}
                  suggestions={session.suggestions} actions={monacoActions} mac={mac}
                  onProposal={setProposal} onRewrite={rewrite} onFeedback={openFeedback}
                  onRewriteDraft={(text) => log("input", { value: text }, rewriteFlow.current ??= flowId(), "rewrite instruction")}
                  onRewriteClose={() => { rewriteFlow.current = null; }}
                  completion={async (text) => {
                    const result = await engine.completion(text);
                    if (result) {
                      const flow = flowId();
                      log("input", { action: "completion", text }, flow);
                      log("output", { action: "completion", text: result }, flow);
                    }
                    return result;
                  }} />
              </CardContent>
            </Card>}
            {layout === "split" && <SplitDivider grid={splitGrid} ratio={splitRatio} onResize={value => {
              log("input", { value }, logContext.id, "split size");
              setSplitRatio(value);
            }}
              onJumpToPreview={jumpToPreview} onJumpToEditor={jumpToEditor} />}
            {previewing && playback && <Stack spacing={1.5} sx={{ minWidth: 0 }}>
              <Transport session={session} transport={playback} root={playbackCard} onCommand={command} onSeek={async (time) => {
                log("input", { time }, logContext.id, "seek");
                await engine.seek(time);
                await refresh();
              }} />
              <Alignment key={session.sourceRevision} engine={engine} session={session} onAligned={() => refresh(true)} log={log} />
            </Stack>}
          </Box>
          {editing && <Suggestions session={session} focus={proposal} onCommand={command} mac={mac}
            alreadyRemoved={suggestionHasWords && !suggestionInEditor}
            scoreEngine={!desktop ? engine : null} scoreRequest={account.user ? accountFetch : null} />}
          <Typography variant="body2" color="text.secondary" role="status" sx={{ "&:empty": { position: "absolute" } }}>
            {session.status}
          </Typography>
          {session.feedbackError && <Alert severity="warning">Some edit feedback could not be saved: {session.feedbackError}</Alert>}
        </Stack>}
      </Container>
      <Dialog open={feedback !== null} onClose={closeFeedback} aria-labelledby="feedback-title" fullWidth maxWidth="sm">
        <Box component="form" onSubmit={async (event) => {
          event.preventDefault();
          log("input", { action: "suggestion feedback", index: feedbackTarget.current?.index, feedback }, feedbackTarget.current?.flow);
          const error = await engine.saveFeedback(feedback);
          if (error) setFeedbackError(error);
          else { await closeFeedback(); await refresh(); }
        }}>
          <DialogTitle id="feedback-title" sx={{ fontWeight: 400, letterSpacing: "-0.01em" }}>Suggestion feedback</DialogTitle>
          <DialogContent>
            <TextField autoFocus fullWidth multiline label="Feedback" value={feedback ?? ""}
              onChange={(event) => {
                log("input", { value: event.target.value, index: feedbackTarget.current?.index }, feedbackTarget.current?.flow, "suggestion feedback");
                setFeedback(event.target.value);
              }} error={Boolean(feedbackError)} helperText={feedbackError} />
          </DialogContent>
          <DialogActions><Button onClick={closeFeedback}>Cancel</Button>
            <Button type="submit" disabled={!feedback?.trim()}>Save feedback</Button></DialogActions>
        </Box>
      </Dialog>
      <Dialog open={prompting} onClose={() => { if (!planning) setGoal(null); }} aria-labelledby="agent-title" fullWidth maxWidth="sm">
        <Box component="form" onSubmit={async (event) => {
          event.preventDefault();
          if (!goal?.trim() || planning) return;
          const flow = promptFlow.current ?? flowId();
          promptFlow.current = null;
          log("input", { action: "plan", goal, scope: monacoActions.current?.planningScope() }, flow);
          setPlanning(true);
          setPlanError(null);
          setPlanCount(null);
          let error;
          let count;
          try {
            if (desktop) {
              error = await engine.plan(goal);
            } else {
              let scope;
              const indexes = await planSuggestion(engine, goal, account.user ? async (input, signal) => {
                log("input", { action: "workers plan", ...JSON.parse(input) }, flow);
                const result = await account.requestPlan(input, signal);
                if (Array.isArray(result?.edits)) log("output", { action: "workers plan", edits: result.edits }, flow);
                return result;
              } : null,
                () => (scope = monacoActions.current?.planningScope()));
              const next = await refresh();
              for (const index of indexes) {
                const proposalId = next.suggestions[index]?.proposalId;
                if (proposalId != null) logContext.plans.set(proposalId, flow);
              }
              logContext.last = flow;
              log("output", { action: "plan", suggestions: indexes.map(index => ({ index, ...next.suggestions[index] })) }, flow);
              monacoActions.current?.trackPlan(indexes, scope?.span);
              count = indexes.length;
            }
            if (desktop) await refresh();
          } catch (reason) {
            error = String(reason);
          } finally {
            setPlanning(false);
          }
          setPlanError(error ?? null);
          if (!error) {
            setPlanCount(count ?? null);
            if (count !== 0) setGoal(null);
          }
        }}>
          <DialogTitle id="agent-title" sx={{ fontWeight: 400, letterSpacing: "-0.01em" }}><Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
            <AutoAwesomeIcon color="primary" /><span>Plan edits with the agent</span>
          </Stack></DialogTitle>
          <DialogContent>
            <DialogContentText sx={{ mb: 2 }}>
              Describe the edits you want. {desktop
                ? "If an online planner API key is configured, your editing goal and scoped transcript are sent to that planner; otherwise planning runs locally."
                : account.user
                ? "Workers AI receives your goal and the transcript in scope (not audio). If AI is unavailable, the agent plans offline."
                : "The offline agent reviews the selection, or the whole transcript if nothing is selected. Sign in to use Workers AI."}
              {" "}You decide which suggestions to apply.
            </DialogContentText>
            {planError && <Alert severity="error" sx={{ mb: 2 }}>{planError}</Alert>}
            {planCount === 0 && <Alert severity="info" role="status" sx={{ mb: 2 }}>
              No suggestions found. Try a different goal or select another part of the transcript.
            </Alert>}
            <TextField fullWidth autoFocus disabled={planning} label="Editing goal" placeholder="Remove filler words and tighten long pauses"
              value={goal ?? ""} onChange={(event) => {
                log("input", { value: event.target.value }, promptFlow.current ??= flowId(), "editing goal");
                setPlanCount(null);
                setPlanError(null);
                setGoal(event.target.value);
              }} />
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
// React Bits ClickSpark paints a short burst on every click; it is purely
// decorative, so it wraps whichever screen the app renders.
const show = element => root.render(
  <ClickSpark sparkColor="#8b5cf6" sparkCount={10} sparkRadius={26} duration={500}>
    {element}
  </ClickSpark>
);
const start = async (engine) => {
  try {
    const initial = await openDocument(engine);
    const initialTransport = await engine.transport();
    show(<App key="editor" engine={engine} initial={initial} initialTransport={initialTransport} />);
  } catch (error) {
    show(<App key="error" startupError={String(error)} />);
  }
};

const checkoutReturn = isTauri() ? null : takeCheckoutReturn(new URL(window.location.href), () => window.sessionStorage);
if (!isTauri() && window.location.pathname === "/qa-login") {
  show(<QALogin />);
} else if (checkoutReturn) {
  window.location.replace(checkoutReturn);
} else if (isTauri()) {
  show(<App key="loading" />);
  void start(createTauriEngine(window.__TAURI_INTERNALS__.invoke));
} else if (window.wasmBindings) {
  show(<App key="loading" />);
  try {
    void start(createWasmEngine(new window.wasmBindings.BrowserEditor()));
  } catch (error) {
    show(<App key="error" startupError={String(error)} />);
  }
} else {
  show(<App key="loading" />);
  window.addEventListener("TrunkApplicationStarted", () => {
    try {
      void start(createWasmEngine(new window.wasmBindings.BrowserEditor()));
    } catch (error) {
      show(<App key="error" startupError={String(error)} />);
    }
  }, { once: true });
}

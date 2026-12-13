import ArrowBackRounded from "@mui/icons-material/ArrowBackRounded";
import FileUploadOutlined from "@mui/icons-material/FileUploadOutlined";
import {
  Alert, Box, Button, Card, CardContent, Chip, Container, CssBaseline, Divider, FormControlLabel,
  LinearProgress, MenuItem, Stack, Switch, TextField, ThemeProvider, Typography,
} from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createEditLog, fileMetadata, flowId } from "./edit-log.js";
import { EditLogExport } from "./edit-log-export.jsx";
import { editorTheme, linearity } from "./theme.js";
import { hasVideoUploadSize, isVideoReviewSelected, maxVideoFiles, orderVideoResumeFiles, projectKey, uploadVideoChunk, videoRequest, videoUploadChunk } from "./video-api.js";
import { exportVideoFiles, exportVideoMp4, paintVideo, videoFonts, videoHeight, videoPptx, videoSrt, videoTimeline, videoWidth, videoZip } from "./video-media.js";
import { videoOpenSlide } from "./video-open-slide.js";

const theme = editorTheme("light");
const stage = { waiting: "Not uploaded", rejected: "Upload rejected", queued: "Queued", processing: "Transcribing", failed: "ASR failed", ready: "Drafting slides" };
const editLog = createEditLog("video");
const recordingFlow = (id, index) => `${id}:${index}`;
const rowPath = (id, index, part) => `/${id}/${index}/${part}`;
const stem = name => name.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N}_. -]/gu, "_").replace(/^[. ]+|[. ]+$/g, "").slice(0, 105) || "recording";
const stamp = time => `${Number(time).toFixed(2)} s`;

function download(data, name) {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function Preview({ id, index, slides, cues, words, duration }) {
  const canvas = useRef(null);
  const player = useRef(null);
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const timeline = useMemo(() => videoTimeline(slides, words, duration), [slides, words, duration]);
  useEffect(() => {
    const cancel = new AbortController();
    let url;
    videoRequest(rowPath(id, index, "original"), { binary: true, signal: cancel.signal }).then(blob => {
      if (cancel.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setSource(url);
    }).catch(error => { if (!cancel.signal.aborted) setError(error.message); });
    return () => { cancel.abort(); if (url) URL.revokeObjectURL(url); };
  }, [id, index]);
  useEffect(() => {
    const audio = player.current;
    if (!audio || !canvas.current) return;
    let frame, live = true;
    function draw() {
      paintVideo(canvas.current, timeline, cues, audio.currentTime);
    }
    function loop() {
      draw();
      if (!audio.paused && !audio.ended) frame = requestAnimationFrame(loop);
    }
    function sync() { cancelAnimationFrame(frame); loop(); }
    const events = ["play", "pause", "seeking", "loadeddata", "ended"];
    events.forEach(event => audio.addEventListener(event, sync));
    sync();
    videoFonts(slides, cues).then(() => { if (live) draw(); });
    return () => { live = false; cancelAnimationFrame(frame); events.forEach(event => audio.removeEventListener(event, sync)); };
  }, [timeline, slides, cues]);
  return <Stack gap={1.25}>
    <Box component="canvas" ref={canvas} width={videoWidth} height={videoHeight} aria-label="Synced slides and subtitles preview"
      sx={{ display: "block", width: "100%", backgroundColor: "#142038", borderRadius: 2 }} />
    <Box component="audio" ref={player} src={source || undefined} controls aria-label="Original audio preview"
      onError={() => { if (source) setError("This browser could not play the original audio."); }} sx={{ width: "100%", display: "block" }} />
    {error && <Alert severity="error">{error}</Alert>}
  </Stack>;
}

function Review({ id, index, file, state, onState, locked, setDirty, onExport }) {
  const flow = recordingFlow(id, index);
  const [slides, setSlides] = useState(state.current.slides);
  const [cues, setCues] = useState(state.current.cues);
  const [feedback, setFeedback] = useState("");
  const [version, setVersion] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("slides");
  const dirty = slides !== state.current.slides || cues !== state.current.cues;
  const disabled = busy || locked;

  useEffect(() => {
    setSlides(state.current.slides);
    setCues(state.current.cues);
    setDirty(false);
  }, [state, setDirty]);

  function changeSlides(update) { setSlides(update); setDirty(true); }
  function changeCues(update) { setCues(update); setDirty(true); }
  function discard() {
    editLog.record("action", flow, { action: "discard", version: state.current.id });
    setSlides(state.current.slides); setCues(state.current.cues); setDirty(false); setError("");
  }
  async function act(action, args = {}) {
    const operationId = flowId();
    editLog.record(action === "revise" ? "input" : action === "edit" ? "edit" : "action", flow,
      { action, operationId, version: state.current.id, ...args });
    setBusy(true);
    setError("");
    try {
      const next = await videoRequest(rowPath(id, index, "draft"), { method: "POST", input: { action, revision: state.revision, ...args } });
      const kind = action === "revise" ? "output" : action === "approval" ? (next.approved ? "approval" : "rejection") : "edit";
      editLog.record(kind, flow, { action, operationId, previousVersion: state.current.id, current: next.current, approved: next.approved });
      setSlides(next.current.slides);
      setCues(next.current.cues);
      setVersion("");
      if (action === "revise") setFeedback("");
      onState(next);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  const numeric = value => value === "" ? "" : Number(value);
  const wordLabel = id => {
    const word = state.words[id - 1];
    return word ? `${word.text} · ${stamp(word.start)}` : "";
  };
  function changeSlide(i, update) {
    editLog.draft(`slide:${i}:${Object.keys(update)[0]}`, "edit", flow, { index: i, update, version: state.current.id });
    changeSlides(previous => previous.map((value, j) => j === i ? { ...value, ...update } : value));
  }
  function changeCue(i, update) {
    editLog.draft(`cue:${i}:${Object.keys(update)[0]}`, "edit", flow, { index: i, update, version: state.current.id });
    changeCues(previous => previous.map((value, j) => j === i ? { ...value, ...update } : value));
  }
  const timeline = videoTimeline(slides, state.words, file.duration);
  return <Stack gap={2} minWidth={0}>
    <Card><CardContent><Stack gap={1.5}>
      <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
        <Typography component="h2" variant="h2" sx={{ mr: "auto", overflowWrap: "anywhere" }}>{file.name}</Typography>
        <Chip size="small" label={state.current.generation === "workers-ai" ? "AI draft" : "Transcript template"} />
        <FormControlLabel control={<Switch checked={state.approved && !dirty} disabled={disabled || dirty}
          onChange={event => act("approval", { approved: event.target.checked })} />} label="Approved" sx={{ mr: 0 }} />
      </Stack>
      <Preview id={id} index={index} slides={slides} cues={cues} words={state.words} duration={file.duration} />
      {state.words.length === 0 && <Alert severity="warning">Whisper did not detect speech. Review the original audio before approving.</Alert>}
      <Stack direction="row" gap={1} flexWrap="wrap">
        <Button variant="contained" disabled={disabled || dirty || !state.approved} onClick={() => onExport("mp4")}>Export MP4</Button>
        <Button variant="outlined" disabled={disabled || dirty || !state.approved} onClick={() => onExport("pptx")}>Export PPTX</Button>
        <Button variant="outlined" disabled={disabled || dirty || !state.approved} onClick={() => onExport("srt")}>Export SRT</Button>
        <Button variant="outlined" disabled={disabled || dirty || !state.approved} onClick={() => onExport("open-slide")}>
          Export Open Slide workspace
        </Button>
      </Stack>
    </Stack></CardContent></Card>
    <Card><CardContent><Stack gap={2}>
      <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center">
        <Typography component="h2" variant="h2" sx={{ mr: "auto" }}>Review and edit</Typography>
        <Button variant={tab === "slides" ? "contained" : "outlined"} onClick={() => setTab("slides")}>Slides ({slides.length})</Button>
        <Button variant={tab === "subtitles" ? "contained" : "outlined"} onClick={() => setTab("subtitles")}>Subtitles ({cues.length})</Button>
      </Stack>
      {error && <Alert severity="error">{error}</Alert>}
      {tab === "slides" ? <>
        <Typography variant="body2" color="text.secondary">Adjust the inclusive starting and ending word IDs to retime slides. Save changes before approving.</Typography>
        {slides.map((slide, i) => <Stack key={i} component="section" gap={1.25} sx={{ border: 1, borderColor: "divider", borderRadius: 1, p: 2 }}>
          <Typography component="h3" variant="h3">Slide {i + 1} · {stamp(timeline[i].start)} – {stamp(timeline[i].end)}</Typography>
          <TextField label="Slide title" value={slide.title} disabled={disabled} onChange={event => changeSlide(i, { title: event.target.value })} />
          <Stack direction={{ xs: "column", sm: "row" }} gap={1.25}>
            <TextField label="First word ID" type="number" value={slide.firstWord} helperText={wordLabel(slide.firstWord)} fullWidth
              disabled={disabled || !state.words.length} onChange={event => changeSlide(i, { firstWord: numeric(event.target.value) })} />
            <TextField label="Last word ID" type="number" value={slide.lastWord} helperText={wordLabel(slide.lastWord)} fullWidth
              disabled={disabled || !state.words.length} onChange={event => changeSlide(i, { lastWord: numeric(event.target.value) })} />
          </Stack>
          <TextField label="Bullets (one per line)" multiline minRows={2} value={slide.bullets.join("\n")} disabled={disabled}
            onChange={event => changeSlide(i, { bullets: event.target.value.split("\n") })} />
          <TextField label="Speaker notes" multiline minRows={2} value={slide.notes} disabled={disabled}
            onChange={event => changeSlide(i, { notes: event.target.value })} />
        </Stack>)}
      </> : <>
        <Typography variant="body2" color="text.secondary">Use up to two lines of 42 characters per cue. Times are in seconds from the original recording.</Typography>
        {!cues.length && <Typography>No subtitle cues were generated.</Typography>}
        {cues.map((cue, i) => <Stack key={i} direction={{ xs: "column", sm: "row" }} gap={1.25} alignItems={{ sm: "flex-start" }}>
          <TextField label={`Cue ${i + 1} start`} type="number" value={cue.start} disabled={disabled} sx={{ minWidth: 105 }}
            slotProps={{ htmlInput: { step: 0.01 } }} onChange={event => changeCue(i, { start: numeric(event.target.value) })} />
          <TextField label={`Cue ${i + 1} end`} type="number" value={cue.end} disabled={disabled} sx={{ minWidth: 105 }}
            slotProps={{ htmlInput: { step: 0.01 } }} onChange={event => changeCue(i, { end: numeric(event.target.value) })} />
          <TextField label={`Cue ${i + 1} text`} multiline value={cue.text} disabled={disabled} fullWidth
            onChange={event => changeCue(i, { text: event.target.value })} />
        </Stack>)}
      </>}
      <Stack direction="row" gap={1}>
        <Button variant="contained" disabled={disabled || !dirty} onClick={() => act("edit", {
          slides: slides.map(slide => ({ ...slide, bullets: slide.bullets.map(bullet => bullet.trim()).filter(Boolean) })), cues,
        })}>Save changes</Button>
        <Button disabled={disabled || !dirty} onClick={discard}>Discard changes</Button>
      </Stack>
      <Divider />
      <Typography component="h3" variant="h3">Revise with feedback</Typography>
      <TextField label="What should change?" placeholder="For example, shorten the bullets and emphasize the final recommendation."
        multiline minRows={2} value={feedback} disabled={disabled} slotProps={{ htmlInput: { maxLength: 1500 } }}
        onChange={event => {
          editLog.draft("revision feedback", "input", flow, { value: event.target.value, version: state.current.id });
          setFeedback(event.target.value);
        }} />
      <Button variant="outlined" sx={{ alignSelf: "start" }} onClick={() => act("revise", { feedback })}
        disabled={disabled || dirty || !feedback.trim()}>{busy ? "Working…" : "Revise slides"}</Button>
      <Stack direction={{ xs: "column", sm: "row" }} gap={1}>
        <TextField select label="Version history" value={version} disabled={disabled || state.versions.length <= 1} size="small" fullWidth
          onChange={event => {
            editLog.record("input", flow, { field: "restore version", value: event.target.value });
            setVersion(event.target.value);
          }}>
          <MenuItem value="">Choose an earlier version</MenuItem>
          {state.versions.slice(0, -1).toReversed().map(item => <MenuItem key={item.id} value={item.id}>Version {item.id} · {item.kind}</MenuItem>)}
        </TextField>
        <Button variant="outlined" disabled={disabled || dirty || !version} onClick={() => act("restore", { version })}>Restore version</Button>
      </Stack>
    </Stack></CardContent></Card>
  </Stack>;
}

function Studio() {
  const [id, setId] = useState(() => localStorage.getItem(projectKey));
  const [project, setProject] = useState(null);
  const [index, setIndex] = useState(0);
  const selection = useRef({ id, index });
  const [state, setState] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const selected = project?.files[index];
  const approved = project?.files.filter(file => file.approved).length ?? 0;
  const waiting = project?.files.findIndex(file => file.status === "waiting") ?? -1;

  useEffect(() => {
    if (!id) return;
    let timer;
    const cancel = new AbortController();
    async function poll() {
      let continuePolling = true;
      try {
        const next = await videoRequest(`/${id}`, { signal: cancel.signal });
        if (cancel.signal.aborted) return;
        setProject(next);
        const pending = next.files.flatMap((file, i) => file.status === "ready" && !file.drafted ? [i] : []);
        const settled = await Promise.allSettled(pending.slice(0, 3).map(async i => {
          const flow = recordingFlow(id, i);
          const draft = await videoRequest(rowPath(id, i, "draft"), {
            method: "POST", input: { action: "draft" }, signal: cancel.signal,
          });
          if (draft.current.id === 1) editLog.record("output", flow, { words: draft.words, current: draft.current }, { id: `${flow}:draft` });
        }));
        if (cancel.signal.aborted) return;
        const failure = settled.find(result => result.status === "rejected" && result.reason.status !== 409);
        if (failure) { setError(failure.reason.message); continuePolling = false; }
        else continuePolling = pending.length > 0 || next.files.some(file => ["waiting", "queued", "processing"].includes(file.status));
      } catch (error) {
        if (!cancel.signal.aborted) {
          setError(error.status === 404 ? "This project has expired or its workspace token was cleared. Upload a new batch to continue." : error.message);
          continuePolling = false;
        }
      }
      if (!cancel.signal.aborted && continuePolling) timer = setTimeout(poll, 2250);
    }
    poll();
    return () => { cancel.abort(); clearTimeout(timer); };
  }, [id, refresh]);

  useEffect(() => {
    if (!id || !selected?.drafted) return;
    const cancel = new AbortController();
    videoRequest(rowPath(id, index, "draft"), { signal: cancel.signal }).then(next => {
      if (!cancel.signal.aborted && isVideoReviewSelected(selection.current, id, index)) {
        const flow = recordingFlow(id, index);
        if (next.current.id === 1) editLog.record("output", flow, { words: next.words, current: next.current }, { id: `${flow}:draft` });
        setState(previous => previous?.revision >= next.revision ? previous : next);
      }
    }).catch(error => { if (!cancel.signal.aborted) setError(error.message); });
    return () => cancel.abort();
  }, [id, index, selected?.drafted, refresh]);

  async function upload(list, resume = false) {
    let files = Array.from(list);
    if (!files.length) return;
    const batch = flowId();
    editLog.record("upload", batch, { resume, files: files.map(fileMetadata) });
    if (busy) return;
    setError("");
    if (files.length > maxVideoFiles || files.some(file => file.name.length > 150)) {
      setError("Choose up to 20 recordings with names up to 150 characters.");
      return;
    }
    if (!resume && !files.some(hasVideoUploadSize)) {
      setError("Choose at least one nonempty recording no larger than 12 MiB.");
      return;
    }
    if (resume) {
      const pending = project.files.slice(waiting).map(file => file.name);
      const ordered = orderVideoResumeFiles(files, pending);
      if (ordered.length !== files.length || ordered.includes(undefined)) {
        setError("Select the next recordings still marked Not uploaded.");
        return;
      }
      files = ordered;
    }
    if (!resume && dirty && !window.confirm("Discard your unsaved work and start a new batch?")) return;
    setBusy("Preparing and uploading audio");
    setProgress(0);
    try {
      const offset = resume ? waiting : 0;
      let projectId = id;
      if (!resume) {
        const next = await videoRequest("", { method: "POST", input: { names: files.map(file => file.name) } });
        projectId = next.id;
        selection.current = { id: projectId, index: 0 };
        localStorage.setItem(projectKey, projectId);
        setState(null);
        setProject(null);
        setDirty(false);
        setIndex(0);
        setId(projectId);
      }
      files.forEach((file, index) => editLog.record("input", recordingFlow(projectId, offset + index),
        fileMetadata(file), { contextId: batch }));
      for (let i = 0; i < files.length; i += videoUploadChunk) {
        await uploadVideoChunk(projectId, offset + i, files.slice(i, i + videoUploadChunk));
        setProgress(Math.min(i + videoUploadChunk, files.length) / files.length);
      }
    } catch (error) { setError(error.message); }
    finally { setBusy(""); setRefresh(value => value + 1); }
  }

  function select(i) {
    if (i === index || busy || (dirty && !window.confirm("Discard your unsaved changes?"))) return;
    selection.current = { id, index: i };
    setState(null);
    setDirty(false);
    setIndex(i);
  }

  async function exportFile(format) {
    setBusy("Exporting approved recording");
    setProgress(0);
    setError("");
    try {
      const review = await videoRequest(rowPath(id, index, "draft"));
      if (!review.approved) throw new Error("Approve this recording before exporting.");
      let data;
      if (format === "pptx") data = await videoPptx(review.current.slides);
      else if (format === "srt") data = videoSrt(review.current.cues);
      else if (format === "open-slide") data = videoOpenSlide(review, selected.duration);
      else {
        const original = await videoRequest(rowPath(id, index, "original"), { binary: true });
        data = await exportVideoMp4(review, original, setProgress);
      }
      download(data, `${stem(selected.name)}${format === "open-slide" ? "-open-slide.zip" : `.${format}`}`);
    } catch (error) { setError(error.message); }
    finally { setBusy(""); }
  }

  async function exportAll() {
    setBusy("Rendering approved recordings");
    setProgress(0);
    setError("");
    try {
      const files = {};
      const failures = [];
      const jobs = project.files.flatMap((file, index) => file.approved ? [{ file, index }] : []);
      for (const [i, { file, index }] of jobs.entries()) {
        try {
          const review = await videoRequest(rowPath(id, index, "draft"));
          if (!review.approved) throw new Error("Recording is no longer approved.");
          const original = await videoRequest(rowPath(id, index, "original"), { binary: true });
          const rendered = await exportVideoFiles(review, original, value => setProgress((i + value) / jobs.length));
          for (const [name, value] of Object.entries(rendered)) files[`${index + 1}-${stem(file.name)}/${name}`] = value;
        } catch (error) { failures.push(`${file.name}: ${error.message}`); }
        setProgress((i + 1) / jobs.length);
      }
      if (failures.length) setError(failures.join("\n"));
      if (Object.keys(files).length) download(videoZip(files), "audio-to-video.zip");
    } catch (error) { setError(error.message); }
    finally { setBusy(""); }
  }

  const input = (label, resume) => <Button component="label" variant={resume ? "outlined" : "contained"} disabled={!!busy}
    startIcon={<FileUploadOutlined />}>
    {label}<Box component="input" type="file" accept="audio/*,.m4a,.mp4,.wav,.mp3,.flac,.ogg,.opus,.aac,.webm" multiple hidden
      aria-label={label} onChange={event => { void upload(event.target.files, resume); event.target.value = ""; }} />
  </Button>;

  return <Container maxWidth="lg" sx={{ py: { xs: 3, md: 5 } }}>
    <Stack gap={2.5}>
      <Button href="/" startIcon={<ArrowBackRounded />} sx={{ alignSelf: "start" }}>Tab Audio</Button>
      <Box>
        <Typography variant="overline" sx={{ color: linearity.orangeInk }}>Batch video studio</Typography>
        <Typography component="h1" variant="h1">Audio to Video</Typography>
        <Typography color="text.secondary" sx={{ mt: 1 }}>Upload recordings to draft timed slides and subtitles. Review, revise, and export when ready.</Typography>
        <EditLogExport log={editLog} />
      </Box>
      <Card onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }} onDragLeave={() => setDragging(false)}
        onDrop={event => { event.preventDefault(); setDragging(false); void upload(event.dataTransfer.files); }}
        sx={{ borderStyle: "dashed", borderColor: "primary.main", bgcolor: dragging ? "action.hover" : "background.paper" }}>
        <CardContent><Stack direction={{ xs: "column", sm: "row" }} spacing={2} alignItems={{ sm: "center" }}>
          <Box flex={1}>
            <Typography component="h2" variant="h3">Drop recordings here</Typography>
            <Typography variant="body2" color="text.secondary">Up to 20 files · 2 minutes and 12 MiB each · no account required</Typography>
          </Box>
          {input(project ? "Start new batch" : "Choose audio files", false)}
          {waiting >= 0 && input("Resume upload", true)}
        </Stack></CardContent>
      </Card>
      {busy && <Stack gap={0.5}><Typography variant="body2">{busy}…</Typography><LinearProgress variant="determinate" value={progress * 100} /></Stack>}
      {error && <Alert severity="error" sx={{ whiteSpace: "pre-wrap" }} onClose={() => setError("")}
        action={id && !busy ? <Button color="inherit" onClick={() => { setError(""); setRefresh(value => value + 1); }}>Refresh</Button> : undefined}>{error}</Alert>}
      {id && !project && !error && !busy && <LinearProgress aria-label="Loading project" />}
      {project && <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "280px minmax(0, 1fr)" }, gap: 2 }}>
        <Card sx={{ alignSelf: "start" }}><CardContent><Stack gap={1.25}>
          <Typography component="h2" variant="h2">Recordings</Typography>
          {project.files.map((file, i) => <Button key={i} fullWidth disabled={!!busy} aria-pressed={index === i}
            variant={index === i ? "contained" : "text"} onClick={() => select(i)} sx={{ borderRadius: 2, justifyContent: "start", textAlign: "left" }}>
            <Box sx={{ minWidth: 0 }}><Typography variant="body2" sx={{ overflowWrap: "anywhere", fontWeight: 700 }}>{file.name}</Typography>
              <Typography variant="caption">{file.approved ? "Approved" : file.drafted ? "Ready for review" : stage[file.status]}</Typography></Box>
          </Button>)}
          <Divider />
          <Button variant="outlined" disabled={!approved || !!busy || dirty} onClick={exportAll}>Export all ({approved}) ZIP</Button>
          <Typography variant="caption" color="text.secondary">This browser resumes the current batch for seven days.</Typography>
        </Stack></CardContent></Card>
        {selected?.drafted && state ? <Review key={`${id}:${index}`} id={id} index={index} file={selected} state={state} setDirty={setDirty}
          locked={!!busy} onExport={exportFile} onState={next => {
            if (isVideoReviewSelected(selection.current, id, index)) {
              setState(previous => previous?.revision >= next.revision ? previous : next);
              setDirty(false);
            }
            setProject(previous => previous?.id === id ? { ...previous,
              files: previous.files.map((file, i) => i === index ? { ...file, approved: next.approved } : file),
            } : previous);
          }} /> : <Card sx={{ alignSelf: "start" }}><CardContent><Stack gap={1}>
          <Typography component="h2" variant="h2" sx={{ overflowWrap: "anywhere" }}>{selected?.name}</Typography>
          <Typography color="text.secondary">{selected?.status === "rejected" ? selected.error : selected?.status === "failed" ? "Transcription failed for this recording. Other recordings can still be reviewed." :
            selected?.status === "waiting" ? "Waiting for the file to upload." : "Preparing the timed transcript, slides, and subtitles…"}</Typography>
          {selected && ["queued", "processing", "ready"].includes(selected.status) && <LinearProgress aria-label="Preparing recording" />}
        </Stack></CardContent></Card>}
      </Box>}
    </Stack>
  </Container>;
}

createRoot(document.getElementById("video-workspace")).render(<ThemeProvider theme={theme}><CssBaseline /><Studio /></ThemeProvider>);

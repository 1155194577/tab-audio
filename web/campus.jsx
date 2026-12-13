import ArrowBackRounded from "@mui/icons-material/ArrowBackRounded";
import DownloadRounded from "@mui/icons-material/DownloadRounded";
import FileUploadOutlined from "@mui/icons-material/FileUploadOutlined";
import MovieCreationOutlined from "@mui/icons-material/MovieCreationOutlined";
import PlayArrowRounded from "@mui/icons-material/PlayArrowRounded";
import StopRounded from "@mui/icons-material/StopRounded";
import {
  Alert, Box, Button, Card, CardContent, Chip, Container, CssBaseline, Divider,
  LinearProgress, Link, MenuItem, Stack, Tab, Tabs, TextField, ThemeProvider, Typography,
} from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createEditLog, fileMetadata, flowId } from "./edit-log.js";
import { EditLogExport } from "./edit-log-export.jsx";
import { prepareRender, reviewRender } from "../worker/campus-agents.js";
import { platformIDs, presenters, profiles, voices } from "../worker/campus-script.js";
import { parseCampusCsv } from "./campus-csv.js";
import { buildMedia, createPreview, exportCampus, fontFamily, paintCampus, serverVoiceEnabled } from "./campus-media.js";
import { editorTheme, linearity } from "./theme.js";

const defaultSettings = { language: "zh-Hant", kind: "knowledge", presenter: "jade", voice: "calm" };
const starter = { "zh-Hant": "等值分數", "zh-Hans": "等值分数" };
const renderMode = new URLSearchParams(location.search).has("render");
const theme = editorTheme("dark");
const bilingualFont = 'Roboto, "Noto Sans TC", "Noto Sans SC", sans-serif';
const friendly = error => error instanceof Error ? error.message : String(error);

async function agent(skill, args) {
  const id = crypto.randomUUID();
  const response = await fetch("/api/campus/a2a", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "message/send",
      params: { message: { kind: "message", messageId: id, role: "user", parts: [{ kind: "data", data: { skill, args } }] } },
    }),
  });
  const rpc = await response.json();
  if (!response.ok || rpc.error) throw new Error(rpc.error?.message || rpc.error || "Campus production could not finish.");
  return rpc.result.parts[0].data;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function Field({ label, value, choices, onChange }) {
  return <TextField size="small" select label={label} value={value} onChange={event => onChange(event.target.value)} fullWidth
    sx={{ "& .MuiSelect-select": { fontFamily: bilingualFont } }}>
    {choices.map(([value, name]) => <MenuItem key={value} value={value} sx={{ fontFamily: bilingualFont }}>{name}</MenuItem>)}
  </TextField>;
}

function Audit({ edition }) {
  const counts = edition.audit.reduce((acc, item) => ({ ...acc, [item.status]: acc[item.status] + 1 }), { verified: 0, unverified: 0 });
  return <Stack gap={1.5}>
    <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1}>
      <Typography component="h3" variant="h3" sx={{ mr: "auto" }}>Citation audit</Typography>
      <Chip size="small" color="success" label={`${counts.verified} verified`} />
      <Chip size="small" color="warning" label={`${counts.unverified} unverified`} />
    </Stack>
    {edition.audit.map((claim, index) => <Box key={index} sx={{ borderLeft: "1px solid",
      borderColor: claim.sources.length ? linearity.yellow : linearity.orange, pl: 1.5 }}>
      <Typography lang={edition.language} sx={{ fontFamily: fontFamily(edition.language), fontSize: 14 }}>{claim.text}</Typography>
      {claim.sources.length ? claim.sources.map(source => <Box key={source.id} sx={{ mt: 0.5 }}>
        <Link href={source.url} target="_blank" rel="noreferrer" variant="caption" sx={{ fontFamily: bilingualFont }}>{source.collection} · {source.locator}</Link>
        <Typography component="p" variant="caption" color="text.secondary" sx={{ overflowWrap: "anywhere", fontFamily: bilingualFont }}>{source.excerpt}</Typography>
      </Box>) : <Typography variant="caption" color="text.secondary">unverified · Not covered by the indexed passages.</Typography>}
    </Box>)}
    {counts.unverified > 0 && <Alert severity="warning" variant="outlined">Review unverified statements before publishing.</Alert>}
  </Stack>;
}

const editLog = createEditLog("campus");

function Studio({ job, onApply, onApprove, onInvalidate }) {
  const [platform, setPlatform] = useState(job.renders[0].edition.platform);
  const [script, setScript] = useState(() => job.storyboard?.scenes.find(scene => scene.id === "lesson").claims.join("\n") ?? "");
  const [busy, setBusy] = useState(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [warnings, setWarnings] = useState([]);
  const [playing, setPlaying] = useState(false);
  const canvas = useRef(null);
  const media = useRef(null);
  const stop = useRef(null);
  const selected = job.renders.find(render => render.edition.platform === platform) ?? job.renders[0];
  const savedScript = job.storyboard?.scenes.find(scene => scene.id === "lesson").claims.join("\n");
  const dirty = Boolean(job.storyboard && script !== savedScript);
  const approved = job.approvalRequired === false && !dirty;
  const mediaLocked = Boolean(busy) || !approved;

  useEffect(() => {
    let live = true;
    setWarnings([]);
    paintCampus(canvas.current, selected, 0, true);
    document.fonts.ready.then(() => { if (live && !stop.current) paintCampus(canvas.current, selected, 0, true); });
    return () => { live = false; stop.current?.(); stop.current = null; media.current = null; };
  }, [selected]);

  function stopPlayback() {
    stop.current?.();
    stop.current = null;
    setPlaying(false);
    paintCampus(canvas.current, selected, 0, true);
  }

  async function getMedia(render, onProgress) {
    if (media.current?.render === render) return media.current.value;
    const value = await buildMedia(render, onProgress);
    if (render === selected) media.current = { render, value };
    return value;
  }

  async function doWork(label, work) {
    setError("");
    setWarnings([]);
    stopPlayback();
    setBusy(label);
    setProgress(0);
    try { await work(); } catch (error) { setError(friendly(error)); }
    finally { setBusy(null); }
  }

  const preview = () => doWork("Synthesizing preview", async () => {
    const clip = await getMedia(selected, setProgress);
    setWarnings(clip.warnings);
    if (!canvas.current) return;
    stop.current = createPreview(clip, canvas.current, stopPlayback);
    setPlaying(true);
  });
  const exportZip = renders => doWork("Encoding MP4 and packaging", async () => {
    const { zip, warnings } = await exportCampus(renders, getMedia, setProgress);
    setWarnings(warnings);
    download(zip, `campus-${renders.length === 1 ? renders[0].edition.platform : "all-platforms"}.zip`);
  });
  const audit = () => download(new Blob([JSON.stringify(Object.fromEntries(job.renders.map(({ edition }) =>
    [edition.platform, { title: edition.title, claims: edition.audit }])), null, 2)], { type: "application/json" }), "citation-audit.json");

  return <Card sx={{ borderColor: linearity.carbon, bgcolor: linearity.nearBlack }}>
    <CardContent sx={{ p: { xs: 2, md: 3 } }}>
      <Stack spacing={2.5} useFlexGap>
        <Box>
          <Typography variant="overline" color="primary.main">02 / production studio</Typography>
          <Typography component="h2" variant="h2" lang={selected.edition.language} sx={{ fontFamily: fontFamily(selected.edition.language), overflowWrap: "anywhere" }}>
            {selected.edition.title}
          </Typography>
        </Box>
        <Tabs value={selected.edition.platform} variant="scrollable" scrollButtons="auto" aria-label="Platform editions"
          onChange={(_, next) => {
            editLog.record("input", job.id, { field: "platform", value: next });
            stopPlayback(); setError(""); setPlatform(next);
          }}
          sx={{ borderBottom: "1px solid", borderColor: linearity.carbon, minHeight: 40,
            "& .MuiTab-root": { textTransform: "none", minHeight: 40, color: linearity.fog },
            "& .Mui-selected": { color: linearity.white },
            "& .MuiTabs-indicator": { backgroundColor: linearity.orange, height: 2, borderRadius: "9999px" } }}>
          {job.renders.map(({ edition }) => <Tab key={edition.platform} value={edition.platform}
            label={edition.name.split(" · ")[0]} disabled={Boolean(busy)} sx={{ fontFamily: bilingualFont }} />)}
        </Tabs>
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1fr) minmax(200px, .68fr)" }, gap: 3 }}>
          <Stack spacing={2.5} useFlexGap>
            <Stack direction="row" flexWrap="wrap" spacing={0.8} useFlexGap>
              <Chip size="small" label={`${selected.edition.seconds}s · 9:16`} />
              <Chip size="small" label={selected.edition.layout} variant="outlined" />
              <Chip size="small" label={selected.presenter + " · " + selected.voice} variant="outlined" />
            </Stack>
            {job.storyboard && <>
              <TextField label="Lesson script" helperText="One claim per line. Apply edits to recheck citations before approving."
                value={script} onChange={event => {
                  editLog.draft("script", "edit", job.id, { value: event.target.value });
                  setScript(event.target.value); onInvalidate(); stopPlayback();
                }} multiline minRows={3} maxRows={9}
                disabled={Boolean(busy)} slotProps={{ htmlInput: { lang: selected.edition.language, maxLength: 1400 } }}
                sx={{ "& textarea": { fontFamily: fontFamily(selected.edition.language) } }} />
              <Button sx={{ alignSelf: "start" }} disabled={Boolean(busy) || !dirty || !script.trim()}
                onClick={() => doWork("Rechecking script", async () => setScript(await onApply(script)))} variant="outlined">Apply script edits</Button>
            </>}
            <Box lang={selected.edition.language}>
              <Typography component="h3" variant="subtitle2">Spoken narration · {selected.edition.name}</Typography>
              <Stack spacing={1} sx={{ mt: 0.75, fontFamily: fontFamily(selected.edition.language), overflowWrap: "anywhere" }}>
                {selected.tracks.map(track => <Box key={track.start}>
                  <Typography variant="body2" sx={{ fontFamily: "inherit", fontWeight: 500 }}>{track.title}</Typography>
                  <Stack component="ol" spacing={0.25} sx={{ m: 0, pl: 3 }}>
                    {track.lines.map((line, index) => <Typography component="li" variant="body2" key={index}
                      sx={{ fontFamily: "inherit", whiteSpace: "pre-wrap" }}>{line}</Typography>)}
                  </Stack>
                </Box>)}
              </Stack>
            </Box>
            <Box component="details">
              <Typography component="summary" variant="body2" sx={{ cursor: "pointer", fontWeight: 500 }}>Storyboard · {selected.edition.scenes.length} scenes</Typography>
              <Stack component="ol" gap={0.6} lang={selected.edition.language} sx={{ pl: 3, fontFamily: fontFamily(selected.edition.language) }}>
                {selected.edition.scenes.map(scene => <Typography component="li" variant="body2" key={scene.id} sx={{ fontFamily: "inherit" }}>
                  {scene.title} · {scene.seconds}s · {scene.visual}
                </Typography>)}
              </Stack>
            </Box>
            <Divider />
            <Audit edition={selected.edition} />
            {job.storyboard?.generation && <Typography variant="caption" color="text.secondary">
              {job.storyboard.generation === "workers-ai" ? "Drafted with Workers AI" : "Drafted using the lesson template"}
            </Typography>}
            <Alert severity={approved ? "success" : "info"}>{approved ? "Script approved." :
              "Review the spoken narration and citations on each platform tab, then approve to enable preview and export."}</Alert>
            <Button variant="contained" sx={{ alignSelf: "start" }} disabled={Boolean(busy) || dirty || approved}
              onClick={() => doWork("Approving script", onApprove)}>Approve script</Button>
          </Stack>
          <Stack spacing={1.5} useFlexGap alignItems="stretch">
            <Box component="canvas" ref={canvas} width={720} height={1280} aria-label="Vertical video preview"
              sx={{ alignSelf: "center", width: "100%", maxWidth: 250, height: "auto", aspectRatio: "9/16",
                bgcolor: linearity.nearBlack, border: "1px solid", borderColor: linearity.carbon, borderRadius: "17px" }} />
            <Button variant="contained" disabled={mediaLocked} startIcon={playing ? <StopRounded /> : <PlayArrowRounded />}
              onClick={playing ? stopPlayback : preview}>{playing ? "Stop preview" : "Play video preview"}</Button>
            {!serverVoiceEnabled() && <Typography variant="caption" color="text.secondary" textAlign="center">
              Local voice · Mandarin audio is generated on this device.
            </Typography>}
          </Stack>
        </Box>
        <Divider />
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1} useFlexGap flexWrap="wrap">
          <Button variant="contained" startIcon={<DownloadRounded />} disabled={mediaLocked}
            onClick={() => exportZip(job.renders)}>{job.renders.length > 1 ? "Export all platforms" : "Export package"}</Button>
          {job.renders.length > 1 && <Button variant="outlined" disabled={mediaLocked} onClick={() => exportZip([selected])}>Export current edition</Button>}
          <Button onClick={audit} disabled={Boolean(busy)}>Download citation audit</Button>
        </Stack>
        {busy && <Box role="status"><Typography variant="body2">{busy} · {Math.round(progress * 100)}%</Typography>
          <LinearProgress variant={progress > 0 ? "determinate" : "indeterminate"} value={progress * 100} sx={{ mt: 0.8 }} /></Box>}
        {error && <Alert severity="error">{error}</Alert>}
        {warnings.length > 0 && <Alert severity="warning">
          {warnings.map(warning => <div key={warning}>{warning}</div>)}
        </Alert>}
        <Typography color="text.secondary" variant="caption">MP4, burned-in captions, SRT, cover PNG, post copy and citation audit. Encoding runs on this device.</Typography>
      </Stack>
    </CardContent>
  </Card>;
}

function Campus() {
  const [settings, setSettings] = useState(defaultSettings);
  const [input, setInput] = useState("");
  const [jobs, setJobs] = useState([]);
  const [jobID, setJobID] = useState(null);
  const [error, setError] = useState("");
  const queue = useRef(Promise.resolve());
  const lesson = useRef(null);
  const lessonFlow = () => (lesson.current ??= flowId());
  const selected = jobs.find(job => job.id === jobID);
  const ready = selected?.status === "ready";
  const update = (id, fields) => setJobs(current => current.map(job => job.id === id ? { ...job, ...fields } : job));
  const set = field => value => {
    editLog.record("input", lessonFlow(), { field, value });
    setSettings(current => ({ ...current, [field]: value }));
  };

  function enqueue(lessons, contextId) {
    const batch = lessons.map(args => ({ id: flowId(), status: "queued", title: args.input.slice(0, 52), args }));
    setJobs(current => [...current, ...batch]);
    setJobID(batch[0].id);
    setError("");
    for (const job of batch) {
      editLog.record("input", job.id, job.args, { contextId });
      queue.current = queue.current.then(async () => {
        update(job.id, { status: "planning" });
        try {
          const result = await agent("campus_produce", job.args);
          editLog.record("output", job.id, result, { contextId });
          update(job.id, { ...result, title: result.storyboard.title, status: "ready" });
        } catch (error) { update(job.id, { status: "error", error: friendly(error) }); }
      });
    }
  }

  async function upload(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const importId = flowId();
    editLog.record("upload", importId, { ...fileMetadata(file), format: renderMode ? "manifest" : "csv" });
    try {
      if (file.size > 128 * 1024) throw new Error("Choose a file under 128 KB.");
      const source = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (renderMode) {
        const manifest = JSON.parse(source);
        const render = reviewRender(manifest);
        const job = { id: importId, status: "ready", title: render.edition.title, renders: [render], approvalRequired: true };
        editLog.record("input", importId, { manifest });
        setJobs([job]);
        setJobID(job.id);
        setError("");
      } else enqueue(parseCampusCsv(source, settings), importId);
    } catch (error) { setError(friendly(error)); }
  }

  async function save(script) {
    editLog.record("edit", selected.id, { action: "save", script });
    const storyboard = { ...selected.storyboard, scenes: selected.storyboard.scenes.map(scene =>
      scene.id === "lesson" ? { ...scene, claims: script.split("\n").map(line => line.trim()).filter(Boolean) } : scene) };
    const result = await agent("campus_produce_edited", { storyboard, presenter: selected.args.presenter, voice: selected.args.voice });
    editLog.record("edit", selected.id, { action: "saved", storyboard: result.storyboard });
    update(selected.id, result);
    return result.storyboard.scenes.find(scene => scene.id === "lesson").claims.join("\n");
  }

  async function approve() {
    editLog.record("action", selected.id, { action: "approve" });
    if (!selected.storyboard) {
      const renders = selected.renders.map(render => prepareRender({ broadcast: { ...render, approved: true } }));
      editLog.record("approval", selected.id, { approved: true, editions: renders.map(({ edition }) => edition) });
      update(selected.id, { renders, approvalRequired: false });
      return;
    }
    const result = await agent("campus_produce", { storyboard: selected.storyboard, approved: true,
      presenter: selected.args.presenter, voice: selected.args.voice });
    editLog.record("approval", selected.id, { approved: true, storyboard: result.storyboard });
    update(selected.id, result);
  }

  return <ThemeProvider theme={theme}>
    <CssBaseline />
    <Box sx={{ bgcolor: linearity.void, color: linearity.white, pb: { xs: 5, md: 7 },
      borderBottom: "1px solid", borderColor: linearity.carbon }}>
      <Container maxWidth="xl">
        <Stack direction="row" alignItems="center" gap={1.1} sx={{ pt: 2.5, pb: 4 }}>
          <MovieCreationOutlined sx={{ color: linearity.orange }} />
          <Typography sx={{ fontWeight: 500, mr: "auto", letterSpacing: "0.01em" }}>Tab Audio / Campus</Typography>
          <Button href="/" color="inherit" size="small" variant="outlined" startIcon={<ArrowBackRounded />}
            sx={{ borderColor: linearity.carbon, color: linearity.silver,
              "&:hover": { borderColor: linearity.orange, color: linearity.white } }}>Tab Audio home</Button>
        </Stack>
        <Typography variant="overline" component="p" sx={{ color: linearity.orange, letterSpacing: "0.18em" }}>Track 12 · Teacher production studio</Typography>
        <Typography component="h1" variant="h1" sx={{ mt: 1, maxWidth: "19ch" }}>Campus Short Video Director</Typography>
        <Typography sx={{ mt: 1.5, maxWidth: "62ch", color: linearity.fog }}>
          Turn a lesson into vertical videos, with a citation trail you can check before sharing.
        </Typography>
      </Container>
    </Box>
    <Box sx={{ bgcolor: linearity.void, minHeight: "66vh", py: { xs: 3, md: 4 } }}>
      <Container maxWidth="xl">
        <Box sx={{ display: "grid", alignItems: "start", gridTemplateColumns: { xs: "minmax(0, 1fr)", lg: "minmax(320px, .8fr) minmax(0, 1.55fr)" }, gap: 3 }}>
          <Stack spacing={2.5} useFlexGap>
            <Card sx={{ bgcolor: linearity.nearBlack, borderColor: linearity.carbon }}>
              <CardContent sx={{ p: { xs: 2, md: 3 } }}>
                <Stack spacing={2.5} useFlexGap>
                  <Box>
                    <Typography variant="overline" color="primary.main">01 / lesson input</Typography>
                    <Typography component="h2" variant="h2">{renderMode ? "Open an MCP render job" : "Start a new lesson"}</Typography>
                  </Box>
                  {!renderMode && <>
                    <Field label="Input type" value={settings.kind} choices={[["knowledge", "Knowledge point"], ["lesson", "Lesson plan"], ["textbook", "Textbook paragraph"]]} onChange={set("kind")} />
                    <Field label="Script language" value={settings.language} choices={[["zh-Hant", "繁體中文 · Traditional Chinese"], ["zh-Hans", "简体中文 · Simplified Chinese"]]} onChange={set("language")} />
                    <TextField label="Lesson content" placeholder={starter[settings.language]} value={input} multiline minRows={4}
                      onChange={event => {
                        editLog.draft("lesson", "input", lessonFlow(), { value: event.target.value });
                        setInput(event.target.value);
                      }} helperText={`${input.length} / 1200 characters`}
                      slotProps={{ htmlInput: { maxLength: 1200, lang: settings.language } }}
                      sx={{ "& textarea": { fontFamily: fontFamily(settings.language) } }} />
                    <Stack direction={{ xs: "column", sm: "row" }} spacing={{ xs: 2.5, sm: 1.5 }} useFlexGap>
                      <Field label="Digital presenter" value={settings.presenter} choices={presenters.map(value => [value, value])} onChange={set("presenter")} />
                      <Field label="Mandarin voice" value={settings.voice} choices={voices.map(value => [value, value])} onChange={set("voice")} />
                    </Stack>
                    <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
                      <Button variant="contained" disabled={!input.trim()} onClick={() => enqueue([{ ...settings, input }], lessonFlow())}>Generate storyboard</Button>
                      <Button onClick={() => {
                        editLog.record("action", lessonFlow(), { action: "use_sample", value: starter[settings.language] });
                        set("kind")("knowledge"); setInput(starter[settings.language]);
                      }}>Use a sample</Button>
                    </Stack>
                    <Divider />
                  </>}
                  <Button component="label" variant="outlined" startIcon={<FileUploadOutlined />} sx={{
                    alignSelf: "start", borderColor: linearity.carbon, color: linearity.silver,
                    "&:hover": { borderColor: linearity.orange, color: linearity.white },
                  }}>
                    {renderMode ? "Load manifest JSON" : "Import CSV batch"}
                    <Box component="input" type="file" aria-label={renderMode ? "Load manifest JSON" : "Import CSV batch"} hidden
                      accept={renderMode ? ".json,application/json" : ".csv,text/csv"} onChange={upload} />
                  </Button>
                  {!renderMode && <Typography variant="caption" color="text.secondary">
                    Up to 20 lessons per import. Use an <code>input</code> column; <code>language</code> and <code>kind</code> are optional.
                  </Typography>}
                  {error && <Alert severity="error">{error}</Alert>}
                  <EditLogExport log={editLog} />
                </Stack>
              </CardContent>
            </Card>
            {jobs.length > 0 && <Card sx={{ bgcolor: linearity.nearBlack, borderColor: linearity.carbon }}>
              <CardContent sx={{ p: { xs: 2, md: 3 } }}>
                <Typography component="h2" variant="h3">Production queue</Typography>
                <Stack gap={1} sx={{ mt: 1.5 }} aria-live="polite">
                  {jobs.map(job => <Button variant={job.id === jobID ? "contained" : "outlined"} key={job.id}
                    aria-pressed={job.id === jobID} onClick={() => setJobID(job.id)}
                    sx={{ width: "100%", minWidth: 0, justifyContent: "space-between", gap: 1, borderRadius: "9999px", textAlign: "start",
                      borderColor: job.id === jobID ? linearity.orange : linearity.carbon }}>
                    <Box component="span" sx={{ fontFamily: fontFamily(job.args?.language ?? job.renders?.[0]?.edition.language), overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{job.title}</Box>
                    <Box component="span" sx={{ flexShrink: 0, fontSize: 11, textTransform: "capitalize", fontFamily: '"Roboto Mono", ui-monospace, Menlo, monospace', opacity: 0.8 }}>{job.status}</Box>
                  </Button>)}
                </Stack>
              </CardContent>
            </Card>}
          </Stack>
          {ready ? <Studio key={jobID} job={selected} onApply={save} onApprove={approve}
            onInvalidate={() => {
              if (selected.approvalRequired === false) editLog.record("rejection", selected.id, { approved: false, reason: "edited" });
              update(selected.id, { approvalRequired: true });
            }} /> : <Card sx={{ bgcolor: linearity.nearBlack, borderColor: linearity.carbon }}>
            <CardContent sx={{ p: 4 }}>
              <Typography variant="overline" color="primary.main">02 / production studio</Typography>
              <Typography component="h2" variant="h2" sx={{ mt: 0.6 }}>{selected ? "Preparing this lesson" : "Four cuts from one lesson"}</Typography>
              <Typography color="text.secondary" sx={{ mt: 1 }}>
                {selected ? "Drafting platform editions and looking up curriculum sources." : "Preview different stories, not just different sizes. Each cut opens with its own teaching approach."}
              </Typography>
              {selected?.status === "error" ? <Alert severity="error" sx={{ mt: 2 }}>{selected.error}</Alert> : selected && <LinearProgress sx={{ mt: 2 }} />}
              <Stack gap={1} sx={{ mt: 2.5 }}>
                {platformIDs.map(key => <Stack key={key} direction="row" gap={1.2} alignItems="center">
                  <Box sx={{ width: 10, height: 10, bgcolor: profiles[key].color, borderRadius: "50%" }} />
                  <Typography variant="body2" sx={{ flexGrow: 1, fontFamily: bilingualFont }}>{profiles[key].name}</Typography>
                  <Typography variant="body2" color="text.secondary">{profiles[key].seconds}s</Typography>
                </Stack>)}
              </Stack>
            </CardContent>
          </Card>}
        </Box>
      </Container>
    </Box>
  </ThemeProvider>;
}

createRoot(document.getElementById("campus")).render(<Campus />);

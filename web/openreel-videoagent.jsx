import { useEffect, useRef, useState } from "react";
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress,
  List, ListItem, ListItemText, MenuItem, Stack, Tab, Tabs, TextField, ThemeProvider, Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import { executeVideoAgentTool } from "./video-editor-videoagent.js";
import { editorTheme } from "./theme.js";

const theme = editorTheme("dark");
const labels = ["Scenes", "Contact Sheet", "Beats & Audio"];
const seconds = time => `${time.toFixed(2)} s`;
const decibels = value => value === null ? "−∞ dBFS" : `${value.toFixed(1)} dBFS`;

function VideoAgentPanel({ tab, media, getMediaBlob, captureTimeline, open }) {
  const [selected, select] = useState("");
  const [threshold, setThreshold] = useState("10");
  const [minDuration, setMinDuration] = useState("1");
  const [result, setResult] = useState(null);
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState("");
  const active = useRef(null);
  useEffect(() => {
    if (!open) active.current?.abort();
    return () => active.current?.abort();
  }, [open]);
  const choices = media.filter(item => item.type === "video" || (tab === 2 && item.type === "audio"));
  const asset = choices.find(item => item.id === selected) ?? choices[0];
  const reset = () => { setResult(null); setReport(null); };
  const current = result?.asset.id === asset?.id && result?.asset.blob === asset?.blob &&
    result?.asset.fileHandle === asset?.fileHandle && result?.asset.subclip?.inPoint === asset?.subclip?.inPoint &&
    result?.asset.subclip?.outPoint === asset?.subclip?.outPoint ? result?.data : null;

  async function run(label, task) {
    if (active.current || !asset) return;
    const controller = new globalThis.AbortController();
    const { signal } = controller;
    active.current = controller;
    setBusy(label);
    setReport(null);
    try {
      await task(signal);
    } catch (error) {
      if (!signal.aborted) setReport({ severity: "error", message: error.message });
    } finally {
      active.current = null;
      setBusy("");
    }
  }

  const analyze = (name, args, signal) => executeVideoAgentTool(name, { mediaId: asset.id, ...args }, {
    signal, getMediaBlob: () => getMediaBlob(asset),
  });
  const scan = (offset, signal) => analyze("detect_scenes", { threshold: Number(threshold), minDuration: Number(minDuration), offset }, signal);
  function inspect() {
    reset();
    return run(["Detecting shots…", "Generating contact sheet…", "Analyzing audio…"][tab], async signal => {
      const data = tab === 0 ? await scan(0, signal) :
        await analyze(tab === 1 ? "view_contact_sheet" : "analyze_audio_beats", {}, signal);
      setResult({ asset, data });
    });
  }
  function loadMore() {
    return run("Loading shots…", async signal => {
      const page = await scan(current.nextOffset, signal);
      setResult({ asset, data: { ...page, scenes: [...current.scenes, ...page.scenes] } });
    });
  }
  function addShots(shot) {
    return run("Adding shots to timeline…", async signal => {
      const timeline = captureTimeline(asset, signal);
      const shots = shot ? [shot] : [...current.scenes];
      if (!shot) {
        let offset = current.nextOffset;
        while (offset !== null) {
          const page = await scan(offset, signal);
          shots.push(...page.scenes);
          offset = page.nextOffset;
        }
      }
      await timeline.addShots(shots);
      setReport({ severity: "success", message: `Added ${shots.length} ${shots.length === 1 ? "shot" : "shots"} on a new track at the playhead.` });
    });
  }
  function addMarkers() {
    return run("Adding beat markers…", async signal => {
      const added = await captureTimeline(asset, signal).addMarkers(current.beats);
      setReport(added < current.beats.length
        ? { severity: "warning", message: `Added ${added} of ${current.beats.length} beat markers. The timeline limit is 2,000 markers.` }
        : { severity: "success", message: `Added ${added} beat markers relative to the playhead.` });
    });
  }

  return <Stack spacing={2}>
    {!choices.length ? <Alert severity="info">Import {tab === 2 ? "a video or audio file" : "a video"} into the media library to get started.</Alert> :
      <TextField select label="Source media" size="small" value={asset.id} disabled={!!busy} onChange={event => { select(event.target.value); reset(); }}>
        {choices.map(item => <MenuItem key={item.id} value={item.id}>{item.name}</MenuItem>)}
      </TextField>}
    {tab === 0 && <>
      <Typography variant="body2" color="text.secondary">Find visual cuts in the source. Short changes between sampled frames may be missed.</Typography>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5}>
        <TextField size="small" type="number" label="Change threshold (%)" value={threshold} disabled={!!busy}
          slotProps={{ htmlInput: { min: 0, max: 100, step: 1 } }}
          onChange={event => { setThreshold(event.target.value); reset(); }} />
        <TextField size="small" type="number" label="Minimum shot length (s)" value={minDuration} disabled={!!busy}
          slotProps={{ htmlInput: { min: 0.1, step: 0.1 } }}
          onChange={event => { setMinDuration(event.target.value); reset(); }} />
      </Stack>
    </>}
    <Box>
      <Button variant="contained" disabled={!asset || !!busy || (tab === 0 && (!threshold || !minDuration))} onClick={inspect}>
        {["Detect shots", "Generate 3 × 3 contact sheet", "Analyze audio"][tab]}
      </Button>
    </Box>
    {tab === 0 && current && <>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
        <Typography variant="subtitle1">{current.total} {current.total === 1 ? "shot" : "shots"} · {seconds(current.duration)}</Typography>
        <Button startIcon={<AddIcon />} disabled={!!busy || !current.total} onClick={() => addShots()}>Add All Shots</Button>
      </Stack>
      <List dense disablePadding sx={{ maxHeight: 360, overflowY: "auto" }}>
        {current.scenes.map(shot => <ListItem key={shot.sceneId} divider disableGutters sx={{ gap: 1 }}>
          <ListItemText primary={`Shot ${shot.number}`} secondary={`${seconds(shot.start)} – ${seconds(shot.end)} · ${seconds(shot.duration)} long`} />
          <Button size="small" disabled={!!busy} onClick={() => addShots(shot)}>Add Shot to Timeline</Button>
        </ListItem>)}
      </List>
      {current.nextOffset !== null && <Button disabled={!!busy} onClick={loadMore}>Load more shots</Button>}
    </>}
    {tab === 1 && current && <Stack spacing={1}>
      <Box component="img" src={current.dataUrl} alt="Contact sheet with nine frames labeled by source timestamp"
        sx={{ display: "block", alignSelf: "center", maxWidth: "100%", maxHeight: 480, objectFit: "contain", borderRadius: 1 }} />
      <Typography variant="caption" color="text.secondary">{current.timestamps.map(seconds).join(" · ")}</Typography>
    </Stack>}
    {tab === 2 && current && <>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
        <Chip label={current.bpm === null ? "BPM unavailable" : `~${current.bpm} BPM`} />
        <Chip label={`RMS ${decibels(current.rmsDb)}`} />
        <Chip label={`Peak ${decibels(current.peakDb)}`} />
        <Chip label={`${current.beats.length} ${current.beats.length === 1 ? "beat" : "beats"}`} />
      </Stack>
      <Typography variant="body2" color="text.secondary">{asset.subclip ?
        "The playhead aligns with the subclip’s In point." : "The playhead becomes time zero for the source beat markers."}</Typography>
      <Box><Button startIcon={<AddIcon />} disabled={!!busy || !current.beats.length} onClick={addMarkers}>Add Beat Markers to Timeline</Button></Box>
    </>}
    {busy && <Stack spacing={0.5} role="status">
      <LinearProgress aria-label={busy} /><Typography variant="body2">{busy}</Typography>
    </Stack>}
    {report && <Alert severity={report.severity} onClose={() => setReport(null)}>{report.message}</Alert>}
  </Stack>;
}

export function VideoAgentDialog({ open, onClose, ...host }) {
  const [tab, setTab] = useState(0);
  return <ThemeProvider theme={theme}>
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md" keepMounted aria-labelledby="videoagent-title"
      onKeyDown={event => event.stopPropagation()}>
      <DialogTitle id="videoagent-title">VideoAgent</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Tabs value={tab} variant="scrollable" allowScrollButtonsMobile aria-label="VideoAgent tools"
            onChange={(_event, index) => setTab(index)}>
            {labels.map((label, i) => <Tab key={label} id={`videoagent-tab-${i}`} aria-controls={`videoagent-panel-${i}`} label={label} />)}
          </Tabs>
          {labels.map((label, i) => <Box key={label} id={`videoagent-panel-${i}`} role="tabpanel" aria-labelledby={`videoagent-tab-${i}`} hidden={tab !== i}>
            <VideoAgentPanel tab={i} open={open && tab === i} {...host} />
          </Box>)}
        </Stack>
      </DialogContent>
      <DialogActions><Button onClick={onClose}>Close</Button></DialogActions>
    </Dialog>
  </ThemeProvider>;
}

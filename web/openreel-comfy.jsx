import { useEffect, useRef, useState } from "react";
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress,
  MenuItem, Stack, Tab, Tabs, TextField, ThemeProvider, Typography,
} from "@mui/material";
import { comfyExamples, comfyOutput, parseComfyWorkflow, runComfyWorkflow } from "./video-editor-comfy.js";
import { editorTheme } from "./theme.js";

const pretty = value => JSON.stringify(value, null, 2);
const theme = editorTheme("dark");

export function ComfyDialog({ open, onClose, connect, captureTimeline }) {
  const [kind, setKind] = useState("image");
  const [source, setSource] = useState(() => pretty(comfyExamples.image));
  const [view, setView] = useState("nodes");
  const [selected, setSelected] = useState("2");
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState("");
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), []);
  let graph;
  try { graph = parseComfyWorkflow(source); } catch { /* The JSON tab can contain draft text. */ }
  const selectedId = graph && (Object.hasOwn(graph, selected) ? selected : Object.keys(graph)[0]);
  const selectedNode = graph?.[selectedId];

  function example() {
    setSource(pretty(comfyExamples[kind]));
    setSelected(kind === "image" ? "2" : "4");
    setReport(null);
  }

  async function load(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 256 * 1024) throw new Error("Workflows must be under 256 KiB.");
      setSource(pretty(parseComfyWorkflow(await file.text())));
      setReport(null);
    } catch (error) {
      setReport({ severity: "error", text: error.message });
    }
  }

  function save() {
    const url = URL.createObjectURL(new Blob([source], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "comfy-workflow.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function run() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    let added = 0;
    let warnings = [];
    setReport(null);
    setBusy("Submitting workflow…");
    try {
      const workflow = parseComfyWorkflow(source);
      const timeline = captureTimeline();
      const fetch = await connect(signal);
      setBusy("Waiting for Modal to generate…");
      const { job, outputs, warnings: skipped } = await runComfyWorkflow(fetch, kind, workflow, signal);
      warnings = skipped;
      for (const [index, output] of outputs.entries()) {
        setBusy(`Adding output ${index + 1} of ${outputs.length} to the timeline…`);
        const file = await comfyOutput(fetch, job, index, output, signal);
        await timeline.add(file, signal);
        added++;
      }
      setReport({
        severity: warnings.length ? "warning" : "success",
        text: [`Added ${added} ${added === 1 ? "clip" : "clips"} at the playhead.`, ...warnings].join(" "),
      });
    } catch (error) {
      if (!signal.aborted) setReport({
        severity: "error", text: [(added ? `Added ${added} before an error. ` : "") + error.message, ...warnings].join(" "),
      });
    } finally {
      active.current = null;
      if (!signal.aborted) setBusy("");
    }
  }

  return <ThemeProvider theme={theme}>
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md" aria-labelledby="comfy-title" onKeyDown={event => event.stopPropagation()}>
      <DialogTitle id="comfy-title">ComfyUI workflows</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography color="text.secondary">
            Edit locally for free. Run sends the workflow to Modal and uses one Tab Audio AI allowance credit.
            Outputs are added to this project at the current playhead when you start the run.
          </Typography>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", alignItems: "center" }}>
            <TextField select size="small" label="Output" value={kind} onChange={event => setKind(event.target.value)} disabled={Boolean(busy)}>
              <MenuItem value="image">Image · L4</MenuItem>
              <MenuItem value="video">Video · L40S</MenuItem>
            </TextField>
            <Button onClick={example} disabled={Boolean(busy)}>Load example</Button>
            <Button component="label" disabled={Boolean(busy)}>Load API JSON
              <Box component="input" type="file" accept=".json,application/json" hidden disabled={Boolean(busy)} onChange={load} />
            </Button>
            <Button onClick={save} disabled={!graph || Boolean(busy)}>Save JSON</Button>
          </Stack>
          <Tabs value={view} onChange={(_, tab) => setView(tab)} aria-label="Workflow editors">
            <Tab id="comfy-nodes-tab" value="nodes" label="Nodes" aria-controls="comfy-nodes" />
            <Tab id="comfy-json-tab" value="json" label="API JSON" aria-controls="comfy-json" />
          </Tabs>
          {view === "nodes" ? <Stack spacing={2} role="tabpanel" id="comfy-nodes" aria-labelledby="comfy-nodes-tab">
            {selectedNode ? <>
              <TextField select label="Node" value={selectedId} onChange={event => setSelected(event.target.value)}>
                {Object.entries(graph).map(([id, node]) => <MenuItem key={id} value={id}>{id} · {node.class_type}</MenuItem>)}
              </TextField>
              {Object.entries(selectedNode.inputs).map(([key, value]) => {
                const link = Array.isArray(value) && value.length === 2;
                const update = value => setSource(pretty({
                  ...graph, [selectedId]: { ...selectedNode, inputs: { ...selectedNode.inputs, [key]: value } },
                }));
                return <TextField key={`${selectedId}:${key}`} label={key}
                  value={link ? `${value[0]} · output ${value[1]}` : String(value)}
                  disabled={Boolean(busy) || link || (typeof value !== "string" && typeof value !== "number")}
                  type={typeof value === "number" ? "number" : "text"}
                  multiline={key === "text"} helperText={link ? "Connection · edit in API JSON" : undefined}
                  onChange={event => update(typeof value === "number" ? Number(event.target.value) : event.target.value)} />;
              })}
            </> : <Alert severity="info">Edit a valid graph in API JSON to see its nodes and connections here.</Alert>}
          </Stack> : <TextField label="API JSON workflow" id="comfy-json" multiline minRows={12} maxRows={20} fullWidth
            value={source} onChange={event => setSource(event.target.value)} disabled={Boolean(busy)}
            helperText="Paste a ComfyUI Export (API Format) graph, or add nodes and edit links here."
            slotProps={{ input: { sx: { fontFamily: "monospace", fontSize: 13 } } }} />}
          {busy && <Stack spacing={1} role="status"><LinearProgress /><Typography>{busy}</Typography></Stack>}
          {report && <Alert severity={report.severity}>{report.text}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
        <Button variant="contained" onClick={() => void run()} disabled={Boolean(busy) || !graph}>Run workflow</Button>
      </DialogActions>
    </Dialog>
  </ThemeProvider>;
}

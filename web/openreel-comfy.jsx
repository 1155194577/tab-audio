import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Divider,
  FormControlLabel, IconButton, LinearProgress, ListSubheader, Menu, MenuItem, Stack,
  Switch, Tab, Tabs, TextField, ThemeProvider, Tooltip, Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import AutoFixHighIcon from "@mui/icons-material/AutoFixHigh";
import CenterFocusStrongIcon from "@mui/icons-material/CenterFocusStrong";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import {
  addComfyNode, autoLayoutComfyGraph, bezierWirePath, CATEGORY_ACCENTS, COMFY_NODE_SPECS,
  connectComfyNodes, deleteComfyNode, disconnectComfyInput, extractComfyEdges,
  getNodeCategory, getNodeInputPorts, getNodeLayout, getNodeOutputs, getNodeParams,
  getPortColor, HEADER_HEIGHT, isComfyLink, NODE_WIDTH, PARAM_ROW_HEIGHT, PORT_ROW_HEIGHT,
  updateComfyInput, wouldCreateComfyCycle,
} from "./comfy-graph.js";
import { comfyExamples, comfyOutput, parseComfyWorkflow, runComfyWorkflow } from "./video-editor-comfy.js";
import { editorTheme, linearity } from "./theme.js";

const pretty = value => JSON.stringify(value, null, 2);
const theme = editorTheme("dark");
const MIN_ZOOM = 0.35;
const MAX_ZOOM = 1.8;

const NODE_CATEGORIES = ["Loaders", "Conditioning", "Latent", "Sampling", "Output"];
const GROUPED_NODE_TYPES = NODE_CATEGORIES.map(category => ({
  category,
  types: Object.entries(COMFY_NODE_SPECS)
    .filter(([, spec]) => spec.category === category)
    .map(([name]) => name),
}));

function formatParamPreview(value) {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  const text = String(value);
  return text.length > 26 ? `${text.slice(0, 25)}…` : text;
}

function syncPositions(previous, graph) {
  if (!graph) return previous;
  const ids = Object.keys(graph);
  const missing = ids.filter(id => !Object.hasOwn(previous, id));
  const extra = Object.keys(previous).filter(id => !Object.hasOwn(graph, id));
  if (!missing.length && !extra.length) return previous;
  const auto = missing.length ? autoLayoutComfyGraph(graph) : {};
  const next = {};
  for (const id of ids) {
    next[id] = Object.hasOwn(previous, id) ? previous[id] : auto[id];
  }
  return next;
}

export function ComfyDialog({ open, onClose, connect, captureTimeline, t }) {
  const [kind, setKind] = useState("image");
  const [source, setSource] = useState(() => pretty(comfyExamples.image));
  const [view, setView] = useState("graph");
  const [selected, setSelected] = useState("2");
  const [selectedEdgeId, setSelectedEdgeId] = useState(null);
  const [positions, setPositions] = useState(() => autoLayoutComfyGraph(comfyExamples.image));
  const [viewport, setViewport] = useState({ x: 24, y: 24, zoom: 0.85 });
  const [wireDraft, setWireDraft] = useState(null);
  const [addAnchor, setAddAnchor] = useState(null);
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState("");
  const active = useRef(null);
  const canvasRef = useRef(null);
  const dragRef = useRef(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  useEffect(() => () => active.current?.abort(), []);

  const graph = useMemo(() => {
    try { return parseComfyWorkflow(source); } catch { return null; }
  }, [source]);

  const graphRef = useRef(graph);
  graphRef.current = graph;

  useEffect(() => {
    if (!graph) return;
    setPositions(prev => syncPositions(prev, graph));
  }, [graph]);

  const layouts = useMemo(() => {
    if (!graph) return {};
    const map = {};
    for (const [id, node] of Object.entries(graph)) {
      map[id] = getNodeLayout(id, node, graph);
    }
    return map;
  }, [graph]);

  const edges = useMemo(() => (graph ? extractComfyEdges(graph) : []), [graph]);
  const selectedId = graph && (Object.hasOwn(graph, selected) ? selected : Object.keys(graph)[0]);
  const selectedNode = graph?.[selectedId];
  const selectedEdge = edges.find(edge => edge.id === selectedEdgeId) ?? null;

  const commitGraph = useCallback(nextGraph => {
    setSource(pretty(nextGraph));
  }, []);

  const fitView = useCallback((targetGraph, targetPositions) => {
    const el = canvasRef.current;
    if (!el || !targetGraph) return;
    const ids = Object.keys(targetGraph);
    if (!ids.length) return;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const id of ids) {
      const pos = targetPositions[id];
      if (!pos) continue;
      const layout = getNodeLayout(id, targetGraph[id], targetGraph);
      minX = Math.min(minX, pos.x);
      minY = Math.min(minY, pos.y);
      maxX = Math.max(maxX, pos.x + layout.width);
      maxY = Math.max(maxY, pos.y + layout.height);
    }
    if (!Number.isFinite(minX)) return;
    const pad = 32;
    const width = Math.max(1, el.clientWidth - pad * 2);
    const height = Math.max(1, el.clientHeight - pad * 2);
    const graphW = Math.max(1, maxX - minX);
    const graphH = Math.max(1, maxY - minY);
    const zoom = Math.min(1, Math.max(MIN_ZOOM, Math.min(width / graphW, height / graphH)));
    const x = pad + (width - graphW * zoom) / 2 - minX * zoom;
    const y = pad + (height - graphH * zoom) / 2 - minY * zoom;
    setViewport({ x, y, zoom });
  }, []);

  useEffect(() => {
    if (!open || view !== "graph" || !graph) return;
    let raf = 0;
    let attempts = 0;
    function tryFit() {
      const el = canvasRef.current;
      if (el && el.clientWidth > 0 && el.clientHeight > 0) {
        fitView(graphRef.current, positions);
        return;
      }
      if (++attempts < 10) raf = requestAnimationFrame(tryFit);
    }
    raf = requestAnimationFrame(tryFit);
    return () => cancelAnimationFrame(raf);
  }, [open, view]); // eslint-disable-line react-hooks/exhaustive-deps

  // Non-passive wheel listener for smooth zoom around cursor.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || view !== "graph") return;
    function onWheel(event) {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = event.clientX - rect.left;
      const cy = event.clientY - rect.top;
      setViewport(prev => {
        const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
        const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prev.zoom * factor));
        const scale = zoom / prev.zoom;
        return {
          zoom,
          x: cx - (cx - prev.x) * scale,
          y: cy - (cy - prev.y) * scale,
        };
      });
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [view, open]);

  // Global pointer tracking for node drag, canvas pan, and wire creation.
  useEffect(() => {
    function toGraphPoint(clientX, clientY) {
      const el = canvasRef.current;
      if (!el) return { x: 0, y: 0 };
      const rect = el.getBoundingClientRect();
      const vp = viewportRef.current;
      return {
        x: (clientX - rect.left - vp.x) / vp.zoom,
        y: (clientY - rect.top - vp.y) / vp.zoom,
      };
    }
    function onPointerMove(event) {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.mode === "node") {
        const zoom = viewportRef.current.zoom;
        const dx = (event.clientX - drag.startClientX) / zoom;
        const dy = (event.clientY - drag.startClientY) / zoom;
        setPositions(prev => ({
          ...prev,
          [drag.nodeId]: { x: drag.startX + dx, y: drag.startY + dy },
        }));
      } else if (drag.mode === "pan") {
        const dx = event.clientX - drag.startClientX;
        const dy = event.clientY - drag.startClientY;
        setViewport(prev => ({ ...prev, x: drag.startX + dx, y: drag.startY + dy }));
      } else if (drag.mode === "wire") {
        const pt = toGraphPoint(event.clientX, event.clientY);
        setWireDraft(prev => (prev ? { ...prev, cursorX: pt.x, cursorY: pt.y } : null));
      }
    }
    function onPointerUp(event) {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      if (drag.mode === "wire") {
        setWireDraft(null);
        const currentGraph = graphRef.current;
        if (!currentGraph) return;
        const target = document.elementFromPoint(event.clientX, event.clientY);
        if (drag.direction === "output") {
          const hit = target?.closest("[data-comfy-input]");
          if (hit) {
            const toId = hit.getAttribute("data-node-id");
            const inputKey = hit.getAttribute("data-input-key");
            if (toId && inputKey && toId !== drag.nodeId) {
              const next = connectComfyNodes(currentGraph, drag.nodeId, drag.slot, toId, inputKey);
              if (next !== currentGraph) commitGraph(next);
            }
          }
        } else {
          const hit = target?.closest("[data-comfy-output]");
          if (hit) {
            const fromId = hit.getAttribute("data-node-id");
            const fromSlot = Number(hit.getAttribute("data-output-slot"));
            if (fromId && Number.isInteger(fromSlot) && fromId !== drag.nodeId) {
              const next = connectComfyNodes(currentGraph, fromId, fromSlot, drag.nodeId, drag.inputKey);
              if (next !== currentGraph) commitGraph(next);
            }
          } else if (drag.hadLink && event.type !== "pointercancel") {
            const moved = Math.hypot(
              event.clientX - drag.startClientX,
              event.clientY - drag.startClientY,
            );
            const sameSocket = target?.closest("[data-comfy-input]");
            const releasedOnSameSocket = sameSocket
              && sameSocket.getAttribute("data-node-id") === drag.nodeId
              && sameSocket.getAttribute("data-input-key") === drag.inputKey;
            if (moved >= 8 && !releasedOnSameSocket) {
              const next = disconnectComfyInput(currentGraph, drag.nodeId, drag.inputKey);
              if (next !== currentGraph) commitGraph(next);
            }
          }
        }
      }
    }
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, [commitGraph]);

  function startPan(event) {
    if (event.button !== 0) return;
    setSelectedEdgeId(null);
    dragRef.current = {
      mode: "pan",
      startClientX: event.clientX,
      startClientY: event.clientY,
      startX: viewportRef.current.x,
      startY: viewportRef.current.y,
    };
  }

  function startNodeDrag(event, nodeId) {
    if (event.button !== 0) return;
    event.stopPropagation();
    setSelected(nodeId);
    setSelectedEdgeId(null);
    const pos = positions[nodeId] ?? { x: 0, y: 0 };
    dragRef.current = {
      mode: "node",
      nodeId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startX: pos.x,
      startY: pos.y,
    };
  }

  function startOutputWire(event, nodeId, slot, type, startX, startY) {
    if (event.button !== 0 || busy) return;
    event.stopPropagation();
    setSelected(nodeId);
    setSelectedEdgeId(null);
    dragRef.current = { mode: "wire", direction: "output", nodeId, slot };
    setWireDraft({ direction: "output", startX, startY, cursorX: startX, cursorY: startY, type });
  }

  function startInputWire(event, nodeId, inputKey, type, startX, startY, hadLink) {
    if (event.button !== 0 || busy) return;
    event.stopPropagation();
    setSelected(nodeId);
    setSelectedEdgeId(null);
    dragRef.current = {
      mode: "wire",
      direction: "input",
      nodeId,
      inputKey,
      hadLink,
      startClientX: event.clientX,
      startClientY: event.clientY,
    };
    setWireDraft({ direction: "input", startX, startY, cursorX: startX, cursorY: startY, type });
  }

  function applyExample(nextKind = kind) {
    const nextGraph = comfyExamples[nextKind];
    const nextPos = autoLayoutComfyGraph(nextGraph);
    setSource(pretty(nextGraph));
    setPositions(nextPos);
    setSelected(nextKind === "image" ? "2" : "4");
    setSelectedEdgeId(null);
    setReport(null);
    requestAnimationFrame(() => fitView(nextGraph, nextPos));
  }

  function handleAutoLayout() {
    if (!graph) return;
    const nextPos = autoLayoutComfyGraph(graph);
    setPositions(nextPos);
    requestAnimationFrame(() => fitView(graph, nextPos));
  }

  function zoomBy(factor) {
    const el = canvasRef.current;
    const cx = el ? el.clientWidth / 2 : 300;
    const cy = el ? el.clientHeight / 2 : 200;
    setViewport(prev => {
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prev.zoom * factor));
      const scale = zoom / prev.zoom;
      return { zoom, x: cx - (cx - prev.x) * scale, y: cy - (cy - prev.y) * scale };
    });
  }

  function handleAddNode(classType) {
    setAddAnchor(null);
    if (!graph || busy) return;
    const result = addComfyNode(graph, classType);
    if (!result) {
      setReport({ severity: "warning", text: "Workflows are limited to 100 nodes." });
      return;
    }
    const el = canvasRef.current;
    const vp = viewportRef.current;
    const centerX = el ? (el.clientWidth / 2 - vp.x) / vp.zoom - NODE_WIDTH / 2 : 120;
    const centerY = el ? (el.clientHeight / 2 - vp.y) / vp.zoom - 60 : 120;
    setPositions(prev => ({
      ...prev,
      [result.id]: { x: Math.round(centerX), y: Math.round(centerY) },
    }));
    commitGraph(result.graph);
    setSelected(result.id);
    setSelectedEdgeId(null);
  }

  function handleDeleteNode(nodeId) {
    if (!graph || busy || Object.keys(graph).length <= 1) return;
    const next = deleteComfyNode(graph, nodeId);
    commitGraph(next);
    setSelectedEdgeId(null);
    if (selectedId === nodeId) {
      setSelected(Object.keys(next)[0]);
    }
  }

  function handleDeleteEdge(edge) {
    if (!graph || busy || !edge) return;
    commitGraph(disconnectComfyInput(graph, edge.toId, edge.inputKey));
    setSelectedEdgeId(null);
  }

  function handleCanvasKeyDown(event) {
    if (busy || !graph) return;
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    const tag = event.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || event.target?.isContentEditable) return;
    if (selectedEdge) {
      event.preventDefault();
      handleDeleteEdge(selectedEdge);
    }
  }

  async function load(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 256 * 1024) throw new Error("Workflows must be under 256 KiB.");
      const parsed = parseComfyWorkflow(await file.text());
      const nextPos = autoLayoutComfyGraph(parsed);
      setSource(pretty(parsed));
      setPositions(nextPos);
      setSelected(Object.keys(parsed)[0]);
      setSelectedEdgeId(null);
      setReport(null);
      requestAnimationFrame(() => fitView(parsed, nextPos));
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

  // Available output sockets from other nodes for the inspector's connect dropdown.
  const availableOutputs = useMemo(() => {
    if (!graph || !selectedId) return [];
    const list = [];
    for (const [id, node] of Object.entries(graph)) {
      if (id === selectedId) continue;
      for (const slot of getNodeOutputs(id, node, graph)) {
        list.push({ id, slot: slot.index, label: `#${id} ${node.class_type} · ${slot.name}`, type: slot.type });
      }
    }
    return list;
  }, [graph, selectedId]);

  const selectedPorts = selectedNode ? getNodeInputPorts(selectedNode) : [];
  const selectedParams = selectedNode ? getNodeParams(selectedNode) : [];
  const canDeleteNode = Boolean(graph && Object.keys(graph).length > 1 && !busy);

  return <ThemeProvider theme={theme}>
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xl" aria-labelledby="comfy-title"
      onKeyDown={event => event.stopPropagation()}>
      <DialogTitle id="comfy-title" sx={{ pb: 1 }}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
          <Typography variant="h4" component="span">{t("ComfyUI workflows")}</Typography>
          <Typography variant="body2" color="text.secondary">
            {t("$0 while editing on Cloudflare · Run sends to Modal (1 AI credit)")}
          </Typography>
        </Stack>
      </DialogTitle>
      <DialogContent dividers sx={{ pt: 1.5 }}>
        <Stack spacing={1.5}>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", alignItems: "center" }}>
              <TextField select size="small" label={t("Output")} value={kind} onChange={event => setKind(event.target.value)} disabled={Boolean(busy)}>
                <MenuItem value="image">{t("Image · L4")}</MenuItem>
                <MenuItem value="video">{t("Video · L40S")}</MenuItem>
              </TextField>
              <Button size="small" variant="outlined" onClick={() => applyExample(kind)} disabled={Boolean(busy)}>{t("Load example")}</Button>
              <Button size="small" variant="outlined" component="label" disabled={Boolean(busy)}>{t("Load API JSON")}
                <Box component="input" type="file" accept=".json,application/json" hidden disabled={Boolean(busy)} onChange={load} />
              </Button>
              <Button size="small" variant="outlined" onClick={save} disabled={!graph || Boolean(busy)}>{t("Save JSON")}</Button>
            </Stack>
            <Tabs value={view} onChange={(_, tab) => setView(tab)} aria-label={t("Workflow editors")} sx={{ minHeight: 36 }}>
              <Tab id="comfy-graph-tab" value="graph" label={t("Graph")} aria-controls="comfy-graph" sx={{ minHeight: 36, py: 0.5 }} />
              <Tab id="comfy-json-tab" value="json" label="API JSON" aria-controls="comfy-json" sx={{ minHeight: 36, py: 0.5 }} />
            </Tabs>
          </Stack>

          {view === "graph" ? <Box role="tabpanel" id="comfy-graph" aria-labelledby="comfy-graph-tab">
            {graph ? <Stack direction={{ xs: "column", md: "row" }} spacing={1.5} sx={{ alignItems: "stretch" }}>
              {/* Interactive Node & Wire Canvas */}
              <Box sx={{
                flex: 1, minWidth: 0, display: "flex", flexDirection: "column",
                border: `1px solid ${linearity.carbon}`, borderRadius: "17px", overflow: "hidden",
                bgcolor: linearity.void,
              }}>
                {/* Canvas Toolbar */}
                <Stack direction="row" spacing={0.5} sx={{
                  px: 1.25, py: 0.75, borderBottom: `1px solid ${linearity.carbon}`,
                  bgcolor: linearity.nearBlack, alignItems: "center", flexWrap: "wrap",
                }}>
                  <Button size="small" variant="contained" startIcon={<AddIcon />} disabled={Boolean(busy)}
                    onClick={event => setAddAnchor(event.currentTarget)} sx={{ mr: 0.5 }}>
                    {t("Add node")}
                  </Button>
                  <Menu anchorEl={addAnchor} open={Boolean(addAnchor)} onClose={() => setAddAnchor(null)}
                    slotProps={{ paper: { sx: { maxHeight: 360 } } }}>
                    {GROUPED_NODE_TYPES.flatMap(group => [
                      <ListSubheader key={`hdr-${group.category}`} sx={{ bgcolor: linearity.nearBlack, lineHeight: "28px" }}>
                        {t(group.category)}
                      </ListSubheader>,
                      ...group.types.map(name => (
                        <MenuItem key={name} dense onClick={() => handleAddNode(name)}>{name}</MenuItem>
                      )),
                    ])}
                  </Menu>
                  <Tooltip title={t("Auto-layout nodes")}>
                    <IconButton size="small" onClick={handleAutoLayout} aria-label={t("Auto-layout nodes")}>
                      <AutoFixHighIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title={t("Fit graph to view")}>
                    <IconButton size="small" onClick={() => fitView(graph, positions)} aria-label={t("Fit graph to view")}>
                      <CenterFocusStrongIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title={t("Zoom in")}>
                    <IconButton size="small" onClick={() => zoomBy(1.15)} aria-label={t("Zoom in")}>
                      <ZoomInIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title={t("Zoom out")}>
                    <IconButton size="small" onClick={() => zoomBy(1 / 1.15)} aria-label={t("Zoom out")}>
                      <ZoomOutIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  <Typography variant="caption" color="text.secondary" sx={{ px: 0.75, userSelect: "none" }}>
                    {Math.round(viewport.zoom * 100)}%
                  </Typography>
                  {selectedEdge && <Button size="small" color="error" startIcon={<LinkOffIcon />}
                    disabled={Boolean(busy)} onClick={() => handleDeleteEdge(selectedEdge)}>
                    {t("Disconnect wire")}
                  </Button>}
                  <Box sx={{ flex: 1 }} />
                  <Typography variant="caption" color="text.secondary" sx={{ display: { xs: "none", sm: "block" }, userSelect: "none" }}>
                    {t("Drag nodes · Drag ports to wire · Scroll to zoom")}
                  </Typography>
                </Stack>

                {/* Viewport Surface */}
                <Box ref={canvasRef} tabIndex={0} onPointerDown={startPan} onKeyDown={handleCanvasKeyDown}
                  data-testid="comfy-graph-canvas"
                  sx={{
                    position: "relative", height: { xs: 360, md: 470 }, overflow: "hidden",
                    cursor: "grab", userSelect: "none", touchAction: "none", outline: "none",
                    backgroundImage: `radial-gradient(${linearity.carbon} 1px, transparent 1px)`,
                    backgroundSize: `${Math.max(12, 22 * viewport.zoom)}px ${Math.max(12, 22 * viewport.zoom)}px`,
                    backgroundPosition: `${viewport.x}px ${viewport.y}px`,
                    "&:active": { cursor: "grabbing" },
                  }}>
                  <Box sx={{
                    position: "absolute", inset: 0, transformOrigin: "0 0",
                    transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
                  }}>
                    {/* SVG Wire Layer */}
                    <Box component="svg" sx={{
                      position: "absolute", top: 0, left: 0, width: 1, height: 1,
                      overflow: "visible", pointerEvents: "none", zIndex: 1,
                    }}>
                      {edges.map(edge => {
                        const fromPos = positions[edge.fromId];
                        const toPos = positions[edge.toId];
                        const fromCoord = layouts[edge.fromId]?.outputCoords[edge.fromSlot];
                        const toCoord = layouts[edge.toId]?.inputCoords[edge.inputKey];
                        if (!fromPos || !toPos || !fromCoord || !toCoord) return null;
                        const x1 = fromPos.x + fromCoord.x;
                        const y1 = fromPos.y + fromCoord.y;
                        const x2 = toPos.x + toCoord.x;
                        const y2 = toPos.y + toCoord.y;
                        const path = bezierWirePath(x1, y1, x2, y2);
                        const isSelected = selectedEdgeId === edge.id;
                        const color = isSelected ? linearity.orange : getPortColor(edge.type);
                        return <g key={edge.id} style={{ pointerEvents: "stroke", cursor: "pointer" }}
                          onPointerDown={event => { event.stopPropagation(); setSelectedEdgeId(edge.id); }}>
                          <path d={path} fill="none" stroke="transparent" strokeWidth={14} />
                          <path d={path} fill="none" stroke={color} strokeWidth={isSelected ? 3.5 : 2.25}
                            strokeLinecap="round" opacity={isSelected ? 1 : 0.88} />
                        </g>;
                      })}
                      {wireDraft && <path
                        d={wireDraft.direction === "output"
                          ? bezierWirePath(wireDraft.startX, wireDraft.startY, wireDraft.cursorX, wireDraft.cursorY)
                          : bezierWirePath(wireDraft.cursorX, wireDraft.cursorY, wireDraft.startX, wireDraft.startY)}
                        fill="none" stroke={getPortColor(wireDraft.type)} strokeWidth={2.5}
                        strokeDasharray="6 5" strokeLinecap="round" />}
                    </Box>

                    {/* Node Cards Layer */}
                    {Object.entries(graph).map(([id, node]) => {
                      const pos = positions[id] ?? { x: 0, y: 0 };
                      const layout = layouts[id];
                      const isSelected = selectedId === id;
                      const accent = CATEGORY_ACCENTS[getNodeCategory(node.class_type)] ?? CATEGORY_ACCENTS.Custom;
                      return <Box key={id} data-comfy-node={id}
                        onPointerDown={event => startNodeDrag(event, id)}
                        sx={{
                          position: "absolute", left: pos.x, top: pos.y, width: NODE_WIDTH,
                          minHeight: layout.height, zIndex: isSelected ? 3 : 2,
                          bgcolor: "#0d0d0d", borderRadius: "12px", boxSizing: "border-box",
                          boxShadow: isSelected
                            ? `inset 0 0 0 1.5px ${linearity.orange}, 0 0 0 2px ${linearity.orange}44, 0 8px 24px rgba(0,0,0,0.65)`
                            : `inset 0 0 0 1px ${linearity.carbon}, 0 4px 16px rgba(0,0,0,0.5)`,
                          cursor: "move",
                        }}>
                        {/* Node Header */}
                        <Stack direction="row" spacing={0.75} sx={{
                          height: HEADER_HEIGHT, px: 1.25, alignItems: "center",
                          borderBottom: `1px solid ${linearity.carbon}`,
                          borderTopLeftRadius: "10px", borderTopRightRadius: "10px",
                          bgcolor: "#141414",
                          boxShadow: `inset 3px 0 0 ${accent}`,
                        }}>
                          <Typography variant="caption" sx={{
                            color: linearity.fog, fontFamily: "monospace", fontWeight: 600, flexShrink: 0,
                          }}>#{id}</Typography>
                          <Typography variant="body2" noWrap sx={{
                            fontWeight: 600, fontSize: "0.78rem", flex: 1, color: linearity.white,
                          }}>{node.class_type}</Typography>
                          {canDeleteNode && <IconButton size="small" aria-label={t("Delete node {id}", { id })}
                            onPointerDown={event => event.stopPropagation()}
                            onClick={() => handleDeleteNode(id)}
                            sx={{ p: 0.25, color: linearity.fog, "&:hover": { color: linearity.ember } }}>
                            <DeleteOutlineIcon sx={{ fontSize: 15 }} />
                          </IconButton>}
                        </Stack>

                        {/* Ports Section */}
                        <Box sx={{ position: "relative", py: "8px", minHeight: Math.max(layout.inputs.length, layout.outputs.length, 1) * PORT_ROW_HEIGHT + 16 }}>
                          {/* Input sockets (left edge) */}
                          {layout.inputs.map((port, idx) => {
                            const color = getPortColor(port.type);
                            const y = 8 + idx * PORT_ROW_HEIGHT + PORT_ROW_HEIGHT / 2;
                            return <Box key={port.key} sx={{
                              position: "absolute", left: 0, top: y - PORT_ROW_HEIGHT / 2,
                              height: PORT_ROW_HEIGHT, display: "flex", alignItems: "center",
                            }}>
                              <Box data-comfy-input="true" data-node-id={id} data-input-key={port.key}
                                title={`${port.key} (${port.type}) — drag to connect or disconnect`}
                                onPointerDown={event => startInputWire(event, id, port.key, port.type, pos.x, pos.y + HEADER_HEIGHT + y, Boolean(port.link))}
                                sx={{
                                  width: 22, height: 22, ml: "-11px", display: "flex",
                                  alignItems: "center", justifyContent: "center",
                                  cursor: "crosshair", flexShrink: 0,
                                  "&:hover > span": { transform: "scale(1.3)" },
                                }}>
                                <Box component="span" sx={{
                                  width: 12, height: 12, borderRadius: "50%",
                                  border: `2px solid ${color}`,
                                  bgcolor: port.link ? color : linearity.void,
                                  transition: "transform 0.1s",
                                  pointerEvents: "none",
                                }} />
                              </Box>
                              <Typography variant="caption" noWrap sx={{
                                ml: 0.25, fontSize: "0.7rem", color: port.link ? linearity.white : linearity.fog,
                                maxWidth: 108,
                              }}>{port.key}</Typography>
                            </Box>;
                          })}

                          {/* Output sockets (right edge) */}
                          {layout.outputs.map((slot, idx) => {
                            const color = getPortColor(slot.type);
                            const y = 8 + idx * PORT_ROW_HEIGHT + PORT_ROW_HEIGHT / 2;
                            return <Box key={slot.index} sx={{
                              position: "absolute", right: 0, top: y - PORT_ROW_HEIGHT / 2,
                              height: PORT_ROW_HEIGHT, display: "flex", alignItems: "center",
                            }}>
                              <Typography variant="caption" noWrap sx={{
                                mr: 0.25, fontSize: "0.68rem", color: linearity.silver,
                                textTransform: "uppercase", letterSpacing: "0.03em", maxWidth: 104,
                              }}>{slot.name}</Typography>
                              <Box data-comfy-output="true" data-node-id={id} data-output-slot={slot.index}
                                title={`${slot.name} (${slot.type}) — drag to an input port`}
                                onPointerDown={event => startOutputWire(event, id, slot.index, slot.type, pos.x + NODE_WIDTH, pos.y + HEADER_HEIGHT + y)}
                                sx={{
                                  width: 22, height: 22, mr: "-11px", display: "flex",
                                  alignItems: "center", justifyContent: "center",
                                  cursor: "crosshair", flexShrink: 0,
                                  "&:hover > span": { transform: "scale(1.3)" },
                                }}>
                                <Box component="span" sx={{
                                  width: 12, height: 12, borderRadius: "50%",
                                  border: `2px solid ${color}`, bgcolor: color,
                                  transition: "transform 0.1s",
                                  pointerEvents: "none",
                                }} />
                              </Box>
                            </Box>;
                          })}
                        </Box>

                        {/* Compact Parameter Preview */}
                        {layout.visibleParams.length > 0 && <Box sx={{
                          px: 1.25, pb: 1, pt: 0.75, borderTop: `1px solid ${linearity.carbon}`,
                        }}>
                          {layout.visibleParams.map(param => (
                            <Stack key={param.key} direction="row" spacing={1} sx={{
                              height: PARAM_ROW_HEIGHT, alignItems: "center", justifyContent: "space-between",
                            }}>
                              <Typography variant="caption" sx={{ color: linearity.fog, fontSize: "0.68rem", flexShrink: 0 }}>
                                {param.key}
                              </Typography>
                              <Typography variant="caption" noWrap sx={{
                                color: linearity.silver, fontFamily: "monospace", fontSize: "0.68rem",
                              }}>
                                {formatParamPreview(param.value)}
                              </Typography>
                            </Stack>
                          ))}
                          {layout.extraParams > 0 && <Typography variant="caption" sx={{
                            color: linearity.ash, fontSize: "0.66rem", display: "block", height: PARAM_ROW_HEIGHT, lineHeight: `${PARAM_ROW_HEIGHT}px`,
                          }}>{t("+{count} more in inspector", { count: layout.extraParams })}</Typography>}
                        </Box>}
                      </Box>;
                    })}
                  </Box>
                </Box>
              </Box>

              {/* Synced Node Inspector Sidebar */}
              <Box sx={{
                width: { xs: "100%", md: 310 }, flexShrink: 0,
                border: `1px solid ${linearity.carbon}`, borderRadius: "17px",
                bgcolor: linearity.nearBlack, p: 1.5,
                maxHeight: { md: 522 }, overflowY: "auto",
              }}>
                {selectedNode ? <Stack spacing={1.5}>
                  <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                    <TextField select size="small" fullWidth label={t("Selected node")} value={selectedId}
                      onChange={event => { setSelected(event.target.value); setSelectedEdgeId(null); }}>
                      {Object.entries(graph).map(([id, node]) => (
                        <MenuItem key={id} value={id}>#{id} · {node.class_type}</MenuItem>
                      ))}
                    </TextField>
                    {canDeleteNode && <Tooltip title={t("Delete node")}>
                      <IconButton size="small" color="error" onClick={() => handleDeleteNode(selectedId)} aria-label={t("Delete selected node")}>
                        <DeleteOutlineIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>}
                  </Stack>

                  {selectedPorts.length > 0 && <>
                    <Typography variant="overline" color="text.secondary">{t("Connections")}</Typography>
                    <Stack spacing={1}>
                      {selectedPorts.map(port => {
                        const color = getPortColor(port.type);
                        const linkedValue = port.link ? `${port.link[0]}:${port.link[1]}` : "";
                        return <Stack key={port.key} spacing={0.5}>
                          <Stack direction="row" spacing={0.75} sx={{ alignItems: "center", justifyContent: "space-between" }}>
                            <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
                              <Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: color }} />
                              <Typography variant="caption" sx={{ fontWeight: 500 }}>{port.key}</Typography>
                              <Chip label={port.type} size="small" sx={{ height: 18, fontSize: "0.62rem" }} />
                            </Stack>
                            {port.link && <Button size="small" color="error" sx={{ minWidth: 0, px: 1, py: 0, fontSize: "0.7rem" }}
                              disabled={Boolean(busy)}
                              onClick={() => commitGraph(disconnectComfyInput(graph, selectedId, port.key))}>
                              {t("Unlink")}
                            </Button>}
                          </Stack>
                          <TextField select size="small" value={linkedValue} disabled={Boolean(busy)}
                            placeholder={t("Unconnected")}
                            slotProps={{ select: { displayEmpty: true } }}
                            onChange={event => {
                              const raw = event.target.value;
                              if (!raw) {
                                commitGraph(disconnectComfyInput(graph, selectedId, port.key));
                                return;
                              }
                              const sep = raw.lastIndexOf(":");
                              const fromId = raw.slice(0, sep);
                              const fromSlot = Number(raw.slice(sep + 1));
                              commitGraph(connectComfyNodes(graph, fromId, fromSlot, selectedId, port.key));
                            }}>
                            <MenuItem value=""><em>{t("Unconnected — drag a wire")}</em></MenuItem>
                            {availableOutputs
                              .filter(opt => `${opt.id}:${opt.slot}` === linkedValue
                                || !wouldCreateComfyCycle(graph, opt.id, selectedId, port.key))
                              .map(opt => (
                                <MenuItem key={`${opt.id}:${opt.slot}`} value={`${opt.id}:${opt.slot}`}>
                                  {opt.label}
                                </MenuItem>
                              ))}
                          </TextField>
                        </Stack>;
                      })}
                    </Stack>
                  </>}

                  {selectedPorts.length > 0 && selectedParams.length > 0 && <Divider />}

                  {selectedParams.length > 0 && <>
                    <Typography variant="overline" color="text.secondary">{t("Parameters")}</Typography>
                    <Stack spacing={1.25}>
                      {selectedParams.map(({ key, value }) => {
                        if (typeof value === "boolean") {
                          return <FormControlLabel key={`${selectedId}:${key}`} label={key}
                            control={<Switch size="small" checked={value} disabled={Boolean(busy)}
                              onChange={event => commitGraph(updateComfyInput(graph, selectedId, key, event.target.checked))} />} />;
                        }
                        const isNumber = typeof value === "number";
                        return <TextField key={`${selectedId}:${key}`} size="small" label={key}
                          value={isComfyLink(value) ? `${value[0]} · output ${value[1]}` : String(value)}
                          disabled={Boolean(busy) || (typeof value !== "string" && !isNumber)}
                          type={isNumber ? "number" : "text"}
                          multiline={key === "text"} minRows={key === "text" ? 3 : undefined}
                          onChange={event => {
                            const nextVal = isNumber ? Number(event.target.value) : event.target.value;
                            if (isNumber && Number.isNaN(nextVal)) return;
                            commitGraph(updateComfyInput(graph, selectedId, key, nextVal));
                          }} />;
                      })}
                    </Stack>
                  </>}
                </Stack> : <Typography color="text.secondary">{t("Select a node on the canvas to edit its inputs.")}</Typography>}
              </Box>
            </Stack> : <Alert severity="info">{t("Edit a valid graph in API JSON to see its nodes and wires here.")}</Alert>}
          </Box> : <TextField label={t("API JSON workflow")} id="comfy-json" multiline minRows={14} maxRows={22} fullWidth
            value={source} onChange={event => setSource(event.target.value)} disabled={Boolean(busy)}
            helperText={t("Paste a ComfyUI Export (API Format) graph, or edit nodes and links directly. Changes sync with the Graph tab.")}
            slotProps={{ input: { sx: { fontFamily: "monospace", fontSize: 13 } } }} />}

          {busy && <Stack spacing={1} role="status"><LinearProgress /><Typography>{t(busy)}</Typography></Stack>}
          {report && <Alert severity={report.severity}>{t(report.text)}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t("Close")}</Button>
        <Button variant="contained" onClick={() => void run()} disabled={Boolean(busy) || !graph}>{t("Run workflow")}</Button>
      </DialogActions>
    </Dialog>
  </ThemeProvider>;
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent,
  DialogTitle, FormControlLabel, IconButton, LinearProgress, List, ListItemButton, ListItemText, MenuItem,
  Slider, Stack, Switch, Tab, Tabs, TextField, ThemeProvider, Tooltip, Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import DeleteIcon from "@mui/icons-material/DeleteOutlined";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import PauseIcon from "@mui/icons-material/Pause";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import { createBuiltinMesh, render3DSceneFrame } from "./video-editor-3d.js";
import {
  compileEffectRenderer, deleteCustomEffect, exportCustomEffectsJson, importCustomEffectsJson,
  listCustomEffects, parseEffectParams, renderCustomEffectFrame, resolveEffectParams, saveCustomEffect,
} from "./video-editor-custom-effects.js";
import {
  CREATIVE_CATEGORIES, CREATIVE_CLIP_SIZE, CREATIVE_EFFECT_SYNTAX, CREATIVE_MAP_STYLES, CREATIVE_MESH_KINDS,
  encodeCreativeFrame, readCreativeGlb,
} from "./video-editor-creative-tools.js";
import { renderAnimatedMapFrame, WORLD_CITIES } from "./video-editor-maps.js";
import { editorTheme } from "./theme.js";

const theme = editorTheme("dark");
const rows = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(115px, 1fr))", gap: 1.5 };
const columns = { display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "minmax(0, 1.25fr) minmax(0, 1fr)" }, gap: 2 };
const mono = { input: { sx: { fontFamily: "monospace", fontSize: 13 } } };
const titleCase = text => text[0].toUpperCase() + text.slice(1);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const freshEffect = () => ({ name: "Untitled effect", category: "motion", description: "", params: [], code:
  'ctx.fillStyle = "#ff4800";\nctx.fillRect(api.progress * (api.width - 80), api.height / 2 - 40, 80, 80);' });

function Numeric({ label, value, onChange, min, max, step = 1, disabled }) {
  return <TextField size="small" type="number" label={label} value={value} disabled={disabled}
    slotProps={{ htmlInput: { min, max, step } }}
    onChange={event => {
      const raw = event.target.value;
      onChange(raw === "" ? "" : Number(raw));
    }}
    onBlur={() => onChange(clamp(value === "" || !Number.isFinite(value) ? (min ?? 0) : value, min ?? -Infinity, max ?? Infinity))} />;
}

function ColorField({ label, value, onChange, disabled }) {
  return <TextField size="small" type="color" label={label} value={/^#[\da-f]{6}$/i.test(value) ? value : "#ffffff"}
    onChange={event => onChange(event.target.value)} disabled={disabled}
    slotProps={{ inputLabel: { shrink: true }, htmlInput: { style: { minHeight: 24, paddingBlock: 5 } } }} />;
}

function Toggle({ label, value, onChange, disabled }) {
  return <FormControlLabel label={label} control={<Switch size="small" checked={Boolean(value)} onChange={event => onChange(event.target.checked)} disabled={disabled} />} />;
}

function Choice({ label, value, onChange, choices, disabled }) {
  return <TextField select size="small" label={label} value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>
    {choices.map(item => {
      const [value, title] = Array.isArray(item) ? item : [item, titleCase(item)];
      return <MenuItem key={value} value={value}>{title}</MenuItem>;
    })}
  </TextField>;
}

function CanvasPreview({ active, paint, duration, drag, label }) {
  const canvas = useRef(null);
  const position = useRef(0);
  const pointer = useRef(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [error, setError] = useState("");
  const draw = useCallback(at => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const { width, height } = canvas.current;
    ctx.clearRect(0, 0, width, height);
    if (!paint) {
      setError("");
      return;
    }
    try {
      paint(ctx, { width, height, time: at, duration });
      setError("");
    } catch (error) {
      setError(error.message);
    }
  }, [paint, duration]);
  useEffect(() => {
    if (!active) return;
    position.current = Math.min(position.current, duration);
    draw(position.current);
    if (!playing) {
      setTime(position.current);
      return;
    }
    let last = performance.now();
    let request;
    const tick = now => {
      if (now - last >= 1000 / 30) {
        position.current = (position.current + Math.min(0.1, (now - last) / 1000)) % duration;
        last = now;
        draw(position.current);
        setTime(position.current);
      }
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [active, draw, duration, playing]);

  function scrub(_event, value) {
    setPlaying(false);
    position.current = value;
    setTime(value);
    draw(value);
  }

  return <Stack spacing={0.5}>
    <Box sx={{ border: 1, borderColor: "divider", borderRadius: 2, overflow: "hidden",
      bgcolor: "#121318", backgroundImage: "conic-gradient(#1b1d24 25%, #13151a 0 50%, #1b1d24 0 75%, #13151a 0)", backgroundSize: "20px 20px" }}>
      <Box component="canvas" ref={canvas} {...CREATIVE_CLIP_SIZE} aria-label={label} sx={{ display: "block",
        width: "100%", aspectRatio: "16 / 9", touchAction: drag ? "none" : "auto", cursor: drag ? "grab" : "default" }}
        onPointerDown={event => {
          if (!drag || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          pointer.current = [event.clientX, event.clientY];
        }}
        onPointerMove={event => {
          if (!drag || !pointer.current) return;
          const [x, y] = pointer.current;
          pointer.current = [event.clientX, event.clientY];
          drag(event.clientX - x, event.clientY - y);
        }}
        onLostPointerCapture={() => { pointer.current = null; }} />
    </Box>
    <Stack direction="row" spacing={1.5} sx={{ alignItems: "center", px: 0.5 }}>
      <IconButton aria-label={playing ? "Pause preview" : "Play preview"} onClick={() => setPlaying(value => !value)}>
        {playing ? <PauseIcon /> : <PlayArrowIcon />}
      </IconButton>
      <Slider size="small" aria-label="Preview time" min={0} max={duration} step={0.01} value={Math.min(time, duration)}
        valueLabelDisplay="auto" valueLabelFormat={value => `${value.toFixed(2)} s`} onChange={scrub} />
      <Typography variant="caption" sx={{ minWidth: 84, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
        {time.toFixed(2)} / {duration.toFixed(2)} s
      </Typography>
    </Stack>
    {error && <Alert severity="error">{error}</Alert>}
  </Stack>;
}

function Timing({ value, change, disabled }) {
  return <Box sx={rows}>
    <Numeric label="Duration (seconds)" value={value.duration} onChange={duration => change({ duration })} min={0.5} max={30} step={0.1} disabled={disabled} />
    <Numeric label="Frames per second" value={value.fps} onChange={fps => change({ fps })} min={12} max={60} disabled={disabled} />
  </Box>;
}

function AddToTimeline({ disabled, onClick }) {
  return <Button variant="contained" startIcon={<AddIcon />} disabled={disabled} onClick={onClick} sx={{ alignSelf: "flex-start" }}>Add to Timeline</Button>;
}

function EffectParam({ param, value, change, disabled }) {
  const props = { label: param.label, value, onChange: change, disabled };
  if (param.type === "number") return <Numeric {...props} min={param.min} max={param.max} step={param.step} />;
  if (param.type === "color") return <ColorField {...props} />;
  if (param.type === "boolean") return <Toggle {...props} />;
  if (param.type === "select") return <Choice {...props} choices={param.options.map(value => [value, value])} />;
  return <TextField size="small" {...props} onChange={event => change(event.target.value)} />;
}

function saveJson() {
  const url = URL.createObjectURL(new Blob([exportCustomEffectsJson()], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "tab-audio-custom-effects.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function EffectsPanel({ active, disabled, add, notice }) {
  const [library, setLibrary] = useState(listCustomEffects);
  const [draft, setDraft] = useState(() => listCustomEffects()[0]);
  const [definitions, setDefinitions] = useState(() => JSON.stringify(draft.params, null, 2));
  const [values, setValues] = useState({});
  const [timing, setTiming] = useState({ duration: 4, fps: 30 });
  const importInput = useRef(null);
  const { render, error } = useMemo(() => compileEffectRenderer(draft.code), [draft.code]);
  const schema = useMemo(() => {
    try {
      const parsed = parseEffectParams(definitions);
      return { params: parsed };
    } catch (error) {
      return { params: draft.params, error: error.message };
    }
  }, [definitions, draft.params]);
  const effect = useMemo(() => ({ ...draft, params: schema.params }), [draft, schema.params]);
  const resolved = useMemo(() => resolveEffectParams(effect, values), [effect, values]);
  const paint = useMemo(() => render && !schema.error && ((ctx, frame) =>
    renderCustomEffectFrame(ctx, effect, { ...frame, renderer: render, params: values })), [effect, render, schema.error, values]);
  const change = patch => setDraft(current => ({ ...current, ...patch }));
  const changeTiming = patch => setTiming(current => ({ ...current, ...patch }));

  useEffect(() => { if (active) setLibrary(listCustomEffects()); }, [active]);

  const load = item => {
    setDraft(item);
    setDefinitions(JSON.stringify(item.params, null, 2));
    setValues({});
  };
  const save = () => {
    try {
      const copy = draft.builtIn ? { ...effect, id: undefined, createdAt: undefined,
        name: library.find(item => item.id === draft.id)?.name === draft.name ? `${draft.name} copy` : draft.name } : effect;
      const saved = saveCustomEffect({ ...copy, params: effect.params.map(param => ({ ...param, default: resolved[param.key] })) });
      setLibrary(listCustomEffects());
      load(saved);
      notice("success", "Effect saved to the library.");
    } catch (error) {
      notice("error", error.message);
    }
  };
  const remove = () => {
    try {
      if (deleteCustomEffect(draft.id)) {
        const next = listCustomEffects();
        setLibrary(next);
        load(next[0]);
      }
    } catch (error) {
      notice("error", error.message);
    }
  };
  const importJson = async event => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error("Choose a JSON file no larger than 2 MB.");
      const imported = importCustomEffectsJson(await file.text());
      setLibrary(listCustomEffects());
      if (imported.length) load(imported[0]);
      notice("success", imported.length ? `Imported ${imported.length} effect(s).` : "No effects to import.");
    } catch (error) {
      notice("error", error.message);
    }
  };
  const valid = Boolean(paint && draft.name.trim());
  return <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", sm: "190px minmax(0, 1fr)" }, gap: 2 }}>
    <Stack spacing={1} sx={{ minWidth: 0 }}>
      <Stack direction="row" spacing={0.5} sx={{ alignItems: "center", justifyContent: "space-between" }}>
        <Typography variant="subtitle2">Effect library</Typography>
        <Button size="small" startIcon={<AddIcon />} onClick={() => load(freshEffect())} disabled={disabled}>New</Button>
      </Stack>
      <List dense disablePadding sx={{ maxHeight: { xs: 156, sm: 356 }, overflowY: "auto", border: 1, borderColor: "divider", borderRadius: 2 }}>
        {library.map(item => <ListItemButton key={item.id} selected={draft.id === item.id} disabled={disabled} onClick={() => load(item)}>
          <ListItemText primary={item.name} secondary={item.builtIn ? "Starter preset" : titleCase(item.category)} />
        </ListItemButton>)}
      </List>
      <Stack direction="row" useFlexGap spacing={0.5} sx={{ flexWrap: "wrap" }}>
        <Button size="small" disabled={disabled} onClick={() => importInput.current?.click()}>Import JSON</Button>
        <Button size="small" disabled={disabled} onClick={saveJson}>Export JSON</Button>
        <Button size="small" color="error" disabled={disabled || !draft.id || draft.builtIn} onClick={remove}>Delete</Button>
        <input hidden ref={importInput} type="file" accept=".json,application/json" onChange={importJson} />
      </Stack>
    </Stack>
    <Box sx={columns}>
      <Stack spacing={1.5}>
        <CanvasPreview active={active} label="Custom effect preview" paint={paint} duration={Number(timing.duration) || 0.5} />
        <Timing value={timing} change={changeTiming} disabled={disabled} />
        {schema.params.length > 0 && <Box sx={rows}>
          {schema.params.map(param => <EffectParam key={param.key} param={param} value={values[param.key] ?? resolved[param.key]}
            change={value => setValues(current => ({ ...current, [param.key]: value }))} disabled={disabled} />)}
        </Box>}
        <AddToTimeline disabled={disabled || !valid} onClick={() => add(paint, draft.name, timing)} />
      </Stack>
      <Stack spacing={1.5}>
        <Box sx={rows}>
          <TextField size="small" label="Effect name" value={draft.name} onChange={event => change({ name: event.target.value })} disabled={disabled} />
          <Choice label="Category" value={draft.category} choices={CREATIVE_CATEGORIES} onChange={category => change({ category })} disabled={disabled} />
        </Box>
        <TextField size="small" label="Description" value={draft.description} onChange={event => change({ description: event.target.value })} disabled={disabled} />
        <TextField multiline minRows={7} maxRows={16} label="Render code" value={draft.code} disabled={disabled} error={Boolean(error)}
          onChange={event => change({ code: event.target.value })} slotProps={mono} helperText={error || "Restricted Canvas syntax. Changes appear in the preview."} />
        <Accordion disableGutters>
          <AccordionSummary expandIcon={<ExpandMoreIcon />}>Canvas syntax &amp; parameters</AccordionSummary>
          <AccordionDetails>
            <Stack spacing={1}>
              <Typography variant="caption" color="text.secondary">{CREATIVE_EFFECT_SYNTAX}</Typography>
              <TextField label="Parameter definitions (JSON)" multiline minRows={3} maxRows={8} value={definitions} disabled={disabled}
                onChange={event => setDefinitions(event.target.value)} slotProps={mono} error={Boolean(schema.error)} helperText={schema.error} />
            </Stack>
          </AccordionDetails>
        </Accordion>
        <Button variant="outlined" disabled={disabled || !valid} onClick={save} sx={{ alignSelf: "flex-start" }}>Save to Library</Button>
      </Stack>
    </Box>
  </Box>;
}

const axes = ["pitch", "yaw", "roll"];
const initialModel = {
  startRotation: { pitch: 12, yaw: -28, roll: 0 }, endRotation: { pitch: 12, yaw: -28, roll: 0 },
  turntableSpin: 1, scale: 1, cameraDistance: 3.2, tint: "#e78457", overrideTint: false,
  lighting: { key: 1, fill: 1, rim: 1, specular: 1 }, background: "gradient", backgroundColor: "#1e2c4d",
  backgroundColorEnd: "#080d19", duration: 4, fps: 30,
};

function ModelsPanel({ active, disabled, add, notice, captureModelRegistration }) {
  const [kind, setKind] = useState("bottle");
  const [uploaded, setUploaded] = useState(null);
  const [loading, setLoading] = useState(false);
  const [config, setConfig] = useState(initialModel);
  const picker = useRef(null);
  const builtin = useMemo(() => createBuiltinMesh(kind), [kind]);
  const mesh = uploaded?.mesh ?? builtin;
  const change = patch => setConfig(current => ({ ...current, ...patch }));
  const paint = useCallback((ctx, frame) => render3DSceneFrame(ctx, {
    ...config, mesh, tint: config.overrideTint ? config.tint : undefined,
  }, frame), [config, mesh]);
  const drag = (x, y) => setConfig(current => {
    const adjust = orientation => ({ ...orientation,
      pitch: clamp(Number(orientation.pitch) + y * 0.5, -720, 720), yaw: clamp(Number(orientation.yaw) + x * 0.5, -720, 720) });
    return { ...current, startRotation: adjust(current.startRotation), endRotation: adjust(current.endRotation) };
  });
  const load = async event => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setLoading(true);
    try {
      const register = captureModelRegistration?.();
      const mesh = await readCreativeGlb(file);
      register?.(file);
      setUploaded({ name: file.name.replace(/\.glb$/i, ""), mesh });
      notice("success", `Loaded ${file.name}.`);
    } catch (error) {
      notice("error", error.message);
    } finally {
      setLoading(false);
    }
  };
  const locked = disabled || loading;
  return <Box sx={columns}>
    <Stack spacing={1.5}>
      <CanvasPreview active={active} label="3D preview; drag to rotate" paint={paint} duration={Number(config.duration) || 0.5} drag={locked ? null : drag} />
      <Typography color="text.secondary" variant="caption">Drag the preview to rotate both the start and end poses.</Typography>
      <Timing value={config} change={change} disabled={locked} />
      <AddToTimeline disabled={locked} onClick={() => add(paint, uploaded?.name ?? `${titleCase(kind)} 3D model`, config)} />
    </Stack>
    <Stack spacing={1.5}>
      <Box sx={rows}>
        <Choice label="Built-in model" value={uploaded ? "" : kind} choices={[["", "Uploaded model"], ...CREATIVE_MESH_KINDS]}
          onChange={value => { if (value) { setKind(value); setUploaded(null); } }} disabled={locked} />
        <Button variant="outlined" disabled={locked} onClick={() => picker.current?.click()}>{loading ? "Reading model…" : "Upload .glb"}</Button>
        <input ref={picker} hidden type="file" accept=".glb,model/gltf-binary" onChange={load} />
      </Box>
      {uploaded && <Chip size="small" label={uploaded.name} disabled={locked} onDelete={() => setUploaded(null)} sx={{ alignSelf: "flex-start" }} />}
      {["startRotation", "endRotation"].map((key, i) => <Box key={key}>
        <Typography variant="subtitle2" sx={{ mb: 0.75 }}>{i ? "End rotation" : "Start rotation"}</Typography>
        <Box sx={rows}>
          {axes.map(axis => <Numeric key={axis} label={`${i ? "End" : "Start"} ${axis} (°)`} value={config[key][axis]} min={-720} max={720}
            onChange={value => setConfig(current => ({ ...current, [key]: { ...current[key], [axis]: value } }))} disabled={locked} />)}
        </Box>
      </Box>)}
      <Box sx={rows}>
        {[
          ["turntableSpin", "Spin (turns)", -5, 5, 0.1], ["scale", "Model scale", 0.05, 4, 0.05],
          ["cameraDistance", "Camera distance", 0.5, 30, 0.1],
        ].map(([key, label, min, max, step]) => <Numeric key={key} label={label} value={config[key]} min={min} max={max}
          step={step} onChange={value => change({ [key]: value })} disabled={locked} />)}
      </Box>
      <Box>
        <Typography variant="subtitle2" sx={{ mb: 0.75 }}>Lighting</Typography>
        <Box sx={rows}>
          {Object.entries(config.lighting).map(([key, value]) => <Numeric key={key} label={`${titleCase(key)} light`} value={value}
            min={0} max={3} step={0.1} disabled={locked}
            onChange={value => setConfig(current => ({ ...current, lighting: { ...current.lighting, [key]: value } }))} />)}
        </Box>
      </Box>
      <Box sx={rows}>
        <Choice label="Background" value={config.background} choices={["solid", "gradient", "grid", "transparent"]}
          onChange={background => change({ background })} disabled={locked} />
        {config.background !== "transparent" && <ColorField label="Background color" value={config.backgroundColor}
          onChange={backgroundColor => change({ backgroundColor })} disabled={locked} />}
        {["gradient", "grid"].includes(config.background) && <ColorField label="Gradient end" value={config.backgroundColorEnd}
          onChange={backgroundColorEnd => change({ backgroundColorEnd })} disabled={locked} />}
      </Box>
      {config.background === "transparent" && <Typography variant="caption" color="text.secondary">Preview transparency is not preserved in MP4.</Typography>}
      <Box sx={rows}>
        <Toggle label="Override model tint" value={config.overrideTint} onChange={overrideTint => change({ overrideTint })} disabled={locked} />
        {config.overrideTint && <ColorField label="Tint color" value={config.tint} onChange={tint => change({ tint })} disabled={locked} />}
      </Box>
    </Stack>
  </Box>;
}

const nativeRouteColors = { paper: "#a2302b", dark: "#62dfc9", minimal: "#345adb", blueprint: "#ffe47f" };
const cityChoices = WORLD_CITIES.map(city => [city.name, city.name]);
const makeWaypoint = value => ({ ...value, id: crypto.randomUUID() });

function MapsPanel({ active, disabled, add }) {
  const [city, setCity] = useState("Paris");
  const [config, setConfig] = useState(() => ({
    style: "paper", routeColor: "", lineWidth: 6, cameraFollow: false, zoom: 1, title: "", showDistance: false,
    duration: 5, fps: 30, waypoints: ["New York", "London"].map(name => makeWaypoint(WORLD_CITIES.find(city => city.name === name))),
  }));
  const change = patch => setConfig(current => ({ ...current, ...patch }));
  const updateStops = transform => setConfig(current => ({ ...current, waypoints: transform(current.waypoints) }));
  const changeStop = (index, patch) => updateStops(stops => stops.map((stop, i) => i === index ? { ...stop, ...patch } : stop));
  const moveStop = (index, offset) => updateStops(stops => {
    const ordered = [...stops];
    const next = index + offset;
    [ordered[next], ordered[index]] = [ordered[index], ordered[next]];
    return ordered;
  });
  const append = value => updateStops(stops => [...stops, makeWaypoint(value)]);
  const paint = useCallback((ctx, frame) => renderAnimatedMapFrame(ctx, config, frame), [config]);
  const invalid = config.waypoints.some(({ name, lat, lon }) =>
    !name.trim() || !Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180);
  const full = config.waypoints.length >= 32;
  return <Box sx={columns}>
    <Stack spacing={1.5}>
      <CanvasPreview active={active} label="Animated map preview" paint={paint} duration={Number(config.duration) || 0.5} />
      <Timing value={config} change={change} disabled={disabled} />
      <AddToTimeline disabled={disabled || invalid || !config.waypoints.length} onClick={() => add(paint, config.title.trim() || "Animated map", config)} />
    </Stack>
    <Stack spacing={1.5}>
      <Box sx={rows}>
        <Choice label="Map style" value={config.style} choices={CREATIVE_MAP_STYLES} onChange={style => change({ style, routeColor: "" })} disabled={disabled} />
        <ColorField label="Route color" value={config.routeColor || nativeRouteColors[config.style]} onChange={routeColor => change({ routeColor })} disabled={disabled} />
        <Numeric label="Line width" value={config.lineWidth} onChange={lineWidth => change({ lineWidth })} min={1} max={24} disabled={disabled} />
        <Numeric label="Zoom" value={config.zoom} onChange={zoom => change({ zoom })} min={0.5} max={4} step={0.1} disabled={disabled} />
      </Box>
      <TextField label="Title (optional)" size="small" value={config.title} onChange={event => change({ title: event.target.value })} disabled={disabled}
        slotProps={{ htmlInput: { maxLength: 140 } }} />
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: "wrap" }}>
        <Toggle label="Follow route" value={config.cameraFollow} onChange={cameraFollow => change({ cameraFollow })} disabled={disabled} />
        <Toggle label="Show distance" value={config.showDistance} onChange={showDistance => change({ showDistance })} disabled={disabled} />
      </Stack>
      <Typography variant="subtitle2">Waypoints</Typography>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
        <Choice label="City" value={city} choices={cityChoices} onChange={setCity} disabled={disabled || full} />
        <Button size="small" onClick={() => append(WORLD_CITIES.find(item => item.name === city))} disabled={disabled || full}>Add city</Button>
        <Button size="small" onClick={() => append({ name: "Custom stop", lat: 0, lon: 0 })} disabled={disabled || full}>Add custom</Button>
      </Stack>
      {invalid && <Alert severity="warning">Every waypoint needs a name and valid coordinates.</Alert>}
      {!config.waypoints.length && <Typography color="text.secondary" variant="body2">Add a city or custom stop to render a map.</Typography>}
      <Stack spacing={1}>
        {config.waypoints.map(({ id, name, lat, lon }, i) => <Box key={id} sx={{ border: 1, borderColor: "divider", borderRadius: 2, p: 1 }}>
          <Stack direction="row" spacing={0.5} sx={{ mb: 0.75, alignItems: "center", justifyContent: "space-between" }}>
            <Typography variant="caption">Stop {i + 1}</Typography>
            <Stack direction="row">
              {[
                ["Move up", <ArrowUpwardIcon fontSize="small" />, () => moveStop(i, -1), i === 0],
                ["Move down", <ArrowDownwardIcon fontSize="small" />, () => moveStop(i, 1), i === config.waypoints.length - 1],
                ["Remove", <DeleteIcon fontSize="small" />, () => updateStops(stops => stops.filter((_, index) => index !== i)), false],
              ].map(([label, icon, action, blocked]) => <Tooltip key={label} title={label}>
                <span><IconButton size="small" aria-label={`${label} stop ${i + 1}`} onClick={action} disabled={disabled || blocked}>{icon}</IconButton></span>
              </Tooltip>)}
            </Stack>
          </Stack>
          <Box sx={rows}>
            <TextField label="Name" size="small" value={name} onChange={event => changeStop(i, { name: event.target.value })}
              disabled={disabled} slotProps={{ htmlInput: { maxLength: 100 } }} />
            <Numeric label="Latitude" value={lat} onChange={lat => changeStop(i, { lat })} min={-90} max={90} step={0.01} disabled={disabled} />
            <Numeric label="Longitude" value={lon} onChange={lon => changeStop(i, { lon })} min={-180} max={180} step={0.01} disabled={disabled} />
          </Box>
        </Box>)}
      </Stack>
    </Stack>
  </Box>;
}

export function CreativeStudioDialog({ open, onClose, captureTimeline, captureModelRegistration }) {
  const [tab, setTab] = useState(0);
  const [progress, setProgress] = useState(null);
  const [report, setReport] = useState(null);
  const active = useRef(null);
  const notice = useCallback((severity, message) => setReport({ severity, message }), []);
  useEffect(() => {
    if (!open) active.current?.abort();
    return () => active.current?.abort();
  }, [open]);

  async function add(paint, name, timing) {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setReport(null);
    setProgress(0);
    try {
      const timeline = captureTimeline();
      const file = await encodeCreativeFrame({ paint, name, fps: timing.fps, duration: timing.duration, signal, onProgress: setProgress });
      await timeline.add(file, signal);
      notice("success", `Added ${file.name} at the captured playhead.`);
    } catch (error) {
      if (!signal.aborted) notice("error", error.message);
    } finally {
      active.current = null;
      setProgress(null);
    }
  }

  const busy = progress !== null;
  const close = () => {
    active.current?.abort();
    onClose();
  };
  const panels = [EffectsPanel, ModelsPanel, MapsPanel];
  return <ThemeProvider theme={theme}>
    <Dialog open={open} onClose={close} fullWidth maxWidth="xl" keepMounted aria-labelledby="creative-title"
      onKeyDown={event => event.stopPropagation()}>
      <DialogTitle id="creative-title">Creative Studio</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Tabs value={tab} variant="scrollable" allowScrollButtonsMobile aria-label="Creative Studio tools"
            onChange={(_event, index) => { setTab(index); setReport(null); }}>
            {["Custom Effects", "3D Models (.glb)", "Animated Maps"].map((label, i) =>
              <Tab key={label} id={`creative-tab-${i}`} aria-controls={`creative-panel-${i}`} disabled={busy} label={label} />)}
          </Tabs>
          {panels.map((Panel, i) => <Box key={i} id={`creative-panel-${i}`} role="tabpanel" aria-labelledby={`creative-tab-${i}`} hidden={tab !== i}>
            <Panel active={open && tab === i && !busy} disabled={busy} add={add} notice={notice} captureModelRegistration={captureModelRegistration} />
          </Box>)}
          {busy && <Stack spacing={0.75} role="status">
            <LinearProgress aria-label="Creative clip progress" variant={progress >= 1 ? "indeterminate" : "determinate"} value={Math.round(progress * 100)} />
            <Typography variant="body2">{progress >= 1 ? "Adding to timeline…" : `Encoding clip… ${Math.round(progress * 100)}%`}</Typography>
          </Stack>}
          {report && <Alert severity={report.severity} onClose={() => setReport(null)}>{report.message}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        {busy && <Button color="error" onClick={() => active.current?.abort()}>Cancel render</Button>}
        <Button onClick={close}>Close</Button>
      </DialogActions>
    </Dialog>
  </ThemeProvider>;
}

import { Alert, Box, Button, Card, CardContent, Chip, Divider, IconButton, Paper, Slider, Stack, Tooltip, Typography, useTheme } from "@mui/material";
import CheckCircleOutlinedIcon from "@mui/icons-material/CheckCircleOutlined";
import PauseRoundedIcon from "@mui/icons-material/PauseRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import { alpha } from "@mui/material/styles";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatJevRating, scoreSuggestion } from "./jev-score.js";
import { waveformSeekHandlers } from "./waveform.js";

export const clock = (time) => {
  const tenths = Math.floor(time * 10);
  const mins = String(Math.floor(tenths / 600)).padStart(2, "0");
  const secs = String(Math.floor(tenths / 10) % 60).padStart(2, "0");
  return `${mins}:${secs}.${tenths % 10}`;
};

export function Transport({ session, transport, onSeek, onCommand, root }) {
  const { duration, peaks, cuts, cutCount, playbackAvailable } = session;
  const { position, playing, previewWord } = transport;
  const theme = useTheme();
  const waveformPointer = useRef(null);
  const max = Math.max(duration, 0.001);
  const seekValue = Math.min(position, max);
  const playheadX = seekValue / max * peaks.length;
  const cutColor = theme.palette.success.main;
  const barColor = alpha(theme.palette.primary.main, 0.46);
  const bars = useMemo(() => {
    const merged = [];
    for (const cut of cuts.filter(Boolean).slice().sort((a, b) => a.start - b.start)) {
      const last = merged[merged.length - 1];
      if (last && cut.start <= last.end) last.end = Math.max(last.end, cut.end);
      else merged.push({ start: cut.start, end: cut.end });
    }
    let cursor = 0;
    return peaks.map((peak, i) => {
      const time = i / peaks.length * max;
      while (cursor < merged.length && merged[cursor].end <= time) cursor++;
      const cut = cursor < merged.length && merged[cursor].start <= time;
      const height = Math.max(2, Math.sqrt(peak) * 40);
      return <line key={i} x1={i + 0.5} x2={i + 0.5} y1={50 - height} y2={50 + height}
        stroke={cut ? cutColor : barColor} strokeWidth="2.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />;
    });
  }, [peaks, cuts, max, cutColor, barColor]);
  const empty = peaks.length === 0;
  return (
    <Card component="section" aria-label="Playback" ref={root} tabIndex={0}>
      <CardContent sx={{ px: { xs: 2, sm: 3 }, py: 2, "&:last-child": { pb: 2 } }}>
        <Stack direction="row" spacing={1.5} sx={{ mb: 1.5, alignItems: "center", flexWrap: "wrap" }}>
          <Tooltip title={playing ? "Pause (Space)" : "Play (Space)"}>
            <Box component="span">
              <IconButton disabled={!playbackAvailable} onClick={() => onCommand("play")}
                aria-label={playing ? "Pause" : "Play"}
                sx={{
                  bgcolor: "primary.main", color: "primary.contrastText",
                  "&:hover": { bgcolor: "primary.dark" },
                  "&.Mui-disabled": { bgcolor: "action.disabledBackground" },
                }}>
                {playing ? <PauseRoundedIcon /> : <PlayArrowRoundedIcon />}
              </IconButton>
            </Box>
          </Tooltip>
          <Typography sx={{ fontVariantNumeric: "tabular-nums", fontWeight: 500, letterSpacing: "-0.01em" }}>
            {clock(position)}
            <Typography component="span" color="text.secondary" sx={{ ml: 0.75 }}> / {clock(duration)}</Typography>
          </Typography>
          <Box sx={{ flexGrow: 1 }} />
          {previewWord !== null && <Chip size="small" variant="outlined" label="Word preview" color="primary" />}
          <Chip size="small" variant="outlined" label={`${cutCount} ${cutCount === 1 ? "cut" : "cuts"}`} />
        </Stack>
        <Paper variant="outlined" sx={{ bgcolor: "background.default", borderRadius: 2.5, borderColor: "divider", overflow: "hidden" }}>
          <Box component="svg" viewBox={`0 0 ${empty ? 100 : peaks.length} 100`} preserveAspectRatio="none" aria-hidden="true"
            sx={{ width: "100%", height: 76, display: "block", cursor: "ew-resize", touchAction: "pan-y" }}
            {...waveformSeekHandlers(waveformPointer, duration, onSeek)}>
            {empty ? <line x1="0" x2="100" y1="50" y2="50"
              stroke={barColor} strokeWidth="1" vectorEffect="non-scaling-stroke" /> : bars}
            {!empty && <line x1={playheadX} x2={playheadX} y1="0" y2="100"
              stroke={theme.palette.text.primary} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
          </Box>
        </Paper>
        <Slider size="small" aria-label="Seek audio" getAriaValueText={clock}
          value={seekValue} min={0} max={max} step={0.001} onChange={(_, value) => onSeek(value)}
          sx={{
            display: "block", width: "auto", mx: "1px", mt: 0.5, mb: -1,
            "& .MuiSlider-thumb": { transitionProperty: "box-shadow" },
            "& .MuiSlider-track": { transition: "none" },
          }} />
      </CardContent>
    </Card>
  );
}

function JevReview({ engine, request, revision, index, suggestion }) {
  const [state, setState] = useState({});
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);
  if (!request) return <Typography variant="body2" color="text.secondary">Sign in to use experimental Jev scoring.</Typography>;

  async function run() {
    const controller = new AbortController();
    pending.current = controller;
    setState({ busy: true });
    try {
      const result = await scoreSuggestion({ engine, request, revision, index, suggestion, signal: controller.signal });
      if (!controller.signal.aborted) setState({ result });
    } catch (error) {
      if (!controller.signal.aborted) setState({ error: String(error?.message || error) });
    }
  }

  const result = state.result;
  return <>
    <Button variant="outlined" onClick={() => void run()} disabled={state.busy}>
      {state.busy ? "Scoring…" : suggestion.takes ? "Score takes" : "Score cut join"}
    </Button>
    <Typography variant="caption" color="text.secondary">
      Experimental. Sends only these excerpts to the Jev scorer; does not apply edits.
    </Typography>
    {state.error && <Alert severity="error">{state.error}</Alert>}
    {result && <Stack spacing={0.5} aria-live="polite">
      {result.takes.map((rating, i) => <Typography key={i} variant="body2">
        Take {i + 1}: {formatJevRating(rating)}/5
      </Typography>)}
      {result.takes.length > 0 && <Typography variant="body2">
        {result.recommended ? `Jev recommends take ${result.recommended}.` : "Takes rated equally"}
        {result.recommended && result.recommended === suggestion.removedTake
          ? ` This cut would remove take ${result.recommended}; listen before applying it.`
          : null}
      </Typography>}
      {result.join !== null && <Typography variant="body2">Cut join: {formatJevRating(result.join)}/5</Typography>}
      {result.badCut && <Alert severity="warning">Possible bad cut. Listen to the join before applying.</Alert>}
    </Stack>}
  </>;
}

export function Suggestions({ session, focus, onCommand, mac, alreadyRemoved, scoreEngine, scoreRequest }) {
  const { suggestions } = session;
  const count = suggestions.filter((item) => item.decision === "pending").length;
  const current = suggestions[focus];
  return (
    <Stack component="aside" spacing={2}>
      <Card component="section" aria-labelledby="queue-title">
        <CardContent sx={{ p: 2.5 }}>
          <Stack direction="row" spacing={1} sx={{ justifyContent: "space-between", alignItems: "center" }}>
            <Typography id="queue-title" variant="overline" color="text.secondary">Suggestion queue</Typography>
            <Chip size="small" label={`${count} pending`} color="primary" variant="outlined" />
          </Stack>
          <Divider sx={{ my: 2 }} />
          {current ? (
            <Stack spacing={1.25}>
              <Typography variant="overline" color="text.secondary">Suggestion {focus + 1} of {suggestions.length}</Typography>
              <Typography variant="h2" sx={{ fontWeight: 400, letterSpacing: "-0.02em" }}>{current.label}</Typography>
              <Typography variant="body2" sx={{ fontVariantNumeric: "tabular-nums" }} color="text.secondary">
                {clock(current.cut.start)} – {clock(current.cut.end)}
              </Typography>
              <Typography variant="body2" color="text.secondary">{current.reason}</Typography>
              {current.warning && <Typography variant="body2" color="warning.main">{current.warning}</Typography>}
              {scoreEngine && session.source === "idle" && (current.takes || current.joinContext) &&
                <JevReview key={JSON.stringify([session.sourceRevision, focus, current.takes, current.joinContext, !!scoreRequest])}
                  engine={scoreEngine} request={scoreRequest} revision={session.sourceRevision} index={focus}
                  suggestion={current} />}
              <Button variant="contained" fullWidth disabled={alreadyRemoved || session.source !== "idle"}
                onClick={() => onCommand("apply")} sx={{ mt: 1 }}>{alreadyRemoved ? "Removed in editor" : "Apply cut"}</Button>
              <Button variant="outlined" fullWidth onClick={() => onCommand("skip")}
                sx={{ borderColor: "divider", color: "text.primary",
                  "&:hover": { borderColor: "text.secondary", bgcolor: "action.hover" } }}>Skip</Button>
            </Stack>
          ) : count > 0 ? (
            <Typography color="text.secondary">Pause over the transcript for a suggestion.</Typography>
          ) : (
            <Stack spacing={1}>
              <CheckCircleOutlinedIcon color="success" />
              <Typography variant="h2">Queue complete</Typography>
              <Typography variant="body2" color="text.secondary">Keep editing or switch to Preview to listen back.</Typography>
            </Stack>
          )}
        </CardContent>
      </Card>
      <Card component="section" aria-labelledby="keyboard-title">
        <CardContent sx={{ p: 2.5 }}>
          <Typography id="keyboard-title" variant="overline" color="text.secondary">Quick keys</Typography>
          <Stack spacing={1.1} sx={{ mt: 1.25 }}>
            {[
              [mac ? "⌘ + F" : "Ctrl + F", "Find and replace"],
              [mac ? "⌘ + Z" : "Ctrl + Z", "Undo"],
              [mac ? "⌘ + S" : "Ctrl + S", "Save edits"],
              [mac ? "⌘ + ." : "Ctrl + .", "Show code actions"],
            ].map(([key, label]) => (
              <Stack key={key} direction="row" spacing={1} sx={{ alignItems: "center", justifyContent: "space-between" }}>
                <Chip component="kbd" size="small" variant="outlined" label={key} />
                <Typography variant="body2" color="text.secondary">{label}</Typography>
              </Stack>
            ))}
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}

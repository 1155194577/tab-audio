import { Box, Button, Card, CardContent, Chip, Divider, IconButton, Paper, Slider, Stack, Tooltip, Typography, useTheme } from "@mui/material";
import CheckCircleOutlinedIcon from "@mui/icons-material/CheckCircleOutlined";
import PauseRoundedIcon from "@mui/icons-material/PauseRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import { alpha } from "@mui/material/styles";
import { useEffect, useMemo, useRef } from "react";
import { spokenLineIndex } from "./alignment.js";
import { wordHit, wordRect } from "./transcript-pointer.js";
import { waveformSeekHandlers } from "./waveform.js";

export const clock = (time) => {
  const tenths = Math.floor(time * 10);
  const mins = String(Math.floor(tenths / 600)).padStart(2, "0");
  const secs = String(Math.floor(tenths / 10) % 60).padStart(2, "0");
  return `${mins}:${secs}.${tenths % 10}`;
};

export function Transport({ session, transport, onSeek, onCommand }) {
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
    <Card component="section" aria-label="Playback">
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
          <Typography sx={{ fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
            {clock(position)}
            <Typography component="span" color="text.secondary" sx={{ ml: 0.75 }}> / {clock(duration)}</Typography>
          </Typography>
          <Box sx={{ flexGrow: 1 }} />
          {previewWord !== null && <Chip size="small" label="Word preview" color="primary" />}
          <Chip size="small" label={`${cutCount} ${cutCount === 1 ? "cut" : "cuts"}`} />
        </Stack>
        <Paper variant="outlined" sx={{ bgcolor: "background.default", borderRadius: 2, overflow: "hidden" }}>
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

export function Transcript({ session, transport, root, onPlaceWord, onDragState, alignment }) {
  const { words, removed, cutWords, selection, pendingWords } = session;
  const { caret, playingWord } = transport;
  const pointer = useRef(null);
  const visible = words.flatMap((_, index) => removed[index] ? [] : [index]);
  const caretIndex = caret && (visible.find((i) => i >= caret.index) ?? visible.at(-1));
  const caretAfter = caretIndex === caret?.index ? caret?.after : caretIndex < caret?.index;
  const revealIndex = playingWord ?? caretIndex;
  useEffect(() => {
    if (revealIndex == null || pointer.current) return;
    const region = root.current;
    const word = region?.querySelector(`[data-word="${revealIndex}"]`);
    if (!word) return;
    const view = region.getBoundingClientRect();
    const rect = wordRect(word);
    if (!rect) return;
    if (rect.top < view.top) region.scrollTop -= view.top - rect.top;
    else if (rect.bottom > view.bottom) region.scrollTop += rect.bottom - view.bottom;
  }, [revealIndex, root]);

  const groups = new Map();
  words.forEach((word, index) => {
    if (removed[index]) return;
    if (!groups.has(word.paragraph)) groups.set(word.paragraph, []);
    groups.get(word.paragraph).push([word, index]);
  });

  const hitWord = (el, x, y) => {
    const hit = wordHit(wordRect(el), x, y);
    return hit && { ...hit, index: Number(el.dataset.word) };
  };
  const atWord = (target, x, y) => {
    const el = target?.closest("[data-word]");
    if (!el || !root.current?.contains(el)) return null;
    return hitWord(el, x, y);
  };
  const wordRects = () => Array.from(root.current?.querySelectorAll("[data-word]") ?? []).flatMap((el) => {
    const rect = wordRect(el);
    return rect ? [{ index: Number(el.dataset.word), rect }] : [];
  });
  const pointerDown = (event) => {
    const word = atWord(event.target, event.clientX, event.clientY);
    if (!word || event.button !== 0 || pointer.current) return;
    const touch = event.pointerType === "touch";
    pointer.current = { ...word, id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, extend: event.shiftKey, touch,
      rects: wordRects(), scrollTop: root.current?.scrollTop ?? 0 };
    if (touch) return;
    event.preventDefault();
    root.current.focus({ preventScroll: true });
    root.current.setPointerCapture(event.pointerId);
    onDragState(true);
  };
  const pointerMove = (event) => {
    const start = pointer.current;
    if (!start || start.id !== event.pointerId) return;
    if (!start.moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < (start.touch ? 8 : 4)) return;
    if (start.touch) {
      start.moved = true;
      return;
    }
    const { clientX, clientY } = event;
    let word = atWord(document.elementFromPoint(clientX, clientY), clientX, clientY);
    if (!word) {
      if (start.scrollTop !== root.current.scrollTop) {
        start.rects = wordRects();
        start.scrollTop = root.current.scrollTop;
      }
      for (const { index, rect } of start.rects) {
        const hit = wordHit(rect, clientX, clientY);
        if (hit && (!word || hit.distance < word.distance)) word = { ...hit, index };
      }
    }
    if (!word) return;
    if (!start.moved) onPlaceWord(start.index, start.after, start.extend, false);
    start.moved = true;
    if (word.index !== start.lastIndex || word.after !== start.lastAfter) {
      onPlaceWord(word.index, word.after, true, false);
      start.lastIndex = word.index;
      start.lastAfter = word.after;
    }
  };
  const endPointer = (event, click = false) => {
    const start = pointer.current;
    if (!start || start.id !== event.pointerId) return;
    pointer.current = null;
    if (!start.touch) onDragState(false);
    if (click && !start.moved) {
      if (start.touch) root.current.focus({ preventScroll: true });
      onPlaceWord(start.index, start.after, start.extend, true);
    }
  };

  return (
    <Card component="section" aria-labelledby="transcript-title" sx={{ minWidth: 0 }}>
      <CardContent sx={{ px: { xs: 2, sm: 3 }, pt: 2.5 }}>
        <Typography id="transcript-title" variant="h2">Transcript</Typography>
        {alignment}
        {visible.length > 0 && <Typography variant="body2" color="text.secondary" sx={{ mt: 1, mb: 2 }}>
          Press Space to play, or click a word or use the arrow keys to hear it.
        </Typography>}
        {pendingWords.some(Boolean) && <Typography variant="body2" color="warning.main" sx={{ mb: 1 }}>
          Underlined words are pending audio infill and play as silence.
        </Typography>}
        <Divider sx={{ mt: visible.length === 0 ? 2 : 0 }} />
        <Box ref={root} tabIndex={0} aria-label="Transcript preview" role="group"
          onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={(event) => endPointer(event, true)}
          onPointerCancel={endPointer} onLostPointerCapture={endPointer}
          sx={{
            minHeight: { xs: 120, sm: 220 }, maxHeight: { xs: 420, lg: 430 }, overflow: "auto",
            py: 1.5, px: 0.5, userSelect: "none", borderRadius: 1,
            "&:focus": { outline: "none" },
            "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
          }}>
          {words.length === 0 && (session.hasTranscript || session.source !== "idle" || !alignment) && <Typography color="text.secondary">
            {session.hasTranscript ? "All transcript words have been cut." : "No transcript for this audio."}
          </Typography>}
          {words.length > 0 && visible.length === 0 && <Typography color="text.secondary">All transcript words have been cut.</Typography>}
          {[...groups].map(([paragraph, entries]) => (
            <Typography key={paragraph} component="p" sx={{ fontSize: { xs: 17, sm: 20 }, lineHeight: 1.9, my: 1 }}>
              {entries.map(([word, index]) => {
                const selected = selection && selection.start <= index && index < selection.end;
                const marker = !selection && caretIndex === index;
                const spoken = playingWord === index;
                const pending = pendingWords[index];
                const cut = cutWords[index];
                const lines = word.text.split("\n");
                const multiline = lines.length > 1;
                const line = multiline ? spokenLineIndex(lines) : 0;
                return (
                  <Box component="span" key={index} sx={{ whiteSpace: "normal" }}>
                    <Box component="span" data-word={index} aria-current={spoken ? "true" : undefined}
                      title={pending ? "Pending audio infill" : undefined}
                      data-caret={marker ? (caretAfter ? "after" : "before") : undefined} sx={(theme) => ({
                      position: "relative", display: multiline ? "inline" : "inline-block",
                      whiteSpace: "pre-line", cursor: "text", px: 0.2,
                      borderRadius: 0.25,
                      color: spoken ? "success.contrastText" : pending ? "warning.main" : cut ? "text.secondary" : "text.primary",
                      bgcolor: spoken ? "success.main" : selected ? alpha(theme.palette.primary.main, 0.28) : "transparent",
                      opacity: cut && !spoken ? 0.62 : 1,
                      textDecoration: pending ? "underline dotted" : cut ? "line-through" : "none",
                      "&:hover": { bgcolor: spoken ? "success.main" : alpha(theme.palette.primary.main, 0.18) },
                      ...(marker && { [multiline ? "& [data-word-line]::after" : "&::after"]: {
                        content: '""', position: "absolute", top: "18%", bottom: "18%",
                        [caretAfter ? "right" : "left"]: -1, width: "2px", bgcolor: "primary.main",
                      } }),
                    })}>{multiline ? <>
                      {line > 0 && lines.slice(0, line).join("\n") + "\n"}
                      <span data-word-line="" style={{ position: "relative" }}>{lines[line]}</span>
                      {line + 1 < lines.length && "\n" + lines.slice(line + 1).join("\n")}
                    </> : word.text}</Box>{" "}
                  </Box>
                );
              })}
            </Typography>
          ))}
        </Box>
      </CardContent>
    </Card>
  );
}

export function Suggestions({ session, focus, onCommand, mac, alreadyRemoved }) {
  const { suggestions } = session;
  const count = suggestions.filter((item) => item.decision === "pending").length;
  const current = suggestions[focus];
  return (
    <Stack component="aside" spacing={2}>
      <Card component="section" aria-labelledby="queue-title">
        <CardContent sx={{ p: 2.5 }}>
          <Stack direction="row" spacing={1} sx={{ justifyContent: "space-between", alignItems: "center" }}>
            <Typography id="queue-title" variant="overline" color="primary.main">Suggestion queue</Typography>
            <Chip size="small" label={`${count} pending`} color="primary" variant="outlined" />
          </Stack>
          <Divider sx={{ my: 2 }} />
          {current ? (
            <Stack spacing={1.25}>
              <Typography variant="overline" color="text.secondary">Suggestion {focus + 1} of {suggestions.length}</Typography>
              <Typography variant="h2" color="primary.main">{current.label}</Typography>
              <Typography variant="body2" sx={{ fontVariantNumeric: "tabular-nums" }} color="text.secondary">
                {clock(current.cut.start)} – {clock(current.cut.end)}
              </Typography>
              <Typography variant="body2" color="text.secondary">{current.reason}</Typography>
              {current.warning && <Typography variant="body2" color="warning.main">{current.warning}</Typography>}
              <Button variant="contained" fullWidth disabled={alreadyRemoved || session.source !== "idle"}
                onClick={() => onCommand("apply")} sx={{ mt: 1 }}>{alreadyRemoved ? "Removed in editor" : "Apply cut"}</Button>
              <Button variant="outlined" fullWidth onClick={() => onCommand("skip")}>Skip</Button>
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

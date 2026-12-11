import { Box, Button, Card, CardContent, Chip, Divider, IconButton, Paper, Slider, Stack, TextField, Tooltip, Typography, useTheme } from "@mui/material";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import CheckCircleOutlinedIcon from "@mui/icons-material/CheckCircleOutlined";
import PauseRoundedIcon from "@mui/icons-material/PauseRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import RedoRoundedIcon from "@mui/icons-material/RedoRounded";
import UndoRoundedIcon from "@mui/icons-material/UndoRounded";
import { alpha } from "@mui/material/styles";
import { useEffect, useLayoutEffect, useRef } from "react";

export const clock = (time) => {
  const tenths = Math.floor(time * 10);
  const mins = String(Math.floor(tenths / 600)).padStart(2, "0");
  const secs = String(Math.floor(tenths / 10) % 60).padStart(2, "0");
  return `${mins}:${secs}.${tenths % 10}`;
};

const includesTime = (cut, time) => cut && cut.start <= time && time < cut.end;
const overlapsWord = (cut, word) => cut && cut.start < word.end && word.start < cut.end;

export function Transport({ session, transport, onSeek, onCommand }) {
  const { duration, peaks, suggestions, focus, cuts, waveformCuts, playbackAvailable } = session;
  const { position, playing, previewWord } = transport;
  const theme = useTheme();
  const current = suggestions[focus]?.timelineCuts ?? [];
  const max = Math.max(duration, 0.001);
  const bars = peaks.map((peak, i) => {
    const time = i / peaks.length * max;
    const height = Math.max(2, Math.sqrt(peak) * 40);
    const color = waveformCuts.some((c) => includesTime(c, time)) ? theme.palette.success.main
      : current.some((c) => includesTime(c, time)) ? theme.palette.primary.main
        : alpha(theme.palette.primary.main, 0.46);
    return <line key={i} x1={i + 0.5} x2={i + 0.5} y1={50 - height} y2={50 + height}
      stroke={color} strokeWidth="2.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />;
  });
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
          <Chip size="small" label="Crossfade" color="success" variant="outlined" />
          <Chip size="small" label={`${cuts.length} ${cuts.length === 1 ? "cut" : "cuts"}`} />
        </Stack>
        <Paper variant="outlined" sx={{ bgcolor: "background.default", borderRadius: 2, overflow: "hidden" }}>
          <Box component="svg" viewBox={`0 0 ${peaks.length} 100`} preserveAspectRatio="none" aria-hidden="true"
            sx={{ width: "100%", height: 76, display: "block", cursor: "crosshair" }}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              onSeek((event.clientX - rect.left) / rect.width * duration);
            }}>
            {bars}
            <line x1={position / max * peaks.length} x2={position / max * peaks.length} y1="0" y2="100"
              stroke={theme.palette.text.primary} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
          </Box>
        </Paper>
        <Slider size="small" aria-label="Seek audio" getAriaValueText={clock}
          value={Math.min(position, max)} min={0} max={max} step={0.001}
          onChange={(_, value) => onSeek(value)} sx={{ display: "block", mt: 0.5, mb: -1 }} />
      </CardContent>
    </Card>
  );
}

export function Transcript({ session, transport, root, onPlaceWord, onDragState, onFocusSuggestion, onCommand, onAgent, onType, onDecideTyping }) {
  const { words, removed, cutWords, pendingWords, draft, typingReview, selection, suggestions, focus, canEditTranscript } = session;
  const { auditioning, caret, playingWord, position } = transport;
  const pointer = useRef(null);
  const typingInput = useRef(null);
  const composing = useRef(false);
  useLayoutEffect(() => {
    if (!draft && document.activeElement === root.current) {
      typingInput.current?.focus({ preventScroll: true });
    }
  }, [draft, root]);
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
    const rect = word.getBoundingClientRect();
    if (rect.top < view.top) region.scrollTop -= view.top - rect.top;
    else if (rect.bottom > view.bottom) region.scrollTop += rect.bottom - view.bottom;
  }, [revealIndex, root]);
  const draftAfter = draft?.range.start === draft?.range.end && draft?.trailing;
  const draftIndex = draft && (draftAfter
    ? visible.findLast((i) => i < draft.range.start)
    : visible.find((i) => i >= draft.range.start));
  const draftField = draft && <Box component="span" sx={{ display: "inline-flex", verticalAlign: "middle", mx: 0.5 }}>
    <TextField autoFocus size="small" value={draft.text} onChange={(event) => onType(event.target.value)}
      placeholder="Delete selected words" slotProps={{ htmlInput: { "aria-label": "Transcript edit" } }} />
  </Box>;

  const gapTags = new Map();
  suggestions.forEach((item, index) => {
    const before = item.gapAfter;
    if (before != null && (item.decision === "pending" || item.decision === "accepted")) {
      gapTags.set(before, [...(gapTags.get(before) ?? []), [item, index]]);
    }
  });
  const groups = new Map();
  words.forEach((word, index) => {
    if (removed[index] && !gapTags.has(index)) return;
    if (!groups.has(word.paragraph)) groups.set(word.paragraph, []);
    groups.get(word.paragraph).push([word, index]);
  });

  const atWord = (target, x) => {
    const el = target?.closest("[data-word]");
    if (!el || !root.current?.contains(el)) return null;
    const rect = el.getBoundingClientRect();
    return { index: Number(el.dataset.word), after: x > (rect.left + rect.right) / 2 };
  };
  const focusTranscript = () => (typingInput.current ?? root.current).focus({ preventScroll: true });
  const pointerDown = (event) => {
    if (draft) return;
    const word = atWord(event.target, event.clientX);
    if (!word || event.button !== 0 || pointer.current) return;
    const touch = event.pointerType === "touch";
    pointer.current = { ...word, id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, extend: event.shiftKey, touch };
    if (touch) return;
    event.preventDefault();
    focusTranscript();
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
    let word = atWord(document.elementFromPoint(clientX, clientY), clientX);
    if (!word) {
      let closest;
      let distance = Infinity;
      for (const el of root.current.querySelectorAll("[data-word]")) {
        const rect = el.getBoundingClientRect();
        const d = Math.hypot(Math.max(rect.left - clientX, 0, clientX - rect.right),
          Math.max(rect.top - clientY, 0, clientY - rect.bottom));
        if (d < distance) {
          closest = el;
          distance = d;
        }
      }
      word = atWord(closest, clientX);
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
      if (start.touch) focusTranscript();
      onPlaceWord(start.index, start.after, start.extend, true);
    }
  };

  return (
    <Card component="section" aria-labelledby="transcript-title" sx={{ minWidth: 0 }}>
      <CardContent sx={{ px: { xs: 2, sm: 3 }, pt: 2.5 }}>
        <Stack direction="row" spacing={1} sx={{ justifyContent: "space-between", alignItems: "center" }}>
          <Typography id="transcript-title" variant="h2">Transcript</Typography>
          <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
            <Tooltip title="Undo"><IconButton size="small" aria-label="Undo" onClick={() => onCommand("undo")}><UndoRoundedIcon /></IconButton></Tooltip>
            <Tooltip title="Redo"><Box component="span"><IconButton size="small" aria-label="Redo" disabled={!!draft}
              onClick={() => onCommand("redo")}><RedoRoundedIcon /></IconButton></Box></Tooltip>
            {canEditTranscript && <Button size="small" disabled={!!draft} onClick={() => onType("")}>Edit text</Button>}
            <Button size="small" variant="outlined" startIcon={<AutoAwesomeIcon />} onClick={onAgent}>Ask agent</Button>
          </Stack>
        </Stack>
        {visible.length > 0 && <Typography variant="body2" color="text.secondary" sx={{ mt: 1, mb: 2 }}>
          Click a word to play it. Type or paste to edit, or press Delete to propose a cut.
        </Typography>}
        {(draft || typingReview) && <Stack direction="row" spacing={1} sx={{ alignItems: "center", mb: 1 }}>
          <Button size="small" variant="contained" onClick={() => onDecideTyping("applyTyping")}>Apply edit · Tab</Button>
          <Button size="small" onClick={() => onDecideTyping("skipTyping")}>Skip edit · Esc</Button>
        </Stack>}
        <Divider sx={{ mt: visible.length === 0 ? 2 : 0 }} />
        <Box ref={root} tabIndex={0} aria-label="Transcript editor" role="group"
          onFocus={(event) => {
            if (event.target === event.currentTarget && !event.currentTarget.contains(event.relatedTarget)) {
              typingInput.current?.focus({ preventScroll: true });
            }
          }}
          onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={(event) => endPointer(event, true)}
          onPointerCancel={endPointer} onLostPointerCapture={endPointer}
          sx={{
            minHeight: { xs: 120, sm: 220 }, maxHeight: { xs: 420, lg: 430 }, overflow: "auto",
            py: 1.5, px: 0.5, userSelect: "none", borderRadius: 1,
            "&:focus": { outline: "none" },
            "&:focus-visible, &:has([data-transcript-input]:focus-visible)": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
          }}>
          {canEditTranscript && !draft && <TextField inputRef={typingInput} tabIndex={-1}
            slotProps={{ htmlInput: { tabIndex: -1, "aria-label": "Type into transcript", "data-transcript-input": "" } }}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={(event) => {
              composing.current = false;
              event.target.value = "";
              if (event.data.trim()) onType(event.data);
            }}
            onChange={(event) => {
              if (composing.current || event.nativeEvent.isComposing) return;
              const text = event.target.value;
              event.target.value = "";
              if (text.trim()) onType(text);
            }}
            sx={{ position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden", pointerEvents: "none" }} />}
          {!canEditTranscript && <Typography color="text.secondary">No transcript for this audio.</Typography>}
          {canEditTranscript && visible.length === 0 && <Typography color="text.secondary">All transcript words have been cut.</Typography>}
          {[...groups].map(([paragraph, entries]) => (
            <Typography key={paragraph} component="p" sx={{ fontSize: { xs: 17, sm: 20 }, lineHeight: 1.9, my: 1 }}>
              {entries.map(([word, index]) => {
                const selected = selection && selection.start <= index && index < selection.end;
                const marker = !draft && !selection && caretIndex === index;
                const spoken = playingWord === index;
                const overlaps = (item) => item.timelineCuts.some((cut) => overlapsWord(cut, word));
                const focused = focus != null && overlaps(suggestions[focus]);
                const ghost = focused || suggestions.some((item) => item.decision === "pending" && overlaps(item));
                const cut = cutWords[index];
                const infill = pendingWords[index];
                const replacing = draft && draft.range.start <= index && index < draft.range.end;
                const decoration = [
                  (cut || ghost || replacing) && "line-through",
                  (infill || (auditioning && includesTime(word, position))) && "underline",
                ].filter(Boolean).join(" ") || "none";
                return (
                  <Box component="span" key={index} sx={{ whiteSpace: "normal" }}>
                    {draftIndex === index && !draftAfter && draftField}
                    {!removed[index] && <><Box component="span" data-word={index} aria-current={spoken ? "true" : undefined}
                      title={infill ? "Pending infill · omitted from WAV export" : undefined}
                      data-caret={marker ? (caretAfter ? "after" : "before") : undefined} sx={(theme) => ({
                      position: "relative", display: "inline-block", cursor: "text", px: 0.2,
                      borderRadius: 0.25,
                      color: spoken ? "success.contrastText" : cut ? "text.secondary" : ghost ? "primary.main" : "text.primary",
                      bgcolor: spoken ? "success.main" : selected || focused ? alpha(theme.palette.primary.main, selected ? 0.28 : 0.16) : "transparent",
                      opacity: cut && !spoken ? 0.62 : 1,
                      textDecoration: decoration,
                      ...(infill && { textDecorationColor: theme.palette.warning.main }),
                      "&:hover": { bgcolor: spoken ? "success.main" : alpha(theme.palette.primary.main, 0.18) },
                      ...(marker && { "&::after": {
                        content: '""', position: "absolute", top: "18%", bottom: "18%",
                        [caretAfter ? "right" : "left"]: -1, width: "2px", bgcolor: "primary.main",
                      } }),
                    })}>{word.text}</Box>{" "}</>}
                    {draftIndex === index && draftAfter && draftField}
                    {(gapTags.get(index) ?? []).map(([item, id]) => (
                      <Chip key={id} size="small" component={item.decision === "pending" ? "button" : "span"}
                        onClick={item.decision === "pending" ? () => {
                          focusTranscript();
                          onFocusSuggestion(id);
                        } : undefined}
                        label={`${item.kind} ${(item.cut.end - item.cut.start).toFixed(1)}s`}
                        color={item.decision === "accepted" ? "success" : "primary"}
                        variant={id === focus ? "filled" : "outlined"} sx={{ mr: 0.5, verticalAlign: "middle" }} />
                    ))}
                  </Box>
                );
              })}
            </Typography>
          ))}
          {draftIndex == null && draftField}
        </Box>
      </CardContent>
    </Card>
  );
}

export function Suggestions({ session, onCommand, mac }) {
  const { suggestions, focus } = session;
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
              <Button variant="contained" fullWidth onClick={() => onCommand("apply")} sx={{ mt: 1 }}>Apply &amp; next · Tab</Button>
              <Button variant="outlined" fullWidth onClick={() => onCommand("skip")}>Skip · Esc</Button>
              <Button variant="text" fullWidth onClick={() => onCommand("previous")}>Previous · Shift + Tab</Button>
            </Stack>
          ) : (
            <Stack spacing={1}>
              <CheckCircleOutlinedIcon color="success" />
              <Typography variant="h2">Queue complete</Typography>
              <Typography variant="body2" color="text.secondary">Listen back, make a manual cut, or export your edited take.</Typography>
            </Stack>
          )}
        </CardContent>
      </Card>
      <Card component="section" aria-labelledby="keyboard-title">
        <CardContent sx={{ p: 2.5 }}>
          <Typography id="keyboard-title" variant="overline" color="text.secondary">Quick keys</Typography>
          <Stack spacing={1.1} sx={{ mt: 1.25 }}>
            {[
              ["Space", "Play / pause"], ["Shift + arrows", "Select words"],
              ["Delete", "Propose a cut"], [mac ? "⌘ + Z" : "Ctrl + Z", "Undo"],
              [mac ? "⌘ + S" : "Ctrl + S", "Save edits"],
              [mac ? "⌘ + I" : "Ctrl + I", "Ask agent"], ["F6", "Focus app controls"],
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

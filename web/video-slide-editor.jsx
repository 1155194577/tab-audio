import { Box, Button, Dialog, MenuItem, Stack, TextField, Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { maxSlides, maxVideoBulletLength, maxVideoBullets, videoSlideLayouts } from "../worker/video-draft.js";
import { paintVideoSlide, videoFonts, videoHeight, videoTimeline, videoWidth } from "./video-media.js";
import { clampVideoSlideIndex, editVideoBullets, insertVideoSlide, moveVideoSlide } from "./video-slides.js";

const stamp = time => `${Number(time).toFixed(2)} s`;
const numeric = value => value === "" ? "" : Number(value);

function SlideBullets({ bullets, disabled, onChange }) {
  const [rejected, setRejected] = useState(false);
  return <TextField label="Bullets (one per line)" multiline minRows={2} value={bullets.join("\n")} disabled={disabled}
    helperText={`${rejected ? "Change not applied. " : ""}Up to ${maxVideoBullets} bullets of ${maxVideoBulletLength} characters each.`}
    onChange={event => {
      const next = editVideoBullets(event.target.value);
      setRejected(next === null);
      if (next) onChange(next);
    }} />;
}

function SlideCanvas({ slide, index, total, presenting = false }) {
  const canvas = useRef(null);
  useEffect(() => {
    let live = true;
    const draw = () => { if (live) paintVideoSlide(canvas.current, slide, index, total); };
    draw();
    videoFonts([slide], []).then(draw);
    return () => { live = false; };
  }, [slide, index, total]);
  return <Box component="canvas" ref={canvas} width={videoWidth} height={videoHeight}
    role="img" aria-label={`Slide ${index + 1} of ${total}: ${slide.title}`}
    sx={{ display: "block", width: "100%", height: "auto", borderRadius: presenting ? 0 : 2,
      ...(presenting && { maxWidth: "calc((100dvh - 88px) * 16 / 9)" }) }} />;
}

export function VideoSlideEditor({ slides, words, duration, disabled, changeSlide, replaceSlides }) {
  const [selected, setSelected] = useState(0);
  const [presentationIndex, setPresenting] = useState(null);
  const presenting = presentationIndex === null ? null : clampVideoSlideIndex(presentationIndex, slides.length);
  const index = clampVideoSlideIndex(selected, slides.length);
  const slide = slides[index];
  const { start, end } = videoTimeline([slide], words, duration)[0];
  const insertion = insertVideoSlide(slides, words, index);
  const update = patch => changeSlide(index, patch);
  const present = offset => setPresenting(current => current === null ? null :
    clampVideoSlideIndex(clampVideoSlideIndex(current, slides.length) + offset, slides.length));
  function wordLabel(id) {
    const word = words.find(item => item.id === id);
    return word ? `${word.text} · ${stamp(word.start)}` : "";
  }
  function move(to) {
    replaceSlides(moveVideoSlide(slides, index, to), "move slide");
    setSelected(to);
  }
  const addHint = slides.length >= maxSlides ? `A deck can have up to ${maxSlides} slides.` :
    !words.length ? "No speech was detected, so this recording has one untimed slide." :
      !insertion ? "Select a slide with at least two words or a free word range after it to add a slide." : "";
  return <>
    <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center">
      <TextField select size="small" label="Slide" value={index} onChange={event => setSelected(Number(event.target.value))}
        sx={{ minWidth: 160, maxWidth: "min(100%, 360px)" }}>
        {slides.map(({ title }, i) => <MenuItem key={i} value={i}>{i + 1}. {title || "Untitled"}</MenuItem>)}
      </TextField>
      <Button variant="outlined" onClick={() => setPresenting(index)}>Present</Button>
      <Button disabled={disabled || index === 0} onClick={() => move(index - 1)}>Move earlier</Button>
      <Button disabled={disabled || index === slides.length - 1} onClick={() => move(index + 1)}>Move later</Button>
      <Button disabled={disabled || !insertion} onClick={() => {
        replaceSlides(insertion, "add slide"); setSelected(index + 1);
      }}>Add slide</Button>
      <Button color="error" disabled={disabled || slides.length === 1} onClick={() => {
        replaceSlides(slides.filter((_, i) => i !== index), "delete slide");
        setSelected(Math.min(index, slides.length - 2));
      }}>Delete slide</Button>
    </Stack>
    <Typography color="text.secondary" variant="body2">
      Moving slides swaps their content between time slots. Adding a slide uses free words or splits the selected slide’s range.
      {addHint && ` ${addHint}`}
    </Typography>
    <Stack direction={{ xs: "column", md: "row" }} gap={2} alignItems="flex-start">
      <Box sx={{ width: { xs: "100%", md: "55%" }, minWidth: 0, position: { md: "sticky" }, top: 16 }}>
        <SlideCanvas slide={slide} index={index} total={slides.length} />
        <Typography color="text.secondary" variant="caption">Live slide preview · {stamp(start)} – {stamp(end)}</Typography>
      </Box>
      <Stack gap={1.25} sx={{ width: { xs: "100%", md: "45%" }, minWidth: 0 }}>
        <TextField select label="Layout" value={slide.layout ?? "bullets"} disabled={disabled}
          onChange={event => update({ layout: event.target.value })}>
          {Object.entries(videoSlideLayouts).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
        </TextField>
        <TextField label={slide.layout === "quote" ? "Quote" : "Slide title"} value={slide.title} disabled={disabled}
          onChange={event => update({ title: event.target.value })} />
        {slide.layout !== "title" && slide.layout !== "quote" &&
          <SlideBullets key={index} bullets={slide.bullets} disabled={disabled} onChange={bullets => update({ bullets })} />}
        <TextField label="Speaker notes" multiline minRows={2} value={slide.notes} disabled={disabled}
          onChange={event => update({ notes: event.target.value })} />
        <Stack direction={{ xs: "column", sm: "row" }} gap={1}>
          <TextField label="First word ID" type="number" value={slide.firstWord} helperText={wordLabel(slide.firstWord)} fullWidth
            disabled={disabled || !words.length} onChange={event => update({ firstWord: numeric(event.target.value) })} />
          <TextField label="Last word ID" type="number" value={slide.lastWord} helperText={wordLabel(slide.lastWord)} fullWidth
            disabled={disabled || !words.length} onChange={event => update({ lastWord: numeric(event.target.value) })} />
        </Stack>
      </Stack>
    </Stack>
    <Dialog fullScreen open={presenting !== null} onClose={() => setPresenting(null)}
      onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        present(event.key === "ArrowRight" ? 1 : -1);
      }} slotProps={{ paper: { "aria-label": "Present slides", sx: { bgcolor: "#101c31", color: "white" } } }}>
      {presenting !== null && <>
        <Stack direction="row" alignItems="center" justifyContent="center" gap={1} sx={{ p: 1 }}>
          <Button color="inherit" disabled={presenting === 0} onClick={() => present(-1)}>Previous</Button>
          <Typography>{presenting + 1} / {slides.length}</Typography>
          <Button color="inherit" disabled={presenting === slides.length - 1} onClick={() => present(1)}>Next</Button>
          <Button color="inherit" autoFocus onClick={() => setPresenting(null)}>Exit presentation</Button>
        </Stack>
        <Box sx={{ flex: 1, minHeight: 0, display: "grid", placeItems: "center" }}>
          <SlideCanvas slide={slides[presenting]} index={presenting} total={slides.length} presenting />
        </Box>
      </>}
    </Dialog>
  </>;
}

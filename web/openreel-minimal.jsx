import React, { useRef } from "react";
import { Box, Button, IconButton, InputBase, Slider } from "@mui/material";

const buttonStyle = { color: "inherit", textTransform: "none", fontSize: 12, minWidth: 0, px: 1.5, borderRadius: 2 };

/** Small MUI controls; editing and playback remain owned by OpenReel. */
export function MinimalHeader({ name, onNameChange, onNameCommit, onNameKeyDown, onExport, exportLabel, exportTitle, exportDisabled, exportError, onShare, onStudio, workspaceControl, accountControl }) {
  return <Box className="minimal-topbar" sx={{ display: "flex", alignItems: "center", gap: 1, width: "100%", px: 2, minHeight: 48, color: "var(--fg)", bgcolor: "var(--bg-1)" }}>
    <InputBase value={name} onChange={event => onNameChange(event.target.value)} onBlur={onNameCommit} onKeyDown={onNameKeyDown}
      inputProps={{ "aria-label": "Project name" }} sx={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, color: "inherit" }}/>
    <Button sx={buttonStyle} onClick={onExport} title={exportTitle} aria-label={exportTitle} disabled={exportDisabled}>{exportLabel}</Button>
    <Button sx={buttonStyle} onClick={onShare}>Share</Button>
    <Button sx={{ ...buttonStyle, border: "1px solid var(--border)" }} onClick={onStudio} aria-label="Switch to Studio">Studio</Button>
    {workspaceControl}
    {accountControl}
    {exportError && <Box role="alert" sx={{ position: "absolute", top: "100%", right: 8, zIndex: 50, maxWidth: "min(400px, 90vw)", p: 1.5, fontSize: 12, color: "var(--fg)", bgcolor: "var(--bg-1)", border: "1px solid var(--border)", borderRadius: 1 }}>{exportError}</Box>}
  </Box>;
}

export function MinimalAttach({ onFiles, disabled }) {
  const input = useRef(null);
  return <>
    <input ref={input} type="file" multiple accept="video/*,audio/*,image/*" hidden aria-label="Import media files"
      onChange={event => { onFiles(Array.from(event.target.files || [])); event.target.value = ""; }}/>
    <IconButton aria-label="Attach media" title="Attach video, audio or images" size="small" disabled={disabled}
      onClick={() => input.current?.click()} sx={{ color: "inherit", width: 30, height: 30 }}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m8 12 7-7a4 4 0 0 1 6 6L10 22a6 6 0 0 1-8-8L13 3m-8 14 10-10" transform="translate(1 -1) scale(.9)"/></svg>
    </IconButton>
  </>;
}

export function MinimalTransport({ position, duration, playing, disabled, onToggle, onSeek }) {
  return <Box className="minimal-transport" sx={{ display: "flex", alignItems: "center", gap: 2, px: 2, py: 1 }}>
    <IconButton aria-label={playing ? "Pause" : "Play"} onClick={onToggle} disabled={disabled || duration <= 0} sx={{ color: "white", width: 36, height: 36 }}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">{playing ? <path d="M6 4h4v16H6zm8 0h4v16h-4z"/> : <path d="m7 4 14 8-14 8z"/>}</svg>
    </IconButton>
    <Slider aria-label="Video position" min={0} max={duration || 1} step={0.01} value={Math.min(position, duration || 1)}
      disabled={disabled || duration <= 0} onChange={(_, value) => onSeek(value)}
      sx={{ color: "white", height: 2, "& .MuiSlider-thumb": { width: 9, height: 9 }, "& .MuiSlider-rail": { opacity: .3 } }}/>
  </Box>;
}

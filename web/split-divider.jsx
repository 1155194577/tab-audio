import { Box, IconButton, Stack, Tooltip } from "@mui/material";
import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import { useRef } from "react";
import { maxSplit, minSplit, splitResizeHandlers } from "./split-resize.js";

export function SplitDivider({ grid, ratio, onResize, onJumpToPreview, onJumpToEditor }) {
  const separator = useRef(null);
  const pointer = useRef(null);
  const trackWidth = () => {
    const { columnGap } = getComputedStyle(grid.current);
    return grid.current.clientWidth - separator.current.offsetWidth - 2 * Number.parseFloat(columnGap);
  };
  return (
    <Box sx={{ position: "relative", alignSelf: { xs: "center", md: "stretch" }, width: { md: 40 } }}>
      <Box
        ref={separator} role="separator" tabIndex={0} aria-label="Resize transcript editor"
        aria-controls="transcript-editor" aria-orientation="vertical"
        aria-valuemin={minSplit} aria-valuemax={maxSplit} aria-valuenow={ratio}
        {...splitResizeHandlers(pointer, ratio, trackWidth, onResize)}
        sx={{
          display: { xs: "none", md: "grid" }, position: "absolute", inset: 0, placeItems: "center",
          cursor: "col-resize", touchAction: "none", userSelect: "none", borderRadius: 9999,
          "&::before": {
            content: '""', position: "absolute", insetBlock: 0, width: 2,
            bgcolor: "divider", borderRadius: 9999,
          },
          "&:hover::before, &:active::before, &:focus-visible::before": { bgcolor: "primary.main" },
          "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: -2 },
        }}
      >
        <Box aria-hidden="true" sx={{
          zIndex: 1, width: 16, height: 30, bgcolor: "background.paper", border: 1,
          borderColor: "divider", borderRadius: 9999, display: "grid", placeItems: "center",
          "&::before": { content: '""', width: 6, height: 12, borderInline: "1px solid", borderColor: "text.secondary" },
        }} />
      </Box>
      <Stack direction={{ xs: "row", md: "column" }} sx={{
        position: "relative", justifyContent: "center", mt: { md: 2 },
        bgcolor: { md: "background.paper" }, borderRadius: 9999, border: { md: 1 },
        borderColor: "divider",
      }}>
        <Tooltip title="Jump audio to editor cursor">
          <IconButton aria-label="Jump audio to editor cursor" onClick={onJumpToPreview}><ArrowForwardRoundedIcon /></IconButton>
        </Tooltip>
        <Tooltip title="Jump editor to playhead">
          <IconButton aria-label="Jump editor to playhead" onClick={onJumpToEditor}><ArrowBackRoundedIcon /></IconButton>
        </Tooltip>
      </Stack>
    </Box>
  );
}

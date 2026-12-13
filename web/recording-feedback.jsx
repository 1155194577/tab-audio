import { Box, LinearProgress, Stack, Typography } from "@mui/material";
import { useEffect, useState } from "react";

export function RecordingFeedback({ engine, onEnded }) {
  const [{ elapsed, level }, setFeedback] = useState({ elapsed: 0, level: 0 });

  useEffect(() => {
    let frame;
    function update() {
      const feedback = engine.recordingFeedback();
      if (!feedback) {
        void onEnded();
        return;
      }
      setFeedback(feedback);
      frame = requestAnimationFrame(update);
    }
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [engine, onEnded]);

  const seconds = Math.floor(elapsed / 1000);
  const clock = [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, "0")).join(":");
  return (
    <Stack direction="row" useFlexGap spacing={1.5} sx={{
      alignItems: "center", flexWrap: "wrap", px: 2, py: 0.75,
      border: 1, borderColor: "divider", borderRadius: 9999, bgcolor: "background.paper",
    }}>
      <Stack role="status" direction="row" spacing={1} sx={{ alignItems: "center", color: "error.main" }}>
        <Box aria-hidden="true" sx={{
          width: 8, height: 8, borderRadius: "50%", bgcolor: "currentColor",
          animation: "recording-pulse 1.5s ease-in-out infinite",
          "@keyframes recording-pulse": { "50%": { opacity: 0.45 } },
          "@media (prefers-reduced-motion: reduce)": { animation: "none" },
        }} />
        <Typography variant="body2" sx={{ fontWeight: 500, letterSpacing: "0.08em", textTransform: "uppercase", fontSize: "0.7rem" }}>Recording</Typography>
      </Stack>
      <Typography role="timer" aria-label="Elapsed recording time" variant="body2"
        sx={{ color: "text.secondary", fontVariantNumeric: "tabular-nums" }}>{clock}</Typography>
      <Box role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)} sx={{ width: { xs: 64, sm: 96 } }}>
        <LinearProgress aria-hidden="true" variant="determinate" value={level * 100} color="error"
          sx={{ height: 4, borderRadius: 9999, bgcolor: "divider", "& .MuiLinearProgress-bar": { transition: "none", borderRadius: 9999 } }} />
      </Box>
    </Stack>
  );
}

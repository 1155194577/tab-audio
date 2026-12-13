import { Alert, Button, Stack, TextField, Typography } from "@mui/material";
import { useCallback, useEffect, useRef, useState } from "react";
import { maxAlignmentSeconds } from "./alignment.js";

export function Alignment({ engine, session, onAligned, log }) {
  const [text, setText] = useState("");
  const [progress, setProgress] = useState("");
  const [notice, setNotice] = useState(null);
  const worker = useRef(null);
  useEffect(() => () => worker.current?.terminate(), []);

  const stop = useCallback(() => {
    worker.current?.terminate();
    worker.current = null;
    setProgress("");
  }, []);
  useEffect(() => {
    if (session.source !== "idle") stop();
  }, [session.source, stop]);
  const align = async (event) => {
    event.preventDefault();
    if (worker.current || !text.trim()) return;
    log("input", { action: "align", text });
    setNotice(null);
    try {
      const revision = session.sourceRevision;
      const audio = await engine.alignmentAudio(revision);
      const job = new Worker(new URL("./alignment-worker.js", import.meta.url), { type: "module" });
      worker.current = job;
      job.onmessage = async ({ data }) => {
        if (worker.current !== job) return;
        if (data.message) {
          setProgress(data.message);
          return;
        }
        stop();
        try {
          if (data.error) throw new Error(data.error);
          await engine.applyAlignment(revision, JSON.stringify(data.words));
          log("output", { action: "align", method: data.method, words: data.words });
          setNotice(data.method === "ctc"
            ? { severity: "success", text: "Transcript aligned to the recording." }
            : data.method === "dtw"
              ? { severity: "info", text: "Aligned with local speech synthesis (MFCC + DTW). Review the word positions." }
              : { severity: "warning", text: "Estimated timings only. The English model and local speech alignment did not succeed; review the word positions." });
          await onAligned();
        } catch (error) {
          setNotice({ severity: "error", text: String(error) });
        }
      };
      job.onerror = () => {
        if (worker.current !== job) return;
        stop();
        setNotice({ severity: "error", text: "Could not start browser alignment." });
      };
      setProgress("Preparing to align…");
      job.postMessage({ text, audio, duration: session.duration }, [audio.buffer]);
    } catch (error) {
      stop();
      setNotice({ severity: "error", text: String(error) });
    }
  };

  if (session.source !== "idle" || (session.hasTranscript && !notice)) return null;
  return <Stack spacing={1} sx={{ mt: 2 }}>
    {!session.hasTranscript && (session.duration > maxAlignmentSeconds
      ? <Alert severity="info">Transcript alignment supports recordings up to 10 minutes.</Alert>
      : <Stack component="form" spacing={1} onSubmit={align} sx={{
        p: 2, border: 1, borderColor: "divider", borderRadius: 2.5, bgcolor: "background.paper",
      }}>
        <TextField label="Transcript text" multiline minRows={3} value={text} disabled={!!progress}
          onChange={(event) => {
            log("input", { value: event.target.value }, undefined, "alignment transcript");
            setText(event.target.value);
          }} placeholder="Type or paste what you said" />
        <Typography variant="body2" color="text.secondary">
          Align matches English speech on this device. The first run may download alignment assets; your audio is not uploaded for alignment.
        </Typography>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
          <Button type="submit" variant="contained" disabled={!!progress || !text.trim()}>Align</Button>
          {!!progress && <Button onClick={stop}>Cancel</Button>}
          {!!progress && <Typography role="status" variant="body2" sx={{ color: "text.secondary" }}>{progress}</Typography>}
        </Stack>
      </Stack>)}
    {notice && <Alert severity={notice.severity}>{notice.text}</Alert>}
  </Stack>;
}

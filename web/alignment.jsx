import { Alert, Button, Stack, TextField, Typography } from "@mui/material";
import { useCallback, useEffect, useRef, useState } from "react";
import { maxAlignmentSeconds } from "./alignment.js";

export function Alignment({ engine, session, onAligned }) {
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
          setNotice(data.approximate
            ? { severity: "warning", text: "Approximate timing only. English model alignment was unavailable or did not match; review the word positions." }
            : { severity: "success", text: "Transcript aligned to the recording." });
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
      : <Stack component="form" spacing={1} onSubmit={align}>
        <TextField label="Transcript text" multiline minRows={3} value={text} disabled={!!progress}
          onChange={(event) => setText(event.target.value)} placeholder="Type or paste what you said" />
        <Typography variant="body2" color="text.secondary">
          Align matches English speech on this device. The first run downloads a model; your audio and text are not uploaded.
        </Typography>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
          <Button type="submit" variant="contained" disabled={!!progress || !text.trim()}>Align</Button>
          {!!progress && <Button onClick={stop}>Cancel</Button>}
          {!!progress && <Typography role="status">{progress}</Typography>}
        </Stack>
      </Stack>)}
    {notice && <Alert severity={notice.severity}>{notice.text}</Alert>}
  </Stack>;
}

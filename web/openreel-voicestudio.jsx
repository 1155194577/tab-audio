import { useRef, useState } from "react";
import { Accordion, AccordionDetails, AccordionSummary, Button, Chip, MenuItem, Stack, TextField, ThemeProvider, Typography } from "@mui/material";
import { editorTheme } from "./theme.js";

const theme = editorTheme("dark");

export function VoiceStudioConnection({
  config, updateConfig, managedAvailable, health, checkingHealth, refreshHealth, cloneVoice,
  catalogError, onCloned, busy, t,
}) {
  const [url, setUrl] = useState(config.baseUrl);
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [name, setName] = useState("");
  const [file, setFile] = useState(null);
  const [cloning, setCloning] = useState(false);
  const [error, setError] = useState("");
  const fileInput = useRef(null);
  const disabled = busy || cloning;
  const cloneDisabled = disabled || config.mode === "managed";
  const status = checkingHealth ? t("Checking VoiceStudio…") : health?.ok
    ? [t("VoiceStudio connected"), [health.engine, health.version].filter(Boolean).join(" ")].filter(Boolean).join(" · ")
    : health?.starting ? t("VoiceStudio starting") : t("VoiceStudio offline");

  const connect = (next) => {
    setError("");
    try { updateConfig(next); }
    catch (cause) { setError(cause.message); }
  };

  const clone = async (event) => {
    event.preventDefault();
    if (!file || !name.trim() || cloneDisabled || !health?.ok || checkingHealth) return;
    setCloning(true);
    setError("");
    try {
      const { voice_id } = await cloneVoice({ name: name.trim(), file });
      onCloned(voice_id);
      setName("");
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
    } catch (cause) {
      if (cause.name !== "AbortError") setError(cause.message);
    } finally {
      setCloning(false);
    }
  };

  return (
    <ThemeProvider theme={theme}>
      <Stack spacing={1}>
        <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap" role="status">
          <Chip size="small" label={status} color={health?.ok && !checkingHealth ? "success" : "default"} />
          <Button type="button" size="small" disabled={disabled || checkingHealth} onClick={() => { setError(""); refreshHealth(); }}>{t("Retry")}</Button>
        </Stack>
        {managedAvailable && (
          <TextField select size="small" label={t("VoiceStudio connection")} value={config.mode} disabled={disabled}
            onChange={event => connect({ ...config, mode: event.target.value })}>
            <MenuItem value="managed">{t("Managed (Tab Audio)")}</MenuItem>
            <MenuItem value="local">{t("Local VoiceStudio")}</MenuItem>
          </TextField>
        )}
        {config.mode === "local" && (
          <Stack component="form" spacing={1} onSubmit={event => {
            event.preventDefault();
            connect({ mode: "local", baseUrl: url, apiKey });
          }}>
            <TextField size="small" label={t("Local VoiceStudio URL")} value={url} disabled={disabled} onChange={event => setUrl(event.target.value)} />
            <TextField size="small" label={t("API key (optional)")} type="password" autoComplete="off" value={apiKey} disabled={disabled}
              onChange={event => setApiKey(event.target.value)} />
            <Button size="small" type="submit" variant="outlined" disabled={disabled}>{t("Connect")}</Button>
          </Stack>
        )}
        {!checkingHealth && (health?.corsHint || health?.error || catalogError) && (
          <Typography variant="caption" sx={{ overflowWrap: "anywhere" }}>{health?.corsHint || health?.error || catalogError}</Typography>
        )}
        {error && <Typography variant="caption" color="error" role="alert">{error}</Typography>}
        <Accordion disableGutters elevation={0} sx={{ border: 1, borderColor: "divider" }}>
          <AccordionSummary expandIcon={<span aria-hidden>⌄</span>} sx={{ minHeight: 32 }}>{t("Clone Voice")}</AccordionSummary>
          <AccordionDetails>
            <Stack component="form" spacing={1} onSubmit={clone}>
              {config.mode === "managed" && (
                <Typography variant="caption">{t("Voice cloning requires Local VoiceStudio.")}</Typography>
              )}
              <TextField size="small" label={t("Voice name")} value={name} disabled={cloneDisabled} onChange={event => setName(event.target.value)} />
              <Typography variant="caption" component="label">
                {t("Reference audio")}
                <input ref={fileInput} type="file" accept="audio/*" disabled={cloneDisabled} onChange={event => setFile(event.target.files?.[0] ?? null)} style={{ width: "100%" }} />
              </Typography>
              <Button size="small" type="submit" variant="outlined" disabled={cloneDisabled || checkingHealth || !health?.ok || !name.trim() || !file}>
                {cloning ? t("Cloning…") : t("Clone")}
              </Button>
            </Stack>
          </AccordionDetails>
        </Accordion>
      </Stack>
    </ThemeProvider>
  );
}

export function VoiceStudioSpeed({ value, onChange, t }) {
  return (
    <ThemeProvider theme={theme}>
      <TextField size="small" label={t("Speech speed")} type="number" value={value}
        onChange={event => onChange(event.target.value)}
        slotProps={{ htmlInput: { min: 0.25, max: 4, step: 0.05 } }}
        sx={{ width: "100%" }} />
    </ThemeProvider>
  );
}

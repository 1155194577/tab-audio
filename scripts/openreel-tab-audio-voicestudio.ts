import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_VOICESTUDIO_URL, checkVoiceStudioHealth, cloneVoiceStudioVoice, fetchVoiceStudioStatus,
  listVoiceStudioModels, listVoiceStudioVoices, loadVoiceStudioConfig, normalizeVoiceStudioUrl, saveVoiceStudioConfig,
} from "./video-editor-voicestudio.js";
import type {
  VoiceStudioCloneInput, VoiceStudioConfig, VoiceStudioFetch, VoiceStudioHealth, VoiceStudioModel, VoiceStudioVoice,
} from "./video-editor-voicestudio.js";
import { tabAudioAccount, tabAudioAccountError, tabAudioSignInMessage } from "./tab-audio-ai";

async function managedFetch() {
  const { bridge, status } = await tabAudioAccount();
  if (status !== "ready") throw new Error(status === "failed" ? tabAudioAccountError : tabAudioSignInMessage);
  return bridge.accountFetch;
}

export function voiceStudioFetch(config: VoiceStudioConfig, signal?: AbortSignal): VoiceStudioFetch {
  if (config.mode === "local") return (path, options) => fetch(path, { ...options, signal });
  let connection: ReturnType<typeof managedFetch> | undefined;
  return async (path, options) => {
    const accountFetch = await (connection ??= managedFetch());
    signal?.throwIfAborted();
    return accountFetch(path, { ...options, signal, credentials: "omit" });
  };
}

export function useVoiceStudio() {
  const [preferred, setPreferred] = useState(loadVoiceStudioConfig);
  const [attempt, setAttempt] = useState(0);
  const [availability, setAvailability] = useState<{ configured: boolean; attempt: number } | null>(null);
  const managedAvailable = availability?.configured === true;
  const config = useMemo(
    () => managedAvailable || preferred.mode === "local" ? preferred : { ...preferred, mode: "local" as const },
    [managedAvailable, preferred],
  );
  const [health, setHealth] = useState<VoiceStudioHealth | null>(null);
  const [allVoices, setAllVoices] = useState<VoiceStudioVoice[]>([]);
  const [allModels, setAllModels] = useState<VoiceStudioModel[]>([]);
  const [isLoading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const cloneRequest = useRef<AbortController | null>(null);
  const refreshHealth = useCallback(() => {
    setLoading(true);
    setAttempt(value => value + 1);
  }, []);

  const updateConfig = useCallback((next: VoiceStudioConfig) => {
    const normalized = { ...next, baseUrl: normalizeVoiceStudioUrl(next.baseUrl.trim() || DEFAULT_VOICESTUDIO_URL), apiKey: next.apiKey.trim() };
    saveVoiceStudioConfig(normalized);
    setPreferred(normalized);
    setLoading(true);
    setHealth(null);
    setAllVoices([]);
    setAllModels([]);
    setCatalogError(null);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchVoiceStudioStatus((path, options) => fetch(path, { ...options, signal: controller.signal }))
      .catch(() => ({ configured: false }))
      .then(result => {
        if (!controller.signal.aborted) setAvailability({ ...result, attempt });
      });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (availability?.attempt !== attempt) return;
    const controller = new AbortController();
    const { signal } = controller;
    const fetcher = voiceStudioFetch(config, signal);
    setLoading(true);
    setCatalogError(null);
    const load = async () => {
      const status = await checkVoiceStudioHealth(fetcher, config);
      if (signal.aborted) return;
      setHealth(status);
      if (!status.ok) {
        setAllVoices([]);
        setAllModels([]);
        setLoading(false);
        return;
      }
      const [voices, models] = await Promise.allSettled([
        listVoiceStudioVoices(fetcher, config), listVoiceStudioModels(fetcher, config),
      ]);
      if (signal.aborted) return;
      setAllVoices(voices.status === "fulfilled" ? voices.value : []);
      setAllModels(models.status === "fulfilled" ? models.value.filter(model => model.can_do_text_to_speech !== false) : []);
      if (voices.status === "rejected" || models.status === "rejected") {
        setCatalogError("Could not load VoiceStudio voices or models. Retry to refresh them.");
      }
      setLoading(false);
    };
    void load();
    return () => {
      controller.abort();
      cloneRequest.current?.abort();
    };
  }, [attempt, availability, config]);

  const cloneVoice = useCallback(async (input: VoiceStudioCloneInput) => {
    cloneRequest.current?.abort();
    const controller = new AbortController();
    cloneRequest.current = controller;
    const { signal } = controller;
    const fetcher = voiceStudioFetch(config, signal);
    try {
      const { voice_id } = await cloneVoiceStudioVoice(fetcher, config, input);
      const voices = await listVoiceStudioVoices(fetcher, config).catch(() => null);
      signal.throwIfAborted();
      const cloned = { voice_id, name: input.name, category: "cloned", description: null, labels: {}, preview_url: null };
      if (!voices) setCatalogError("Voice cloned, but the voice list could not be refreshed. Retry to refresh it.");
      setAllVoices(previous => {
        const current = voices ?? previous;
        return current.some(voice => voice.voice_id === voice_id) ? current : [...current, cloned];
      });
      return { voice_id };
    } finally {
      if (cloneRequest.current === controller) cloneRequest.current = null;
    }
  }, [config]);

  return {
    config, updateConfig, managedAvailable, health, checkingHealth: isLoading, refreshHealth, cloneVoice,
    allVoices, allModels, catalogError,
  };
}

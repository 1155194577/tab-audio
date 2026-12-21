export const DEFAULT_VOICESTUDIO_URL: "http://127.0.0.1:3900";
export const VOICESTUDIO_STORAGE_KEY: "tab-audio.voicestudio.config";

export interface VoiceStudioConfig {
  mode: "managed" | "local";
  baseUrl: string;
  apiKey: string;
}

export interface VoiceStudioHealth {
  ok: boolean;
  starting: boolean;
  status: string | null;
  engine: string | null;
  device: string | null;
  version: string | null;
  error: string | null;
  corsHint: string | null;
}

export interface VoiceStudioVoice {
  voice_id: string;
  name: string;
  category: string;
  description: string | null;
  labels: Record<string, string>;
  preview_url: string | null;
}

export interface VoiceStudioModel {
  model_id: string;
  name: string;
  description: string;
  can_do_text_to_speech: boolean;
}

export type VoiceStudioFetch = (path: string, options?: globalThis.RequestInit) => Promise<Response>;
export interface VoiceStudioCloneInput {
  name: string;
  file: Blob;
  language?: string;
}

export function normalizeVoiceStudioUrl(raw: string): string;
export function loadVoiceStudioConfig(storage?: Pick<Storage, "getItem">): VoiceStudioConfig;
export function saveVoiceStudioConfig(config: VoiceStudioConfig, storage?: Pick<Storage, "setItem">): boolean;
export function fetchVoiceStudioStatus(fetchImpl: VoiceStudioFetch): Promise<{ configured: boolean }>;
export function checkVoiceStudioHealth(fetchImpl: VoiceStudioFetch, config: VoiceStudioConfig): Promise<VoiceStudioHealth>;
export function listVoiceStudioVoices(fetchImpl: VoiceStudioFetch, config: VoiceStudioConfig): Promise<VoiceStudioVoice[]>;
export function listVoiceStudioModels(fetchImpl: VoiceStudioFetch, config: VoiceStudioConfig): Promise<VoiceStudioModel[]>;
export function generateVoiceStudioSpeech(fetchImpl: VoiceStudioFetch, config: VoiceStudioConfig, input: {
  voiceId: string; text: string; modelId?: string; languageCode?: string; speed?: number; outputFormat?: string;
}): Promise<Blob>;
export function cloneVoiceStudioVoice(fetchImpl: VoiceStudioFetch, config: VoiceStudioConfig, input: VoiceStudioCloneInput): Promise<{ voice_id: string }>;

import type { ReactElement } from "react";
import type { useVoiceStudio } from "./tab-audio-voicestudio";

type Connection = Pick<ReturnType<typeof useVoiceStudio>,
  "config" | "updateConfig" | "managedAvailable" | "health" | "checkingHealth" | "refreshHealth" | "cloneVoice" | "catalogError">;

export function VoiceStudioConnection(props: Connection & {
  onCloned: (voiceId: string) => void;
  busy: boolean;
  t: (text: string) => string;
}): ReactElement;

export function VoiceStudioSpeed(props: {
  value: string;
  onChange: (value: string) => void;
  t: (text: string) => string;
}): ReactElement;

import type { ReactElement } from "react";

export function CreativeStudioDialog(props: {
  open: boolean;
  onClose: () => void;
  captureTimeline: () => { add(file: File, signal: AbortSignal): Promise<void> };
  captureModelRegistration?: () => ((file: File) => void) | undefined;
}): ReactElement;

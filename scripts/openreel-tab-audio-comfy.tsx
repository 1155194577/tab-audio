import { useT } from "@openreel/i18n/react";
import { ComfyDialog } from "../services/tab-audio-comfy-ui.js";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { useUIStore } from "../stores/ui-store";

async function connect(signal: AbortSignal) {
  const bridge = await import("../services/tab-audio-account.js");
  const account = await bridge.initialize();
  signal.throwIfAborted();
  if (account.failed) throw new Error("Could not check your Tab Audio sign-in. Try again.");
  if (!account.profile) throw new Error("Sign in to Tab Audio using the editor’s account button.");
  return bridge.accountFetch;
}

function captureTimeline() {
  const { project, actionExecutor, hasOpenProject } = useProjectStore.getState();
  const start = useTimelineStore.getState().playheadPosition;
  if (!hasOpenProject) throw new Error("Open a project before running a workflow.");
  const isCurrent = () => {
    const current = useProjectStore.getState();
    return current.hasOpenProject && current.project.id === project.id && current.actionExecutor === actionExecutor &&
      !useUIStore.getState().exportState.isExporting && !useTimelineStore.getState().playbackLockedReason;
  };
  const check = (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (!isCurrent()) throw new Error("The project changed or is locked for export.");
  };
  return {
    async add(file: File, signal: AbortSignal) {
      check(signal);
      const imported = await useProjectStore.getState().importMedia(file, undefined, undefined, { signal, isCurrent });
      check(signal);
      if (!imported.success || !imported.actionId) throw new Error(imported.error?.message ?? "Could not import generated media.");
      const placed = await useProjectStore.getState().addClipToNewTrack(imported.actionId, start);
      if (!placed.success) throw new Error(placed.error?.message ?? "Could not add generated media to the timeline.");
    },
  };
}

export function TabAudioComfy({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  return <ComfyDialog open={open} onClose={onClose} connect={connect} captureTimeline={captureTimeline} t={t} />;
}

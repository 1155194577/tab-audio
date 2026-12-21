import { CreativeStudioDialog } from "../services/tab-audio-creative-ui.js";
import { rememberCreativeModel } from "../services/video-editor-creative-tools.js";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { useUIStore } from "../stores/ui-store";

function captureTimeline() {
  const { project, actionExecutor, hasOpenProject } = useProjectStore.getState();
  const start = useTimelineStore.getState().playheadPosition;
  if (!hasOpenProject) throw new Error("Open a project before rendering a creative clip.");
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

function captureModelRegistration() {
  const { project, hasOpenProject } = useProjectStore.getState();
  if (!hasOpenProject) return;
  return (file: File) => {
    const current = useProjectStore.getState();
    if (current.hasOpenProject && current.project.id === project.id) rememberCreativeModel(project.id, file);
  };
}

export function TabAudioCreative({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <CreativeStudioDialog open={open} onClose={onClose} captureTimeline={captureTimeline} captureModelRegistration={captureModelRegistration} />;
}

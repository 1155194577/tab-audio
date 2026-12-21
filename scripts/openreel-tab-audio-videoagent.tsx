import type { Action, MediaItem } from "@openreel/core";
import { VideoAgentDialog } from "../services/tab-audio-videoagent-ui.js";
import type { VideoAgentShot } from "../services/tab-audio-videoagent-ui.js";
import { EditingSession } from "../services/agent/editing-session";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { useUIStore } from "../stores/ui-store";

async function getMediaBlob(media: MediaItem) {
  const { mediaBlobOf } = await import("../services/source-transcripts/transcribe");
  const blob = await mediaBlobOf(media);
  const sourceRange = media.subclip && { start: media.subclip.inPoint, end: media.subclip.outPoint };
  return blob ? { blob, type: media.type, fileHandle: media.blob ? null : media.fileHandle, sourceRange } : undefined;
}

export function captureVideoAgentTimeline(media: MediaItem, signal: AbortSignal) {
  const playhead = useTimelineStore.getState().playheadPosition;
  const check = () => {
    signal.throwIfAborted();
    if (!useProjectStore.getState().hasOpenProject || useUIStore.getState().exportState.isExporting ||
        useTimelineStore.getState().playbackLockedReason) throw new Error("Open an unlocked project before editing the timeline.");
  };
  check();
  const session = new EditingSession(signal);
  const transaction = session.beginTransaction();
  const source = session.getProject().mediaLibrary.items.find(item => item.id === media.id);
  if (!source || source.blob !== media.blob || source.fileHandle !== media.fileHandle ||
      source.subclip?.inPoint !== media.subclip?.inPoint || source.subclip?.outPoint !== media.subclip?.outPoint) {
    throw new Error("The media source changed. Analyze it again before editing.");
  }
  async function apply(type: Action["type"], params: Action["params"]) {
    check();
    const result = await session.applyAction({ type, id: crypto.randomUUID(), timestamp: Date.now(), params });
    if (!result.success) throw new Error(result.error?.message ?? "Could not edit the timeline.");
  }
  return {
    async addShots(shots: VideoAgentShot[]) {
      const trackId = crypto.randomUUID();
      await apply("track/add", { trackId, trackType: "video", name: "VideoAgent shots", position: 0 });
      let startTime = playhead;
      for (const shot of shots) {
        await apply("clip/add", { trackId, mediaId: media.id, startTime, duration: shot.duration, inPoint: shot.start, outPoint: shot.end });
        startTime += shot.duration;
      }
      check();
      await session.commitTransaction(transaction, "Add VideoAgent shots", { preserveMedia: true });
    },
    async addMarkers(beats: number[]) {
      const available = Math.max(0, 2000 - session.getProject().timeline.markers.length);
      const selected = beats.slice(0, available);
      if (!selected.length) return 0;
      const sourceStart = media.subclip?.inPoint ?? 0;
      for (const [index, time] of selected.entries()) {
        await apply("marker/add", { time: playhead + (time - sourceStart), label: `Beat ${index + 1}`, color: "#ff4800" });
      }
      check();
      await session.commitTransaction(transaction, "Add VideoAgent beat markers", { preserveMedia: true });
      return selected.length;
    },
  };
}

export function TabAudioVideoAgent({ open, onClose }: { open: boolean; onClose: () => void }) {
  const projectId = useProjectStore(state => state.project.id);
  const media = useProjectStore(state => state.project.mediaLibrary.items);
  return <VideoAgentDialog key={projectId} open={open} onClose={onClose} media={media}
    getMediaBlob={getMediaBlob} captureTimeline={captureVideoAgentTimeline} />;
}

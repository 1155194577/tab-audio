import type { MediaItem } from "@openreel/core";
import type { ReactElement } from "react";
import type { VideoAgentSource } from "./video-editor-videoagent.js";

export interface VideoAgentShot {
  start: number;
  end: number;
  duration: number;
}

export function VideoAgentDialog(props: {
  open: boolean;
  onClose: () => void;
  media: readonly MediaItem[];
  getMediaBlob(media: MediaItem): Promise<VideoAgentSource | undefined>;
  captureTimeline(media: MediaItem, signal: AbortSignal): {
    addShots(shots: VideoAgentShot[]): Promise<void>;
    addMarkers(beats: number[]): Promise<number>;
  };
}): ReactElement;

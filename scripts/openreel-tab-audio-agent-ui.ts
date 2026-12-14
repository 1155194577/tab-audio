import { create } from "zustand";
import { getPrimarySelectedTrackId } from "../components/editor/timeline/primary-track";
import { useProjectStore } from "../stores/project-store";
import { useUIStore } from "../stores/ui-store";
import { trackReference } from "./video-agent.js";

/** Ctrl+I drops a track reference into the AI composer (see the ChatPanel patch). */
interface ReferenceState {
  draft: string;
  refer: (draft: string) => void;
  clear: () => void;
}

export const useAgentReference = create<ReferenceState>((set) => ({
  draft: "",
  refer: (draft) => set({ draft }),
  clear: () => set({ draft: "" }),
}));

/** Refer the selected track (or the track of the selected clip) to the agent. False when nothing is selected. */
export function referSelectedTrackToAgent(): boolean {
  const project = useProjectStore.getState().project;
  const trackId = getPrimarySelectedTrackId(project, useUIStore.getState().selectedItems);
  const track = project.timeline.tracks.find((item) => item.id === trackId);
  if (!track) return false;
  useAgentReference.getState().refer(trackReference(track));
  useUIStore.getState().setPanelVisible("agentChat", true);
  return true;
}

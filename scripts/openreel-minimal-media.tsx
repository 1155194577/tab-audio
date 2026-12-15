import { useRef, useState } from "react";
import { useProjectStore } from "../stores/project-store";
import { useCollabStore } from "./collab/collab-store";
import { MinimalAttach } from "./tab-audio-minimal-ui.js";

/** Files become real project media and clips, available to both AI and Studio. */
export function useMinimalMedia() {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const importing = useRef(false);
  const add = async (files: File[]) => {
    if (!files.length || importing.current || useCollabStore.getState().snapshot?.role === "viewer") return;
    importing.current = true;
    setBusy(true);
    const projectId = useProjectStore.getState().project.id;
    const current = () => useProjectStore.getState().project.id === projectId;
    let added = 0;
    const failures: string[] = [];
    try {
      for (const file of files) {
        if (!current()) break;
        setStatus(`Importing ${file.name}…`);
        const result = await useProjectStore.getState().importMedia(file, stage => setStatus(`${file.name}: ${stage}`), undefined, { isCurrent: current });
        if (!current()) break;
        if (!result.success || !result.actionId) { failures.push(`${file.name}: ${result.error?.message || "Import failed"}`); continue; }
        const store = useProjectStore.getState();
        const placed = await store.addClipToNewTrack(result.actionId, store.project.timeline.duration);
        if (placed.success) added++;
        else failures.push(`${file.name}: ${placed.error?.message || "Could not add clip"}`);
      }
      setStatus(current() ? failures.length ? failures.join(" · ") : `${added} ${added === 1 ? "file" : "files"} added to your video` : "Project changed. Import remaining files again.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not import media");
    } finally {
      importing.current = false;
      setBusy(false);
    }
  };
  return {
    button: <MinimalAttach onFiles={add} disabled={busy}/>,
    status: status ? <p className="minimal-import-status" role="status">{status}</p> : null,
    onDragOver: (event: React.DragEvent<HTMLElement>) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); },
    onDrop: (event: React.DragEvent<HTMLElement>) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault(); event.stopPropagation();
      void add(Array.from(event.dataTransfer.files));
    },
  };
}

import { autoSaveManager } from "./auto-save";
import { loadEngineModules } from "./lazy-engines";
import { deleteMediaBlob, saveMediaBlob } from "./media-storage";
import { copyPackagedProject, readProjectPackageContents } from "./project-package";
import { clearVideoEditorProject, pendingVideoEditorProject } from "./video-editor-handoff";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";

export async function openTabAudioProject(id: string): Promise<void> {
  const backup = await pendingVideoEditorProject(id);
  if (!(backup instanceof Blob)) throw new Error("This draft is no longer waiting to be opened.");
  const { project } = await readProjectPackageContents(backup);
  const copy = copyPackagedProject(project);
  const written: string[] = [];
  try {
    await loadEngineModules();
    for (const item of copy.mediaLibrary.items) {
      await saveMediaBlob(copy.id, item.id, item.blob!, item.metadata);
      written.push(item.id);
    }
    await autoSaveManager.forceSave(copy);
    useProjectStore.getState().loadProject(copy);
    useTimelineStore.getState().zoomToFit(copy.timeline.duration || 5);
  } catch (error) {
    await Promise.allSettled([...written.map(deleteMediaBlob), autoSaveManager.clearProjectSaves(copy.id)]);
    throw error;
  }
  history.replaceState(null, "", "#/editor");
  await clearVideoEditorProject(id).catch(() => {});
}

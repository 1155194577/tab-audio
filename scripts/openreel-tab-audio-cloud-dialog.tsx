import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@openreel/ui";
import { useT } from "@openreel/i18n/react";
import { useProjectStore } from "../stores/project-store";
import { useCollabStore } from "../services/collab/collab-store";
import {
  cloudProjects, cloudStorage, CloudSignInError, deleteCloudProject, formatBytes, loadRoomMedia, openCloudProject,
  roomKey, shareMediaWithRoom, syncProjectToCloud, type CloudProject, type CloudStorage, type SyncProgress,
} from "../services/tab-audio-cloud";

export function TabAudioCloudDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const project = useProjectStore(state => state.project);
  const session = useCollabStore(state => state.session);
  const viewer = useCollabStore(state => state.snapshot?.role === "viewer");
  const [storage, setStorage] = useState<CloudStorage | null>(null);
  const [projects, setProjects] = useState<CloudProject[]>([]);
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [signedOut, setSignedOut] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const key = roomKey(session);

  const refresh = useCallback(async () => {
    try {
      const [nextStorage, nextProjects] = await Promise.all([cloudStorage(), cloudProjects()]);
      setStorage(nextStorage);
      setProjects(nextProjects);
      setSignedOut(false);
    } catch (reason) {
      setSignedOut(reason instanceof CloudSignInError);
      setError(reason instanceof Error ? reason.message : "Cloud storage is unavailable.");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError("");
    setMessage("");
    void refresh();
    return () => controller.current?.abort();
  }, [open, refresh]);

  async function run(label: string, task: (signal: AbortSignal) => Promise<string>) {
    const attempt = new AbortController();
    controller.current = attempt;
    setBusy(label);
    setError("");
    setMessage("");
    setProgress(null);
    try {
      setMessage(await task(attempt.signal));
    } catch (reason) {
      if (!attempt.signal.aborted) setError(reason instanceof Error ? reason.message : "Cloud storage is unavailable.");
    } finally {
      if (!attempt.signal.aborted) {
        setBusy("");
        setProgress(null);
        void refresh();
      }
    }
  }

  const skippedNote = (skipped: string[]) => skipped.length ? ` ${t("Skipped files not on this device: {names}.", { names: skipped.join(", ") })}` : "";
  const failedNote = (failed: string[]) => failed.length ? ` ${t("Could not load: {names}.", { names: failed.join(", ") })}` : "";

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) controller.current?.abort(); onOpenChange(next); }}>
      <DialogContent className="max-w-lg" data-testid="tab-audio-cloud-dialog">
        <DialogHeader>
          <DialogTitle>{t("Cloud sync")}</DialogTitle>
          <DialogDescription>
            {t("Your media stays in this browser, and @ mentions in AI chat use it without syncing. Sync to open this project on another device or share its footage in a Collaborate room.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          {storage && (
            <section className="space-y-1" aria-label={t("Cloud storage")}>
              <div className="flex justify-between text-xs">
                <span>{t("{used} of {limit} used", { used: formatBytes(storage.used), limit: formatBytes(storage.limit) })}</span>
                <span>{t(storage.plan)}</span>
              </div>
              <div className="h-1.5 w-full rounded bg-bg-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={storage.percent}>
                <div className="h-1.5 rounded bg-primary" style={{ width: `${storage.percent}%` }} />
              </div>
              {storage.raw_video_days && <p className="text-xs text-fg-2">
                {t("Free includes 500 MB. Synced raw video is deleted after {days} days.", { days: storage.raw_video_days })}{" "}
                <a className="underline" href="/app" target="_blank" rel="noopener noreferrer">{t("Upgrade to Pro for 20 GB")}</a>
              </p>}
            </section>
          )}
          {signedOut && <p className="text-xs" role="alert">
            {t(error)} <a className="underline" href="/app" target="_blank" rel="noopener noreferrer">{t("Open Tab Audio")}</a>
          </p>}
          {!signedOut && <>
            {!viewer && <Button type="button" disabled={!!busy} onClick={() => void run("sync", async signal => {
              const { skipped } = await syncProjectToCloud(project, setProgress, signal);
              return t("Synced {name}.", { name: project.name }) + skippedNote(skipped);
            })}>{busy === "sync" ? t("Syncing…") : t("Sync this project")}</Button>}
            {session && key && (
              <section className="space-y-2 rounded-md border border-border p-3" aria-label={t("Room media")}>
                <p className="text-xs text-fg-2">{viewer ? t("Download footage shared with this room.") : t("Share synced footage with everyone in this room, or download footage others shared for files you have not linked.")}</p>
                <div className="flex flex-wrap gap-2">
                  {!viewer && <Button type="button" variant="secondary" disabled={!!busy} onClick={() => void run("share", async signal => {
                    const { shared, skipped } = await shareMediaWithRoom(session.roomId, key, project, setProgress, signal);
                    return t("Shared {count} files with the room.", { count: shared }) + skippedNote(skipped);
                  })}>{busy === "share" ? t("Sharing…") : t("Share media with room")}</Button>}
                  <Button type="button" variant="secondary" disabled={!!busy} onClick={() => void run("room", async signal => {
                    const { restored, failed } = await loadRoomMedia(session.roomId, key, setProgress, signal);
                    return t("Loaded {count} shared files.", { count: restored }) + failedNote(failed);
                  })}>{busy === "room" ? t("Loading…") : t("Load shared media")}</Button>
                </div>
              </section>
            )}
            {progress && progress.total > 0 && <p className="text-xs text-fg-2" aria-live="polite">
              {t("{done} of {total} files", { done: progress.done, total: progress.total })}{progress.name ? ` · ${progress.name}` : ""}
            </p>}
            {message && <p className="text-xs" aria-live="polite">{message}</p>}
            {error && <p className="text-xs text-fg-2" role="alert">{t(error)}</p>}
            {!viewer && <section className="space-y-2" aria-label={t("Synced projects")}>
              <h3 className="text-xs font-medium">{t("Synced projects")}</h3>
              {projects.length === 0 && <p className="text-xs text-fg-2">{t("No synced projects yet.")}</p>}
              <ul className="max-h-56 space-y-1 overflow-auto">
                {projects.map(item => (
                  <li key={item.projectId} className="flex items-center gap-2 text-xs">
                    <span className="min-w-0 flex-1 truncate" title={item.name}>{item.name}</span>
                    <span className="text-fg-2">{formatBytes(item.size)}</span>
                    <Button type="button" size="sm" variant="ghost" disabled={!!busy || item.incomplete || item.projectId === project.id} title={item.incomplete ? t("This sync did not finish. Delete it or sync the project again.") : undefined} onClick={() => void run("open", async signal => {
                      const { restored, failed } = await openCloudProject(item.projectId, setProgress, signal);
                      return t("Opened {name} with {count} files.", { name: item.name, count: restored }) + failedNote(failed);
                    })}>{t("Open")}</Button>
                    <Button type="button" size="sm" variant="ghost" disabled={!!busy} onClick={() => {
                      if (window.confirm(t("Delete the cloud copy of {name}? Files in this browser are kept.", { name: item.name }))) {
                        void run("delete", async () => { await deleteCloudProject(item.projectId); return t("Deleted the cloud copy."); });
                      }
                    }}>{t("Delete")}</Button>
                  </li>
                ))}
              </ul>
            </section>}
          </>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

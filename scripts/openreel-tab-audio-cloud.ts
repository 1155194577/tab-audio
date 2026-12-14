import type { MediaItem, Project } from "@openreel/core";
import { autoSaveManager } from "./auto-save";
import { serializeProjectForWire } from "./collab/collab-host";
import { loadMediaBlob } from "./media-storage";
import { joinedRoomKey } from "./tab-audio-collab";
import { useProjectStore } from "../stores/project-store";

const api = "/api/media-storage";
const signIn = "Sign in to Tab Audio using the account button in the editor toolbar to sync projects and media.";

export interface CloudStorage { plan: "Free" | "Pro"; used: number; limit: number; percent: number; raw_video_days: number | null; part_size: number }
export interface CloudMedia { objectId: string; mediaId: string; name: string; type: string; size: number; kind: string; expiresAt: number | null }
export interface CloudProject { projectId: string; name: string; modifiedAt: number; size: number; media: number; incomplete: boolean }
export interface SyncProgress { done: number; total: number; name?: string }
export class CloudSignInError extends Error {}

export const formatBytes = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0, Math.ceil(bytes / 1e6))} MB`;

export function roomKey(session: { roomId: string; invites: { editor: string; viewer: string } | null } | null): string | null {
  if (!session) return null;
  if (session.invites) {
    const hash = session.invites.editor.slice(session.invites.editor.indexOf("#"));
    return new URLSearchParams(hash.slice(hash.indexOf("?") + 1)).get("ck");
  }
  return joinedRoomKey(session.roomId);
}

async function request(path: string, options: RequestInit = {}): Promise<Response> {
  const bridge = await import("./tab-audio-account.js");
  const account = await bridge.initialize();
  if (account.failed) throw new Error("Could not check your Tab Audio sign-in. Try again.");
  if (!account.profile) throw new CloudSignInError(signIn);
  const response = await bridge.accountFetch(api + path, { ...options, redirect: "error", credentials: "omit" });
  if (response.status === 401) throw new CloudSignInError(signIn);
  return response;
}

async function call<T>(path: string, options: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = options;
  const response = await request(path, json === undefined ? rest : {
    ...rest, body: JSON.stringify(json), headers: { ...rest.headers, "Content-Type": "application/json" },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Cloud storage is unavailable. Try again.");
  return body as T;
}

export const cloudStorage = () => call<CloudStorage>("");
export const cloudProjects = async () => (await call<{ projects: CloudProject[] }>("/projects")).projects;
export const deleteCloudProject = (projectId: string) => call(`/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });

async function mediaBlob(item: MediaItem): Promise<Blob | null> {
  if (item.blob) return item.blob;
  return item.isPlaceholder ? null : loadMediaBlob(item.id);
}

function mimeType(item: MediaItem, blob: Blob) {
  return blob.type || ({ video: "video/mp4", audio: "audio/mpeg", image: "image/png" } as const)[item.type];
}

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, "0")).join("");

/** SHA-256 over the SHA-256 of each 16 MiB slice, so replaced files of the same size are uploaded again. */
async function fingerprint(blob: Blob) {
  const slice = 16 * 1024 * 1024;
  const digests: Uint8Array[] = [];
  for (let offset = 0; offset < blob.size; offset += slice) {
    digests.push(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.slice(offset, offset + slice).arrayBuffer())));
  }
  const joined = new Uint8Array(digests.length * 32);
  digests.forEach((digest, i) => joined.set(digest, i * 32));
  return hex(await crypto.subtle.digest("SHA-256", joined));
}

async function uploadMedia(projectId: string, item: MediaItem, blob: Blob, signal?: AbortSignal) {
  const started = await call<{ objectId: string; status: string; partSize: number; parts: number }>(
    `/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(item.id)}`,
    { method: "POST", json: { name: item.name, type: mimeType(item, blob), size: blob.size, fingerprint: await fingerprint(blob) }, signal });
  if (started.status === "ready") return;
  const parts: { partNumber: number; etag: string }[] = [];
  for (let part = 1; part <= started.parts; part++) {
    const body = blob.slice((part - 1) * started.partSize, part * started.partSize);
    parts.push(await call(`/objects/${started.objectId}/parts/${part}`, { method: "PUT", body, signal }));
  }
  await call(`/objects/${started.objectId}/complete`, { method: "POST", json: { parts }, signal });
}

/** Upload every local media file the project uses, then the project itself, so a failed upload leaves the last synced copy intact. Unchanged files are skipped. */
export async function syncProjectToCloud(project: Project, onProgress: (progress: SyncProgress) => void = () => {}, signal?: AbortSignal) {
  await autoSaveManager.forceSave(project);
  const wire = serializeProjectForWire(project) as Project;
  const items = project.mediaLibrary.items;
  const skipped: string[] = [];
  for (const [index, item] of items.entries()) {
    onProgress({ done: index, total: items.length, name: item.name });
    const blob = await mediaBlob(item);
    if (!blob) {
      skipped.push(item.name);
      continue;
    }
    await uploadMedia(project.id, item, blob, signal);
  }
  await call(`/projects/${encodeURIComponent(project.id)}`, { method: "PUT", json: wire, signal });
  onProgress({ done: items.length, total: items.length });
  return { skipped };
}

async function download(media: CloudMedia, local: MediaItem | undefined, headers?: HeadersInit, signal?: AbortSignal): Promise<File> {
  const response = await request(`/objects/${media.objectId}`, { headers, signal });
  if (!response.ok) throw new Error(`Could not download ${local?.name || media.name}.`);
  return new File([await response.blob()], local?.sourceFile?.name || local?.name || media.name,
    { type: media.type, lastModified: local?.sourceFile?.lastModified });
}

async function restorePlaceholders(media: CloudMedia[], headers: HeadersInit | undefined, onProgress: (progress: SyncProgress) => void, signal?: AbortSignal) {
  const placeholders = new Map(useProjectStore.getState().project.mediaLibrary.items.filter(item => item.isPlaceholder).map(item => [item.id, item]));
  const wanted = media.filter(item => placeholders.has(item.mediaId));
  const failed: string[] = [];
  for (const [index, item] of wanted.entries()) {
    onProgress({ done: index, total: wanted.length, name: item.name });
    try {
      const local = placeholders.get(item.mediaId);
      const file = await download(item, local, headers, signal);
      const result = await useProjectStore.getState().replaceMediaAsset(item.mediaId, file, undefined, { restorePlaceholder: true });
      if (!result.success) failed.push(item.name);
      else if (local?.name && local.name !== file.name) await useProjectStore.getState().renameMedia(item.mediaId, local.name);
    } catch (error) {
      if (signal?.aborted) throw error;
      failed.push(item.name);
    }
  }
  onProgress({ done: wanted.length, total: wanted.length });
  return { restored: wanted.length - failed.length, failed };
}

/** Open a synced project on this device: load it, then download its media into this browser's workspace. */
export async function openCloudProject(projectId: string, onProgress: (progress: SyncProgress) => void = () => {}, signal?: AbortSignal) {
  const { project, media } = await call<{ project: Project; media: CloudMedia[] }>(`/projects/${encodeURIComponent(projectId)}`, { signal });
  await autoSaveManager.forceSave(useProjectStore.getState().project);
  const local: Project = { ...project, mediaLibrary: { items: (project.mediaLibrary?.items ?? []).map(item => ({
    ...item, blob: null, fileHandle: null, thumbnailUrl: null, waveformData: null, isPlaceholder: true,
  })) } };
  useProjectStore.getState().loadProject(local);
  return restorePlaceholders(media, undefined, onProgress, signal);
}

/** Sync the current project, then let everyone in the room download its media. */
export async function shareMediaWithRoom(roomId: string, key: string, project: Project, onProgress?: (progress: SyncProgress) => void, signal?: AbortSignal) {
  const { skipped } = await syncProjectToCloud(project, onProgress, signal);
  const { shared } = await call<{ shared: CloudMedia[] }>(`/rooms/${roomId}/media`, {
    method: "POST", json: { key, projectId: project.id }, signal,
  });
  return { shared: shared.length, skipped };
}

/** Download media other people shared to the room for files that are still placeholders here. */
export async function loadRoomMedia(roomId: string, key: string, onProgress: (progress: SyncProgress) => void = () => {}, signal?: AbortSignal) {
  const headers = { "X-Collab-Room": roomId, "X-Collab-Key": key };
  const { media } = await call<{ media: CloudMedia[] }>(`/rooms/${roomId}/media`, { headers, signal });
  return restorePlaceholders(media, headers, onProgress, signal);
}

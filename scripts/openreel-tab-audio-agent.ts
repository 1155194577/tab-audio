import { useCollabStore } from "./collab/collab-store";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { EditingSession } from "./agent/editing-session";
import { executeEditingTool } from "./agent/editing-tools";
import { mediaSummary, projectSummary } from "./video-agent.js";

/** Agent edits arrive from the Tab Audio MCP bridge over the collaboration socket. */
export interface AgentRequest {
  id: string;
  tool: string;
  deadline: number;
  calls?: Array<{ name: string; args: Record<string, unknown> }>;
  label?: string;
  clipId?: string;
  time?: number;
  maxSize?: number;
}

const destructive = new Map([["remove_clip", "a clip"], ["remove_text_clip", "a text overlay"], ["remove_subtitle", "a caption"]]);

const epsilon = 1e-3;

// cut_words: split around each word range (last range first so earlier times stay
// valid), remove the middle, then ripple later clips on the same track left.
export async function cutWords(session: EditingSession, args: { clipId: string; ranges: Array<{ start: number; end: number }> }, signal: AbortSignal) {
  const sourceTrack = session.getProject().timeline.tracks.find((track) => track.clips.some((clip) => clip.id === args.clipId));
  const source = sourceTrack?.clips.find((clip) => clip.id === args.clipId);
  if (!source || !sourceTrack) throw new Error("Unknown clipId. Read get_project_state for stable IDs.");
  if ((source.speed ?? 1) !== 1 || source.reversed || source.speedKeyframes?.length || source.freezeFrames?.length) {
    throw new Error("Word cuts need a forward clip at normal speed.");
  }
  const trackId = sourceTrack.id;
  const origin = source.startTime;
  const ranges = [...args.ranges].sort((a, b) => b.start - a.start);
  const removed: Array<{ start: number; end: number }> = [];
  const run = async (name: string, callArgs: Record<string, unknown>) => {
    const result = await executeEditingTool(name, callArgs, session);
    if (!result.ok) throw new Error(result.error?.message ?? `${name} failed.`);
    return result;
  };
  const clipEnd = source.startTime + source.duration;
  for (const range of ranges) {
    signal.throwIfAborted();
    const cutStart = origin + range.start;
    const cutEnd = origin + range.end;
    if (cutStart <= origin || cutEnd >= clipEnd) throw new Error("Each range must lie strictly inside the clip.");
    const first = await run("split_clip", { clipId: args.clipId, time: cutStart });
    const rightId = (first.data as { clipIds: string[] }).clipIds[1];
    const second = await run("split_clip", { clipId: rightId, time: cutEnd });
    const middleId = (second.data as { clipIds: string[] }).clipIds[0];
    await run("remove_clip", { clipId: middleId });
    const length = cutEnd - cutStart;
    const track = session.getProject().timeline.tracks.find((item) => item.id === trackId);
    const moves = (track?.clips.filter((clip) => clip.startTime >= cutEnd - epsilon) ?? [])
      .map((later) => ({ clipId: later.id, startTime: later.startTime - length }));
    if (moves.length) {
      const moved = await session.applyAction({
        type: "clip/moveBatch",
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        params: { moves },
      });
      if (!moved.success) throw new Error(moved.error?.message ?? "clip/moveBatch failed.");
    }
    removed.push(range);
  }
  return { removed: removed.reverse(), rippled: true };
}

// shortcut: a plain DOM toast bar instead of notification actions, because the
// notification store has no action buttons; replace it if toasts gain actions.
function confirmDelete(what: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const bar = document.createElement("div");
    bar.setAttribute("role", "alertdialog");
    bar.style.cssText = "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:9999;display:flex;gap:12px;align-items:center;padding:12px 16px;border-radius:8px;background:#111;color:#fff;font:13px system-ui;box-shadow:0 4px 16px rgba(0,0,0,.3)";
    const label = document.createElement("span");
    label.textContent = `The agent wants to delete ${what}. Allow this?`;
    const abort = () => finish(false);
    const finish = (value: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      bar.remove();
      resolve(value);
    };
    const button = (text: string, value: boolean) => {
      const element = document.createElement("button");
      element.textContent = text;
      element.style.cssText = "padding:4px 10px;border-radius:6px;border:1px solid #555;background:transparent;color:inherit;cursor:pointer";
      element.onclick = () => finish(value);
      return element;
    };
    bar.append(label, button("Delete", true), button("Keep", false));
    document.body.append(bar);
    const timer = setTimeout(() => finish(false), 30_000);
    signal.addEventListener("abort", abort, { once: true });
  });
}

function pcm16(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true); view.setUint32(28, 32_000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 32767, true));
  return buffer;
}

async function transcribe(clipId: string) {
  const project = useProjectStore.getState().getFullProject();
  const clip = project.timeline.tracks.flatMap((track) => track.clips).find((item) => item.id === clipId);
  if (!clip) throw new Error("Unknown clipId. Read get_project_state for stable IDs.");
  const media = project.mediaLibrary.items.find((item) => item.id === clip.mediaId);
  if (!media?.blob) throw new Error("This clip's media file is not available in the tab.");
  const decoded = await new OfflineAudioContext(1, 1, 16_000).decodeAudioData(await media.blob.arrayBuffer());
  const seconds = Math.max(0.1, (clip.outPoint ?? decoded.duration) - (clip.inPoint ?? 0));
  const offline = new OfflineAudioContext(1, Math.ceil(seconds * 16_000), 16_000);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0, clip.inPoint ?? 0, seconds);
  const rendered = await offline.startRendering();
  const bridge = await import("./tab-audio-account.js");
  const response = await bridge.accountFetch("/api/video-editor-ai/transcribe", {
    method: "POST", headers: { "Content-Type": "audio/wav" }, body: pcm16(rendered.getChannelData(0)),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? "Transcription failed.");
  return body;
}

async function runTools(calls: NonNullable<AgentRequest["calls"]>, label: string, deadline: number) {
  const checkDeadline = () => {
    if (!Number.isFinite(deadline) || Date.now() >= deadline) throw new Error("The agent request expired; no edits were applied.");
  };
  checkDeadline();
  const signal = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
  const session = new EditingSession(signal);
  const handle = session.beginTransaction();
  const results = [];
  try {
    for (const call of calls) {
      checkDeadline();
      if (call.name === "cut_words") {
        const ranges = (call.args.ranges as Array<{ start: number; end: number }>) ?? [];
        const seconds = ranges.reduce((sum, range) => sum + range.end - range.start, 0).toFixed(1);
        const allowed = await confirmDelete(`words in ${ranges.length} range${ranges.length === 1 ? "" : "s"} (${seconds} s of audio)`, signal);
        checkDeadline();
        results.push(allowed
          ? { name: call.name, ok: true, data: await cutWords(session, call.args as { clipId: string; ranges: Array<{ start: number; end: number }> }, signal) }
          : { name: call.name, ok: false, error: "The user did not allow this delete." });
        continue;
      }
      const target = destructive.get(call.name);
      const allowed = !target || await confirmDelete(target, signal);
      checkDeadline();
      if (!allowed) {
        results.push({ name: call.name, ok: false, error: "The user did not allow this delete." });
        continue;
      }
      const result = await executeEditingTool(call.name, call.args, session);
      results.push({ name: call.name, ...result });
    }
    checkDeadline();
    await session.commitTransaction(handle, `Agent: ${label}`, { preserveMedia: true });
    return { results };
  } catch (error) {
    await session.rollbackTransaction();
    throw error;
  }
}

async function run(msg: AgentRequest) {
  switch (msg.tool) {
    case "get_project_state":
      return projectSummary(useProjectStore.getState().getFullProject(), useTimelineStore.getState().playheadPosition);
    case "list_media":
      return mediaSummary(useProjectStore.getState().getFullProject());
    case "capture_frame": {
      const session = new EditingSession();
      session.beginTransaction();
      return session.inspectFrames({
        times: [msg.time ?? 0], includeImage: true, ...(msg.maxSize === undefined ? {} : { maxSize: msg.maxSize }),
      });
    }
    case "transcribe_clip":
      return transcribe(msg.clipId ?? "");
    case "open_export": {
      const session = new EditingSession();
      const handle = session.beginTransaction();
      session.requestExport();
      await session.commitTransaction(handle, "open export");
      return { opened: true };
    }
    case "run_tools":
      return runTools(msg.calls ?? [], msg.label ?? "edit", msg.deadline);
    default:
      throw new Error("Unknown agent tool.");
  }
}

export async function handleAgentRequest(msg: AgentRequest, send: (data: string) => void): Promise<void> {
  const reply = (payload: Record<string, unknown>) => send(JSON.stringify({ type: "agent-result", id: msg.id, ...payload }));
  if (useCollabStore.getState().snapshot?.role !== "editor") {
    return reply({ ok: false, error: "Only the room's editor tab can run agent edits." });
  }
  try {
    reply({ ok: true, result: await run(msg) });
  } catch (error) {
    reply({ ok: false, error: error instanceof Error ? error.message : "The agent step failed." });
  }
}

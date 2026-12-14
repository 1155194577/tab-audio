// Shared by the Worker video tools and the OpenReel tab runner: pure mapping and
// compact project views, no browser or Worker APIs.

const cap = 200;
const list = (items, map) => ({ items: items.slice(0, cap).map(map), total: items.length, ...(items.length > cap ? { truncated: true } : {}) });

export function projectSummary(project, playhead = null) {
  const tracks = project?.timeline?.tracks ?? [];
  const media = new Map((project?.mediaLibrary?.items ?? []).map(item => [item.id, item]));
  const captionTracks = new Set(tracks.filter(track => track.role === "captions" || track.name === "Captions").map(track => track.id));
  const textClips = project?.textClips ?? [];
  return {
    playhead,
    duration: project?.timeline?.duration ?? 0,
    settings: project?.settings ? {
      width: project.settings.width, height: project.settings.height, frameRate: project.settings.frameRate,
    } : null,
    tracks: list(tracks, track => ({
      id: track.id, name: track.name, type: track.type,
      hidden: !!track.hidden, muted: !!track.muted, locked: !!track.locked,
    })),
    clips: list(tracks.flatMap(track => track.clips.map(clip => ({ ...clip, trackId: track.id }))), clip => ({
      clipId: clip.id, trackId: clip.trackId, mediaId: clip.mediaId ?? null,
      type: media.get(clip.mediaId)?.type ?? "clip", name: media.get(clip.mediaId)?.name ?? null,
      start: clip.startTime, duration: clip.duration, inPoint: clip.inPoint, outPoint: clip.outPoint,
      volume: clip.volume ?? null, speed: clip.speed ?? null,
    })),
    captions: list(project?.timeline?.subtitles ?? [], caption => ({
      subtitleId: caption.id, text: caption.text, start: caption.startTime, end: caption.endTime ?? caption.startTime + caption.duration,
    })),
    captionClips: list(textClips.filter(clip => captionTracks.has(clip.trackId)), clip => ({
      clipId: clip.id, trackId: clip.trackId, text: clip.text, start: clip.startTime, end: clip.startTime + clip.duration,
    })),
    text: list(textClips.filter(clip => !captionTracks.has(clip.trackId)), clip => ({
      clipId: clip.id, trackId: clip.trackId, text: clip.text, start: clip.startTime, duration: clip.duration,
    })),
  };
}

export function mediaSummary(project) {
  return list(project?.mediaLibrary?.items ?? [], item => ({
    mediaId: item.id, name: item.name, type: item.type,
    duration: item.metadata?.duration ?? 0, width: item.metadata?.width ?? 0, height: item.metadata?.height ?? 0,
    available: !!item.blob && !item.isPlaceholder,
  }));
}

const positive = value => typeof value === "number" && Number.isFinite(value) && value >= 0;

// Ctrl+I on a selected track drops this into the AI composer.
export function trackReference(track) {
  return `Track "${track.name}" (id: ${track.id}): `;
}

// Word cuts from one transcription may overlap or touch; cut each stretch once.
export function mergeWordRanges(ranges) {
  const merged = [];
  for (const { start, end } of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && start <= last.end + 1e-3) last.end = Math.max(last.end, end);
    else merged.push({ start, end });
  }
  return merged;
}

// One focused tool call becomes one or more real OpenReel tool calls.
export function timelineCalls(operation) {
  const { action, clipId } = operation ?? {};
  if (typeof clipId !== "string" || !clipId) throw new Error("clipId is required; read get_project_state for stable IDs.");
  switch (action) {
    case "split":
      if (!positive(operation.time)) throw new Error("split needs time in timeline seconds.");
      return [{ tool: "split_clip", args: { clipId, time: operation.time }, destructive: false }];
    case "trim":
      return [{ tool: "trim_clip", args: { clipId, ...(operation.inPoint === undefined ? {} : { inPoint: operation.inPoint }), ...(operation.outPoint === undefined ? {} : { outPoint: operation.outPoint }) }, destructive: false }];
    case "move":
      if (!positive(operation.startTime)) throw new Error("move needs startTime.");
      return [{ tool: "move_clip", args: { clipId, startTime: operation.startTime, ...(operation.trackId ? { trackId: operation.trackId } : {}) }, destructive: false }];
    case "delete":
      return [{ tool: "remove_clip", args: { clipId }, destructive: true }];
    case "volume":
      if (!positive(operation.volume)) throw new Error("volume needs a number from 0 to 4.");
      return [{ tool: "set_clip_volume", args: { clipId, volume: operation.volume }, destructive: false }];
    case "fade":
      return [{ tool: "set_clip_fade", args: { clipId, fadeIn: operation.fadeIn ?? 0, fadeOut: operation.fadeOut ?? 0 }, destructive: false }];
    case "cut_words": {
      if (!Array.isArray(operation.ranges) || !operation.ranges.length) throw new Error("cut_words needs ranges from transcribe_clip.");
      if (operation.ranges.some(range => !positive(range?.start) || !positive(range?.end) || !(range.end > range.start))) {
        throw new Error("Each range needs start and end, with end greater than start.");
      }
      return [{ tool: "cut_words", args: { clipId, ranges: mergeWordRanges(operation.ranges) }, destructive: true }];
    }
    default:
      throw new Error("action must be split, trim, move, delete, volume, fade or cut_words.");
  }
}

export function textCalls(operation) {
  if (operation?.subtitleId !== undefined ||
      (operation?.kind === "caption" && (operation.action === "create" || operation.clipId === undefined))) {
    return captionCalls(operation);
  }
  switch (operation?.action) {
    case "create":
      if (typeof operation.text !== "string" || !operation.text.trim() || !positive(operation.startTime) || !(operation.duration > 0)) {
        throw new Error("create needs text, startTime and duration.");
      }
      return [{ tool: "create_text_clip", args: { clip: {
        text: operation.text, startTime: operation.startTime, duration: operation.duration,
        ...(operation.trackId ? { trackId: operation.trackId } : {}),
      } }, destructive: false }];
    case "update": {
      if (typeof operation.clipId !== "string") throw new Error("update needs clipId.");
      const updates = {};
      if (operation.text !== undefined) updates.text = operation.text;
      if (operation.style !== undefined) updates.style = operation.style;
      if (operation.transform !== undefined) updates.transform = operation.transform;
      if (!Object.keys(updates).length) throw new Error("update needs text, style or transform.");
      return [{ tool: "update_text_clip", args: { clipId: operation.clipId, updates }, destructive: false }];
    }
    case "timing":
      if (typeof operation.clipId !== "string" || !positive(operation.startTime) || !(operation.duration > 0)) {
        throw new Error("timing needs clipId, startTime and duration.");
      }
      return [{ tool: "set_text_timing", args: { clipId: operation.clipId, startTime: operation.startTime, duration: operation.duration }, destructive: false }];
    case "delete":
      if (typeof operation.clipId !== "string") throw new Error("delete needs clipId.");
      return [{ tool: "remove_text_clip", args: { clipId: operation.clipId }, destructive: true }];
    default:
      throw new Error("action must be create, update, timing or delete.");
  }
}

function captionCalls({ action, subtitleId, clipId, text, startTime, duration, trackId, style, transform }) {
  if (clipId !== undefined || trackId !== undefined || style !== undefined || transform !== undefined) {
    throw new Error("Subtitle operations do not accept clipId, trackId, style or transform.");
  }
  if (action !== "create" && (typeof subtitleId !== "string" || !subtitleId)) {
    throw new Error("Caption edits need clipId or subtitleId from get_project_state.");
  }
  switch (action) {
    case "create":
    case "timing": {
      if (!positive(startTime) || !Number.isFinite(duration) || duration <= 0 || startTime + duration > 86_400) {
        throw new Error("Caption timing needs startTime and duration within 86400 seconds.");
      }
      const timing = { startTime, endTime: startTime + duration };
      if (action === "timing") return [{ tool: "update_subtitle", args: { subtitleId, ...timing }, destructive: false }];
      if (typeof text !== "string" || !text.trim()) throw new Error("Creating a caption needs text.");
      return [{ tool: "add_subtitle", args: { text, ...timing }, destructive: false }];
    }
    case "update":
      if (typeof text !== "string") throw new Error("Updating a caption needs text.");
      return [{ tool: "update_subtitle", args: { subtitleId, text }, destructive: false }];
    case "delete":
      return [{ tool: "remove_subtitle", args: { subtitleId }, destructive: true }];
    default:
      throw new Error("action must be create, update, timing or delete.");
  }
}

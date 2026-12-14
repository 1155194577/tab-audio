import { insertEditLogEvent } from "./edit-log.js";
import { collabPath, collaboratorId } from "./video-editor-collab.js";
import { textCalls, timelineCalls } from "../web/video-agent.js";

// Focused tool surface for the video editor: 7 tools instead of the editor's 50 raw ones.
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const string = (description, maxLength = 200) => ({ type: "string", minLength: 1, maxLength, description });
const integer = (minimum, maximum, description) => ({ type: "integer", minimum, maximum, description });
const number = (minimum, maximum, description) => ({ type: "number", minimum, maximum, description });
const enumType = (values, description) => ({ type: "string", enum: values, description });
const clip = string("Stable clipId from get_project_state.", 128);
const track = string("Optional target trackId for a move.", 128);

const editTimeline = object({
  operations: { type: "array", minItems: 1, maxItems: 20, items: object({
    action: enumType(["split", "trim", "move", "delete", "volume", "fade", "cut_words"], "What to do to one clip."),
    clipId: clip,
    time: number(0, 86_400, "For split: absolute timeline seconds inside the clip."),
    inPoint: number(0, 86_400, "For trim: new source in-point."),
    outPoint: number(0, 86_400, "For trim: new source out-point."),
    startTime: number(0, 86_400, "For move: new timeline start."),
    trackId: track,
    volume: number(0, 4, "For volume: 1 is unchanged, 0 is silent."),
    fadeIn: number(0, 600, "For fade: seconds."),
    fadeOut: number(0, 600, "For fade: seconds."),
    ranges: { type: "array", minItems: 1, maxItems: 20, description: "For cut_words: word ranges from transcribe_clip, in clip-segment seconds. Later clips on the track ripple left.", items: object({
      start: number(0, 86_400, "Range start, usually a word start."),
      end: number(0, 86_400, "Range end, usually the next word's start."),
    }, ["start", "end"]) },
  }, ["action", "clipId"]) },
}, ["operations"]);

const editText = object({
  operations: { type: "array", minItems: 1, maxItems: 10, items: object({
    action: enumType(["create", "update", "timing", "delete"], "Text or caption operation."),
    kind: enumType(["caption", "text"], "Use caption to create a caption. Defaults to text unless subtitleId is supplied."),
    subtitleId: string("Stable subtitleId from get_project_state for an existing caption.", 128),
    clipId: clip,
    text: string("Title, slide or caption wording.", 4000),
    startTime: number(0, 86_400, "Seconds."),
    duration: number(0.001, 86_400, "Seconds."),
    trackId: track,
    style: { type: "object", description: "Optional text style overrides (fontFamily, fontSize, color, ...)." },
    transform: { type: "object", description: "Optional transform overrides (x, y, scale, rotation, opacity)." },
  }, ["action"]) },
}, ["operations"]);

export const videoTools = [
  { name: "get_project_state", description: "Read the open project: tracks, clips with stable IDs, captions (subtitles), captionClips (generated or imported caption tracks), text/slides and the playhead. Call this before editing. When no editor tab is open it returns the last shared snapshot, marked stale.", inputSchema: object({}), readOnly: true },
  { name: "list_media", description: "List media in the library with stable mediaIds, type, duration and whether the file is available in the tab.", inputSchema: object({}), readOnly: true },
  { name: "edit_timeline", description: "Apply up to 20 timeline operations in one agent step: split, trim, move, delete, volume, fade or cut_words on a clipId. cut_words removes word ranges from one forward 1x clip (use transcribe_clip timings) and ripples later clips on that track left. Each call is one undoable step; deletes wait for the user to confirm in the tab.", inputSchema: editTimeline, readOnly: false },
  { name: "edit_text_or_slide", description: "Create, update, retime or delete overlays, slide wording and captions. Use the clipId or subtitleId returned by get_project_state for existing elements. Use kind=caption to create a caption.", inputSchema: editText, readOnly: false },
  { name: "transcribe_clip", description: "Transcribe one clip's audio with the Tab Audio speech model. Returns the text and word timings relative to the clip's in-point, ready for cut_words ranges. Charges one credit.", inputSchema: object({ clipId: clip }), readOnly: false },
  { name: "capture_frame", description: "Render one JPEG frame of the timeline at a timestamp so a vision model can see the video. Returns text stats plus an image content block.", inputSchema: object({
    time: number(0, 86_400, "Timeline seconds."), maxSize: integer(128, 1920, "Longest edge in pixels; default 768."),
  }, ["time"]), readOnly: true },
  { name: "open_export", description: "Open the export dialog in the tab after this step commits. The user chooses settings and starts the encode.", inputSchema: object({}), readOnly: false },
];

// The MCP tools/list shape (JSON Schema under inputSchema).
export const videoMcpTools = videoTools.map(({ readOnly, ...tool }) => ({
  ...tool, annotations: {
    readOnlyHint: readOnly, destructiveHint: !readOnly && tool.name.startsWith("edit_"), openWorldHint: false,
  },
}));

const define = (tools, name) => tools.find(tool => tool.name === name);
export const isVideoTool = name => !!define(videoTools, name);
export const videoToolReadOnly = name => define(videoTools, name)?.readOnly ?? false;

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function validate(schema, value, path) {
  let valid;
  if (schema.type === "object" && !schema.properties) {
    // Free-form object (style/transform overrides): the engine validates its fields.
    valid = record(value);
  } else if (schema.type === "object") {
    valid = record(value) && schema.required.every(key => Object.hasOwn(value, key)) &&
      Object.keys(value).every(key => Object.hasOwn(schema.properties, key));
    if (valid) for (const [key, item] of Object.entries(value)) validate(schema.properties[key], item, `${path}.${key}`);
  } else if (schema.type === "array") {
    valid = Array.isArray(value) && value.length >= schema.minItems && value.length <= schema.maxItems;
    if (valid) value.forEach((item, index) => validate(schema.items, item, `${path}[${index}]`));
  } else if (schema.type === "string") {
    valid = typeof value === "string" && value.length >= (schema.minLength ?? 0) &&
      value.length <= (schema.maxLength ?? Infinity) && (!schema.enum || schema.enum.includes(value));
  } else {
    valid = Number.isFinite(value) && value >= schema.minimum && value <= schema.maximum &&
      (schema.type !== "integer" || Number.isInteger(value));
  }
  if (!valid) throw new Error(`Invalid ${path}.`);
}

function tabCalls(tool, args) {
  if (tool === "edit_timeline") return args.operations.flatMap(timelineCalls);
  if (tool === "edit_text_or_slide") return args.operations.flatMap(textCalls);
  return [];
}

export function videoToolInput(tool, args) {
  const definition = define(videoTools, tool);
  if (!definition) throw new Error("Unknown tool.");
  validate(definition.inputSchema, args, "arguments");
  // Map first so a bad operation fails before anything reaches the tab.
  const calls = tabCalls(tool, args);
  switch (tool) {
    case "get_project_state": return { request: { tool: "get_project_state" }, summary: args };
    case "list_media": return { request: { tool: "list_media" }, summary: args };
    case "capture_frame": return { request: { tool: "capture_frame", time: args.time, maxSize: args.maxSize ?? 768 }, summary: { time: args.time } };
    case "transcribe_clip": return { request: { tool: "transcribe_clip", clipId: args.clipId }, summary: { clipId: args.clipId } };
    case "open_export": return { request: { tool: "open_export" }, summary: {} };
    default: return {
      request: { tool: "run_tools", calls: calls.map(({ tool: name, args: callArgs }) => ({ name, args: callArgs })), label: tool },
      summary: { operations: args.operations.map(({ action, clipId, subtitleId }) => ({ action, clipId, subtitleId })) },
    };
  }
}

// One logged tool call into the room, shared by the MCP dispatcher.
export async function runVideoTool(env, roomId, account, tool, args, tab = null) {
  if (!/^r_[a-f0-9]{32}$/.test(roomId ?? "")) return { status: 400, body: { error: `A room ID is required. Create a room in the editor at ${collabPath} first.` } };
  if (tab !== null && !/^[\w-]{1,64}$/.test(tab)) return { status: 400, body: { error: "Invalid editor tab ID." } };
  if (!isVideoTool(tool)) return { status: 400, body: { error: "Unknown tool." } };
  if (!env.VIDEO_COLLAB_ROOMS) return { status: 503, body: { error: "The video editor is unavailable in this deployment." } };
  const started = Date.now();
  const id = crypto.randomUUID();
  const log = (kind, data) => {
    if (!env.DB) return;
    return insertEditLogEvent(env.DB, `account:${account.subject}`, {
      id, surface: "video", kind, flowId: id, contextId: roomId, at: new Date(started).toISOString(),
      data: { source: "video-agent", tool, ...data },
    }).run().catch(() => {});
  };
  let input;
  try { input = videoToolInput(tool, args ?? {}); }
  catch (error) {
    await log("rejection", { error: error.message });
    return { status: 400, body: { error: error.message } };
  }
  const room = env.VIDEO_COLLAB_ROOMS.getByName(roomId);
  const response = await room.fetch(new Request("https://room/agent", {
    method: "POST", headers: { "Content-Type": "application/json", "x-agent-owner": await collaboratorId(roomId, account.subject) },
    body: JSON.stringify({ ...input.request, readOnly: videoToolReadOnly(tool), ...(tab === null ? {} : { tab }) }),
  }));
  const body = await response.json().catch(() => ({ error: "The editor room returned no answer." }));
  await log(response.ok ? "action" : "rejection", {
    ok: response.ok, error: body.error ?? null, latencyMs: Date.now() - started,
    stale: body.stale ?? false, summary: input.summary,
  });
  return { status: response.ok ? 200 : response.status, body };
}

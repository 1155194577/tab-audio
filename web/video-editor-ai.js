import { VIDEOAGENT_TOOL_NAMES } from "./video-editor-videoagent.js";

const timelineTools = new Set([
  "get_editor_state", "list_media", "list_tracks", "list_clips", "get_clip", "list_text_clips",
  "add_clip", "remove_clip", "move_clip", "trim_clip", "split_clip", "set_clip_speed",
  "set_clip_volume", "set_clip_fade", "create_text_clip", "update_text_clip",
  "set_text_timing", "remove_text_clip", "rename_track", "open_export",
  "rename_clip", "list_subtitles", "add_subtitle", "update_subtitle", "remove_subtitle",
  "merge_subtitles", "import_subtitles", "cut_words", "transcribe_clip",
  "run_shell", "write_shell_file", "copy_media_to_shell", "import_shell_file", "inspect_frames",
  "list_custom_effects", "create_custom_effect", "render_custom_effect", "add_3d_model_clip", "add_animated_map_clip",
  ...VIDEOAGENT_TOOL_NAMES,
]);

export function tabAudioTools(tools) {
  return tools.filter(tool => timelineTools.has(tool.function.name));
}

export function assertTabAudioTool(name) {
  if (!timelineTools.has(name)) throw new Error("Tab Audio AI requested an unsupported timeline tool.");
}

export const editorAIResponseTokens = 2048;
// Estimate 3 UTF-8 bytes per token and reserve room for the reply and template.
export const editorAIContextBudget = contextTokens => 3 * (contextTokens - editorAIResponseTokens - 2000);
export const editorAIRequestLimit = editorAIContextBudget(24_000);
export const editorAIMessageLimit = 128;
export const editorAIToolBatchLimit = 32;
export const editorAIImageLimit = 4;
export const editorAIImageBytes = 4 * 1024 * 1024;
export const editorAIImageTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const omittedImage = { type: "text", text: "[Earlier image omitted to fit the AI request.]" };

export const isImagePart = part => part?.type === "image_url" && typeof part.image_url?.url === "string";
export const imageCount = messages => messages.reduce((count, message) =>
  count + (Array.isArray(message?.content) ? message.content.filter(isImagePart).length : 0), 0);
export const imageBytes = messages => messages.reduce((total, message) => total + (Array.isArray(message?.content) ?
  message.content.filter(isImagePart).reduce((sum, part) => sum + byteLength(JSON.stringify(part.image_url.url)), 0) : 0), 0);

// Keep the newest images that fit; earlier ones become a short text note.
function limitImages(messages) {
  let count = 0, bytes = 0;
  const kept = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (!Array.isArray(message.content)) { kept.unshift(message); continue; }
    const content = [];
    for (let part = message.content.length - 1; part >= 0; part--) {
      const item = message.content[part];
      if (!isImagePart(item)) { content.unshift(item); continue; }
      const size = byteLength(JSON.stringify(item.image_url.url));
      if (count < editorAIImageLimit && bytes + size <= editorAIImageBytes) {
        count++;
        bytes += size;
        content.unshift(item);
      } else if (content[0] !== omittedImage) {
        content.unshift(omittedImage);
      }
    }
    kept.unshift({ ...message, content });
  }
  return kept;
}
const encoder = new TextEncoder();
const byteLength = text => encoder.encode(text).byteLength;
const jsonBytes = value => byteLength(JSON.stringify(value));
const omittedResult = "[Earlier tool result omitted to fit the AI request.]";
const omittedBytes = jsonBytes(omittedResult);
const oversizedRequest = "This AI request is too large. Send a shorter request in this chat.";
const truncationNotice = "\n[Tool result truncated. For list_text_clips, list_subtitles or detect_scenes, request a page with offset and a smaller limit.]";

function truncateResult(content, limit) {
  let start = 0;
  let end = content.length;
  const preview = length => content.slice(0, length).toWellFormed() + truncationNotice;
  if (jsonBytes(truncationNotice) > limit) return "";
  while (start < end) {
    const middle = Math.ceil((start + end) / 2);
    if (jsonBytes(preview(middle)) <= limit) start = middle;
    else end = middle - 1;
  }
  return preview(start);
}

export function pageTextClips(clips, offset = 0, limit = 20) {
  offset = Math.trunc(offset);
  limit = Math.trunc(limit);
  const nextOffset = offset + limit;
  return { clips: clips.slice(offset, nextOffset), total: clips.length,
    nextOffset: nextOffset < clips.length ? nextOffset : null };
}

function splitToolBatches(messages) {
  const split = [];
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    const calls = message.role === "assistant" ? message.tool_calls : undefined;
    if (!calls || calls.length <= editorAIToolBatchLimit) {
      split.push(message);
      continue;
    }
    const results = messages.slice(index + 1, index + 1 + calls.length);
    if (results.length !== calls.length || results.some((result, i) => result.role !== "tool" || result.tool_call_id !== calls[i].id)) {
      split.push(message);
      continue;
    }
    for (let start = 0; start < calls.length; start += editorAIToolBatchLimit) {
      const end = start + editorAIToolBatchLimit;
      split.push({ ...message, content: start ? null : message.content, tool_calls: calls.slice(start, end) },
        ...results.slice(start, end));
    }
    index += calls.length;
  }
  return split;
}

function startsUserTurn(message, index, messages) {
  return message.role === "user" && !(messages[index - 1]?.role === "tool" &&
    Array.isArray(message.content) && message.content.every(isImagePart));
}

function compactCompletedWrites(messages) {
  return messages.map((message, index) => {
    if (message.role !== "assistant" || !message.tool_calls?.some(call => call.function.name === "write_shell_file")) return message;
    const completed = new Set();
    for (let next = index + 1; messages[next]?.role === "tool"; next++) {
      completed.add(messages[next].tool_call_id);
    }
    return { ...message, tool_calls: message.tool_calls.map(call => {
      if (call.function.name !== "write_shell_file" || !completed.has(call.id)) return call;
      let args;
      try { args = JSON.parse(call.function.arguments); } catch { return call; }
      if (typeof args?.path !== "string" || typeof args.content !== "string") return call;
      const content = `[File content omitted from history: ${byteLength(args.content)} bytes.]`;
      if (jsonBytes(content) >= jsonBytes(args.content)) return call;
      const compactArgs = JSON.stringify({ path: args.path, content });
      if (jsonBytes(compactArgs) >= jsonBytes(call.function.arguments)) return call;
      return { ...call, function: { ...call.function, arguments: compactArgs } };
    }) };
  });
}

export function serializeTabAudioCompletion(input) {
  const compactResults = messages => messages.map(message => message.role === "tool" ?
    { ...message, content: omittedResult } : message);
  let messagesToSend = compactCompletedWrites(splitToolBatches(input.messages));
  while (messagesToSend.length > editorAIMessageLimit ||
      jsonBytes({ ...input, messages: compactResults(messagesToSend) }) - imageBytes(messagesToSend) > editorAIRequestLimit) {
    const nextTurn = messagesToSend.findIndex((message, index, messages) => index > 0 && startsUserTurn(message, index, messages));
    if (nextTurn < 0) throw new Error(oversizedRequest);
    messagesToSend = messagesToSend.slice(nextTurn);
  }
  const body = { ...input, messages: imageCount(messagesToSend) ? limitImages(messagesToSend) : messagesToSend };
  const limit = editorAIRequestLimit + imageBytes(body.messages);
  const full = JSON.stringify(body);
  if (byteLength(full) <= limit) return full;
  const messages = compactResults(body.messages);
  const request = { ...body, messages };
  let remaining = limit - jsonBytes(request);
  if (remaining < 0) throw new Error(oversizedRequest);
  const latestResult = messages.findLastIndex(message => message.role === "tool");
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role !== "tool") continue;
    const original = body.messages[index].content;
    const budget = remaining + omittedBytes;
    const content = jsonBytes(original) <= budget ? original :
      index === latestResult ? truncateResult(original, budget) || omittedResult : omittedResult;
    const extraBytes = jsonBytes(content) - omittedBytes;
    messages[index].content = content;
    remaining -= extraBytes;
  }
  return JSON.stringify(request);
}

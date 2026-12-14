const timelineTools = new Set([
  "get_editor_state", "list_media", "list_tracks", "list_clips", "get_clip", "list_text_clips",
  "add_clip", "remove_clip", "move_clip", "trim_clip", "split_clip", "set_clip_speed",
  "set_clip_volume", "set_clip_fade", "create_text_clip", "update_text_clip",
  "set_text_timing", "remove_text_clip", "rename_track", "open_export",
  "rename_clip", "list_subtitles", "add_subtitle", "update_subtitle", "remove_subtitle",
  "merge_subtitles", "import_subtitles", "cut_words", "transcribe_clip",
  "run_shell", "copy_media_to_shell", "import_shell_file",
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
const encoder = new TextEncoder();
const byteLength = text => encoder.encode(text).byteLength;
const jsonBytes = value => byteLength(JSON.stringify(value));
const omittedResult = "[Earlier tool result omitted to fit the AI request.]";
const omittedBytes = jsonBytes(omittedResult);
const truncationNotice = "\n[Tool result truncated. For list_text_clips or list_subtitles, request a page with offset and a smaller limit.]";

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

export function serializeTabAudioCompletion(body) {
  const full = JSON.stringify(body);
  if (byteLength(full) <= editorAIRequestLimit) return full;
  const messages = body.messages.map(message => message.role === "tool" ?
    { ...message, content: omittedResult } : message);
  const request = { ...body, messages };
  let remaining = editorAIRequestLimit - jsonBytes(request);
  if (remaining < 0) throw new Error("This AI conversation is too large. Start a new chat or shorten your request.");
  const latestResult = messages.findLastIndex(message => message.role === "tool");
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role !== "tool") continue;
    const original = body.messages[index].content;
    const budget = remaining + omittedBytes;
    const content = jsonBytes(original) <= budget ? original :
      index === latestResult ? truncateResult(original, budget) : omittedResult;
    if (!content && original) throw new Error("This AI conversation is too large. Start a new chat or shorten your request.");
    const extraBytes = jsonBytes(content) - omittedBytes;
    messages[index].content = content;
    remaining -= extraBytes;
  }
  return JSON.stringify(request);
}

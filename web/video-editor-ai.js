const timelineTools = new Set([
  "get_editor_state", "list_media", "list_tracks", "list_clips", "get_clip", "list_text_clips",
  "add_clip", "remove_clip", "move_clip", "trim_clip", "split_clip", "set_clip_speed",
  "set_clip_volume", "set_clip_fade", "create_text_clip", "update_text_clip",
  "set_text_timing", "remove_text_clip", "rename_track", "open_export",
]);

export function tabAudioTools(tools) {
  return tools.filter(tool => timelineTools.has(tool.function.name));
}

export function assertTabAudioTool(name) {
  if (!timelineTools.has(name)) throw new Error("Tab Audio AI requested an unsupported timeline tool.");
}

const toolResultLimit = 8 * 1024;
const requestLimit = 96 * 1024;
const encoder = new TextEncoder();
const jsonBytes = value => encoder.encode(JSON.stringify(value)).byteLength;
const omittedResult = "[Earlier tool result omitted to fit the AI request.]";
const omittedBytes = jsonBytes(omittedResult);

export function serializeTabAudioCompletion(body) {
  const messages = body.messages.map(message => message.role === "tool" ?
    { ...message, content: omittedResult } : message);
  const request = { ...body, messages };
  let remaining = requestLimit - jsonBytes(request);
  if (remaining < 0) throw new Error("This AI conversation is too large. Start a new chat or shorten your request.");
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role !== "tool") continue;
    const original = body.messages[index].content;
    const content = jsonBytes(original) <= toolResultLimit ? original :
      original.slice(0, 1024).toWellFormed() + "\n[Tool result truncated.]";
    const extraBytes = jsonBytes(content) - omittedBytes;
    if (extraBytes > remaining) continue;
    messages[index].content = content;
    remaining -= extraBytes;
  }
  return JSON.stringify(request);
}

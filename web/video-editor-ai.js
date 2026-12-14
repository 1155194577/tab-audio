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

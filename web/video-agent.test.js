import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { videoMcpTools, videoTools, isVideoTool, runVideoTool, videoToolInput } from "../worker/video-agent.js";
import { collaboratorId } from "../worker/video-editor-collab.js";
import { mediaSummary, mergeWordRanges, projectSummary, textCalls, timelineCalls, trackReference } from "./video-agent.js";

test("the focused surface stays small and declares read-only tools", () => {
  assert.deepEqual(videoTools.map(tool => tool.name), [
    "get_project_state", "list_media", "edit_timeline", "edit_text_or_slide",
    "transcribe_clip", "capture_frame", "open_export",
  ]);
  assert.equal(videoMcpTools.length, videoTools.length);
  assert.deepEqual(videoMcpTools.find(tool => tool.name === "get_project_state").annotations.readOnlyHint, true);
  assert.deepEqual(videoMcpTools.find(tool => tool.name === "edit_timeline").annotations.readOnlyHint, false);
  assert.equal(isVideoTool("cut_words"), false);
});

test("caption operations route to subtitle tools without changing overlay operations", () => {
  const operations = [
    { action: "create", kind: "caption", text: "Hello", startTime: 1, duration: 2 },
    { action: "update", subtitleId: "s1", text: "Hi" },
    { action: "timing", subtitleId: "s1", startTime: 2, duration: 4 },
    { action: "delete", subtitleId: "s1" },
    { action: "delete", clipId: "t1" },
  ];
  assert.deepEqual(videoToolInput("edit_text_or_slide", { operations }).request.calls, [
    { name: "add_subtitle", args: { text: "Hello", startTime: 1, endTime: 3 } },
    { name: "update_subtitle", args: { subtitleId: "s1", text: "Hi" } },
    { name: "update_subtitle", args: { subtitleId: "s1", startTime: 2, endTime: 6 } },
    { name: "remove_subtitle", args: { subtitleId: "s1" } },
    { name: "remove_text_clip", args: { clipId: "t1" } },
  ]);
  assert.throws(() => textCalls({ action: "delete", kind: "caption" }), /subtitleId/);
});

test("focused operations map to real editor tools and reject malformed input early", () => {
  assert.deepEqual(timelineCalls({ action: "split", clipId: "c1", time: 2 }), [{ tool: "split_clip", args: { clipId: "c1", time: 2 }, destructive: false }]);
  assert.deepEqual(timelineCalls({ action: "delete", clipId: "c1" }), [{ tool: "remove_clip", args: { clipId: "c1" }, destructive: true }]);
  assert.deepEqual(timelineCalls({ action: "fade", clipId: "c1", fadeIn: 1 }), [{ tool: "set_clip_fade", args: { clipId: "c1", fadeIn: 1, fadeOut: 0 }, destructive: false }]);
  assert.throws(() => timelineCalls({ action: "split", clipId: "c1" }), /split needs time/);
  assert.throws(() => timelineCalls({ action: "explode", clipId: "c1" }), /action must be/);
  assert.deepEqual(timelineCalls({ action: "cut_words", clipId: "c1", ranges: [{ start: 3, end: 4 }, { start: 1, end: 2 }, { start: 1.9, end: 2.2 }] }),
    [{ tool: "cut_words", args: { clipId: "c1", ranges: [{ start: 1, end: 2.2 }, { start: 3, end: 4 }] }, destructive: true }]);
  assert.deepEqual(mergeWordRanges([{ start: 2, end: 3 }, { start: 0, end: 1 }, { start: 1.0005, end: 1.5 }]), [{ start: 0, end: 1.5 }, { start: 2, end: 3 }]);
  assert.throws(() => timelineCalls({ action: "cut_words", clipId: "c1", ranges: [{ start: 1, end: 1 }] }), /end greater than start/);
  assert.throws(() => timelineCalls({ action: "cut_words", clipId: "c1", ranges: [{ start: 1, end: Infinity }] }), /end greater than start/);
  assert.throws(() => timelineCalls({ action: "cut_words", clipId: "c1" }), /needs ranges/);
  assert.throws(() => textCalls({ action: "update", clipId: "t1" }), /update needs text/);

  const input = videoToolInput("edit_timeline", { operations: [{ action: "trim", clipId: "c1", outPoint: 3 }] });
  assert.deepEqual(input.request, { tool: "run_tools", calls: [{ name: "trim_clip", args: { clipId: "c1", outPoint: 3 } }], label: "edit_timeline" });
  assert.throws(() => videoToolInput("edit_timeline", { operations: [] }), /Invalid arguments.operations/);
  assert.throws(() => videoToolInput("get_project_state", { extra: true }), /Invalid arguments/);
});

const project = {
  settings: { width: 1280, height: 720, frameRate: 24 },
  timeline: {
    duration: 10,
    tracks: [
      { id: "v1", name: "Video", type: "video", hidden: false, muted: false, locked: false,
        clips: [{ id: "c1", mediaId: "m1", startTime: 0, duration: 5, inPoint: 0, outPoint: 5 }] },
    ],
    subtitles: [{ id: "s1", text: "Hello", startTime: 1, endTime: 3 }],
  },
  mediaLibrary: { items: [{ id: "m1", name: "intro.mp4", type: "video", metadata: { duration: 5 }, blob: {} }] },
  textClips: [{ id: "t1", trackId: "text", text: "Title", startTime: 0, duration: 3 }],
};

test("project and media summaries keep stable IDs and stay compact", () => {
  const state = projectSummary(project, 4.5);
  assert.equal(state.playhead, 4.5);
  assert.equal(state.duration, 10);
  assert.deepEqual(state.tracks.items, [{ id: "v1", name: "Video", type: "video", hidden: false, muted: false, locked: false }]);
  assert.equal(state.clips.items[0].clipId, "c1");
  assert.equal(state.clips.items[0].name, "intro.mp4");
  assert.deepEqual(state.captions.items, [{ subtitleId: "s1", text: "Hello", start: 1, end: 3 }]);
  assert.equal(state.text.items[0].clipId, "t1");
  const media = mediaSummary(project);
  assert.deepEqual(media.items, [{ mediaId: "m1", name: "intro.mp4", type: "video", duration: 5, width: 0, height: 0, available: true }]);
  assert.equal(trackReference(project.timeline.tracks[0]), 'Track "Video" (id: v1): ');
});

test("caption track clips are discoverable and editable alongside subtitle entries", () => {
  const state = projectSummary({
    ...project,
    timeline: { ...project.timeline, tracks: [...project.timeline.tracks,
      { id: "captions", name: "Renamed captions", type: "video", role: "captions", clips: [] },
      { id: "legacy", name: "Captions", type: "video", clips: [] },
    ], subtitles: Array.from({ length: 201 }, (_, index) => ({
      ...project.timeline.subtitles[0], id: `subtitle-${index}`,
    })) },
    textClips: [...project.textClips,
      { id: "generated", trackId: "captions", text: "Generated line", startTime: 2, duration: 3 },
      { id: "imported", trackId: "legacy", text: "Imported line", startTime: 1, duration: 2 },
    ],
  });
  assert.equal(state.captions.items.length, 200);
  assert.equal(state.captions.total, 201);
  assert.equal(state.captions.truncated, true);
  assert.deepEqual(state.captionClips.items, [
    { clipId: "generated", trackId: "captions", text: "Generated line", start: 2, end: 5 },
    { clipId: "imported", trackId: "legacy", text: "Imported line", start: 1, end: 3 },
  ]);
  assert.deepEqual(state.text.items.map(clip => clip.clipId), ["t1"]);
  const [{ clipId }, { clipId: imported }] = state.captionClips.items;
  assert.deepEqual(videoToolInput("edit_text_or_slide", { operations: [
    { action: "update", kind: "caption", clipId, text: "New line" },
    { action: "timing", kind: "caption", clipId, startTime: 3, duration: 2 },
    { action: "delete", kind: "caption", clipId: imported },
  ] }).request.calls, [
    { name: "update_text_clip", args: { clipId, updates: { text: "New line" } } },
    { name: "set_text_timing", args: { clipId, startTime: 3, duration: 2 } },
    { name: "remove_text_clip", args: { clipId: imported } },
  ]);
});

test("a video tool call is forwarded to the room and logged once", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0004_edit_log.sql", import.meta.url), "utf8"));
  const DB = { prepare: sql => ({ bind: (...params) => ({ run: async () => sqlite.prepare(sql).run(...params) }) }) };
  const asked = [];
  const env = {
    DB,
    VIDEO_COLLAB_ROOMS: { getByName: name => ({ fetch: async request => {
      asked.push([name, request.headers.get("x-agent-owner"), await request.json()]);
      return Response.json({ results: [{ name: "set_clip_volume", ok: true }] });
    } }) },
  };
  const roomId = "r_" + "a".repeat(32);
  const result = await runVideoTool(env, roomId, { subject: "alice" }, "edit_timeline", { operations: [{ action: "volume", clipId: "c1", volume: 0.5 }] });
  assert.equal(result.status, 200);
  assert.deepEqual(asked, [[roomId, await collaboratorId(roomId, "alice"), { tool: "run_tools", calls: [{ name: "set_clip_volume", args: { clipId: "c1", volume: 0.5 } }], label: "edit_timeline", readOnly: false }]]);
  const [entry] = sqlite.prepare("SELECT surface, kind, context_id, data FROM edit_log").all();
  assert.equal(entry.surface, "video");
  assert.equal(entry.kind, "action");
  assert.equal(entry.context_id, roomId);
  assert.equal(JSON.parse(entry.data).tool, "edit_timeline");

  const missing = await runVideoTool(env, "", { subject: "alice" }, "get_project_state", {});
  assert.equal(missing.status, 400);
  const invalid = await runVideoTool(env, roomId, { subject: "alice" }, "edit_timeline", { operations: [{ action: "split", clipId: "c1" }] });
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.error, /split needs time/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM edit_log WHERE kind = 'rejection'").get().count, 1);
  sqlite.close();
});

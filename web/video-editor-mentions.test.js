import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeMediaMention, appendMediaMentionContext, insertMediaMention,
  labelCaptionSource, mediaMentionLabels, mentionedMedia, withoutMediaMentionContext, workspaceMentionItems,
} from "./video-editor-mentions.js";

const clip = { id: "a", name: "clip.mp4", type: "video", metadata: { duration: 12 } };
const audio = { id: "b", name: 'Voice "A".wav', type: "audio", metadata: { duration: 4 } };
const copy = { ...audio, id: "c" };
const image = { id: "d", name: "scene.png", type: "image", metadata: { duration: 0 } };

test("replaces the partial mention at the caret without changing surrounding text", () => {
  const text = "Use @clp.mov please";
  const range = activeMediaMention(text, 7);
  assert.equal(range.query, "cl");
  const inserted = insertMediaMention(text, range, "@clip.mp4");
  assert.deepEqual(inserted, { text: "Use @clip.mp4 please", caret: 14 });
  const continued = inserted.text.slice(0, inserted.caret) + "and " + inserted.text.slice(inserted.caret);
  assert.deepEqual(mentionedMedia(continued, [clip]), [clip]);
  assert.equal(activeMediaMention("person@example", 14), null);
});

test("keeps the caret on the mention's line before an existing line break", () => {
  const text = "Use @cl\nKeep this line";
  const range = activeMediaMention(text, 7);
  const inserted = insertMediaMention(text, range, "@clip.mp4");
  assert.equal(inserted.text, "Use @clip.mp4 \nKeep this line");
  assert.equal(inserted.text.slice(0, inserted.caret), "Use @clip.mp4 ");
});

test("resolves exact filenames and selected duplicate IDs only from this workspace", () => {
  const labels = mediaMentionLabels([clip, audio, copy]);
  assert.equal(labels[0].token, "@clip.mp4");
  assert.equal(labels[2].duplicate, true);
  const text = `Use ${labels[2].token} with @clip.mp4. Ignore @other.mp4 and repeat @clip.mp4.`;
  assert.deepEqual(mentionedMedia(text, [clip, audio, copy]), [copy, clip]);
  assert.deepEqual(mentionedMedia(text, [clip, copy]), [copy, clip]);
  assert.deepEqual(mentionedMedia(text, [clip, audio]), [clip]);
  assert.deepEqual(mentionedMedia('@' + JSON.stringify(audio.name), [audio, copy]), []);
  assert.deepEqual(mentionedMedia('@' + JSON.stringify(audio.name), [audio]), [audio]);
});

test("adds only referenced metadata and an optional bounded, timed transcript", async () => {
  const prompt = `Summarize @clip.mp4 and @scene.png with @${JSON.stringify(audio.name)}.`;
  const requested = [];
  const content = await appendMediaMentionContext(prompt, [clip, audio, image], file => {
    requested.push(file.id);
    if (file.id === audio.id) throw Error("Unavailable IndexedDB");
    return [{ startTime: 0, endTime: 4, text: "Opening line " + "🎬".repeat(1500) }];
  });
  assert.deepEqual(requested, ["a", "b"]);
  assert.equal(withoutMediaMentionContext(content), prompt);
  const [video, still, recording] = JSON.parse(content.split("\n").at(-1));
  assert.deepEqual({ ...video, transcript: null }, { mediaId: "a", name: "clip.mp4", type: "video", duration: 12, transcript: null });
  assert.match(video.transcript, /^0–4s: Opening line .* \[truncated\]$/u);
  assert.ok(Buffer.byteLength(video.transcript) < 2100);
  assert.ok(!video.transcript.includes("�"));
  assert.deepEqual(still, { mediaId: "d", name: "scene.png", type: "image", duration: 0 });
  assert.deepEqual(recording, { mediaId: "b", name: audio.name, type: "audio", duration: 4 });
  assert.equal(await appendMediaMentionContext("Use @missing.mp4", [clip], assert.fail), "Use @missing.mp4");
});

test("mentions imported subtitle files, caption tracks and individual cues with timeline times", async () => {
  const cue = { id: "cue-1", text: "Welcome to class", startTime: 1, endTime: 3 };
  const other = { ...cue, id: "cue-2", text: "Next slide", startTime: 4, endTime: 6, captionTrackId: "English" };
  const cues = [...labelCaptionSource([cue, other], "Lesson captions.VTT", "file-1"),
    ...labelCaptionSource([{ ...cue, id: "cue-3", text: "Different file" }], "Lesson captions.VTT", "file-2")];
  const items = workspaceMentionItems([clip], cues);
  const labels = mediaMentionLabels(items);
  const prompt = ["caption-file:file-1", "caption-track:English", "caption:cue-1"]
    .map(id => labels.find(({ file }) => file.id === id).token).join(" ");
  assert.match(prompt, /#"caption-file:file-1"/);
  const content = await appendMediaMentionContext(prompt, items, assert.fail);
  assert.equal(withoutMediaMentionContext(content), prompt);
  const [file, track, caption] = JSON.parse(content.split("\n").at(-1));
  assert.equal(file.name, "Lesson captions.VTT");
  assert.equal(file.captionFileId, "file-1");
  assert.equal(file.cueCount, 2);
  assert.match(file.transcript, /\[cue-1; track: default\] 1–3s: Welcome to class/u);
  assert.doesNotMatch(file.transcript, /Different file/u);
  assert.equal(track.captionTrackId, "English");
  assert.match(track.transcript, /\[cue-2; track: English\] 4–6s: Next slide/u);
  assert.equal(caption.subtitleId, "cue-1");
  assert.equal(caption.captionTrackId, "");
});

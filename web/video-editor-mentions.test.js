import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeMediaMention, appendMediaMentionContext, insertMediaMention,
  mediaMentionLabels, mentionedMedia, withoutMediaMentionContext,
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

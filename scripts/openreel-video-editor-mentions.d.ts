import type { MediaItem, Subtitle } from "@openreel/core";

type MentionRange = { start: number; end: number };
type CaptionMention = {
  id: string;
  name: string;
  type: "caption file" | "caption track" | "caption";
  captionFileId?: string;
  captionTrackId?: string;
  subtitleId?: string;
  cues: Subtitle[];
};
type WorkspaceMention = (MediaItem & { captionTrackId?: never; subtitleId?: never }) | CaptionMention;

export function activeMediaMention(text: string, caret: number): (MentionRange & { query: string }) | null;
export function insertMediaMention(text: string, range: MentionRange, token: string): { text: string; caret: number };
export function mediaMentionLabels<T extends { id: string; name: string }>(files: readonly T[]): {
  file: T;
  duplicate: boolean;
  token: string;
}[];
export function workspaceMentionItems(media: readonly MediaItem[], subtitles?: readonly Subtitle[]): WorkspaceMention[];
export function labelCaptionSource(subtitles: Subtitle[], name: string | undefined, id: string): Subtitle[];
export function appendMediaMentionContext(
  text: string,
  files: readonly WorkspaceMention[],
  readCues: (media: MediaItem) => Promise<readonly Pick<Subtitle, "startTime" | "endTime" | "text">[] | undefined>,
): Promise<string>;

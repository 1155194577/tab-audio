import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@openreel/core";
import { useProjectStore } from "../stores/project-store";
import { captureVideoAgentTimeline } from "./TabAudioVideoAgent";

const source: MediaItem = {
  id: "source", name: "source.mp4", type: "video", blob: new Blob(["video"]), fileHandle: null,
  thumbnailUrl: null, waveformData: null,
  metadata: { duration: 4, width: 640, height: 360, frameRate: 24, codec: "avc", sampleRate: 48000, channels: 2, fileSize: 5 },
};

describe("VideoAgent timeline edits", () => {
  beforeEach(() => {
    useProjectStore.getState().createNewProject("VideoAgent");
    const { project } = useProjectStore.getState();
    useProjectStore.setState({ project: { ...project, mediaLibrary: { items: [source, { ...source, id: "local-only" }] } } });
  });
  afterEach(() => vi.restoreAllMocks());

  it.each(["shots", "markers"])("commits %s without a media-library replacement", async kind => {
    const execute = vi.spyOn(useProjectStore.getState(), "executeAction");
    const timeline = captureVideoAgentTimeline(source, new AbortController().signal);
    if (kind === "shots") await timeline.addShots([{ start: 1, end: 2, duration: 1 }]);
    else await timeline.addMarkers([0.5]);
    expect(execute).toHaveBeenCalledOnce();
    const [action] = execute.mock.calls[0];
    expect(action.type).toBe("project/applyEditSnapshot");
    expect(action.params.snapshot).not.toHaveProperty("mediaLibrary");
    expect(action.params.mediaReferences).toEqual(kind === "shots" ? [expect.objectContaining({ id: "source" })] : []);
    expect(useProjectStore.getState().project.mediaLibrary.items.map(item => item.id)).toEqual(["source", "local-only"]);
  });

  it("places subclip shots in source time and offsets beat markers from the In point", async () => {
    const subclip = { ...source, id: "subclip", subclip: { parentId: source.id, inPoint: 1, outPoint: 3, restrictTrims: true } };
    const { project } = useProjectStore.getState();
    useProjectStore.setState({ project: { ...project, mediaLibrary: { items: [source, subclip] } } });
    const signal = new AbortController().signal;
    await captureVideoAgentTimeline(subclip, signal).addShots([{ start: 1, end: 2, duration: 1 }]);
    await captureVideoAgentTimeline(subclip, signal).addMarkers([1.5]);
    const { timeline } = useProjectStore.getState().project;
    expect(timeline.tracks.flatMap(track => track.clips)).toEqual([
      expect.objectContaining({ mediaId: "subclip", inPoint: 1, outPoint: 2, startTime: 0 }),
    ]);
    expect(timeline.markers).toEqual([expect.objectContaining({ time: 0.5 })]);
    expect(() => captureVideoAgentTimeline({ ...subclip, subclip: { ...subclip.subclip, inPoint: 0 } }, signal)).toThrow(/source changed/);
  });
});

import "../test/install-local-storage-mock";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Track } from "@openreel/core";
import { ensureSequences } from "@openreel/core/timeline/sequences";
import { CONTINUE_PROMPT, useChatStore } from "../stores/chat-store";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { serializeProjectForAutoSave } from "./auto-save";
import {
  deleteTimelineTask, projectTimelineTasks, runTimelineTasks, saveTimelineTask,
  timelineTaskContext, timelineTaskRange, timelineTaskSequenceId, useTimelineTaskQueue,
} from "./tab-audio-timeline-tasks";

const { runTurn } = vi.hoisted(() => ({ runTurn: vi.fn() }));
vi.mock("../stores/ai-connection-store", () => ({
  useAIConnectionStore: { getState: () => ({
    managedStatus: "ready", provider: "compatible", model: "Tab Audio AI",
    baseUrl: "https://tab-audio.example/api/video-editor-ai", apiKey: "",
  }) },
}));
vi.mock("./tab-audio-ai", async (importOriginal) => ({
  ...await importOriginal<typeof import("./tab-audio-ai")>(),
  isTabAudioAI: (url: string) => url === "https://tab-audio.example/api/video-editor-ai",
}));
vi.mock("./agent/chat-runtime", () => ({
  runTurn,
  runExclusive: (run: () => Promise<unknown>) => run(),
  makeDirectBYOKClient: () => ({}),
  validateAIEndpoint: (url: string) => url,
  EditingSession: class { committed = false; },
  editingToolDefs: () => [],
  editingToolReadOnly: () => false,
  editingToolRequiresConfirm: () => false,
  executeEditingTool: vi.fn(),
  EDITING_SYSTEM: "",
}));

const track = { id: "v1", clips: [
  { id: "before", startTime: 0, duration: 2 },
  { id: "overlap", startTime: 1, duration: 4 },
  { id: "after", startTime: 4, duration: 2 },
] } as Track;
const project = (): Project => {
  const base = createEmptyProject("Task test");
  return { ...base, timeline: { ...base.timeline, tracks: [track], duration: 6 } };
};
const tasks = () => projectTimelineTasks(useProjectStore.getState().project);
const range = { start: 2, end: 4 };
const sendChat = useChatStore.getState().send;

describe("timeline tasks", () => {
  beforeEach(() => {
    useProjectStore.setState({ project: project(), hasOpenProject: true });
    useChatStore.getState().reset();
    vi.restoreAllMocks();
    useChatStore.setState({ send: sendChat });
  });

  it("uses marked In/Out first or falls back to the bounds of selected clips", () => {
    const source = project();
    expect(timelineTaskRange(source, 2, 4, ["overlap"])).toEqual(range);
    expect(timelineTaskRange(source, 0, 0, ["overlap", "after"])).toEqual({ start: 1, end: 6 });
    expect(timelineTaskRange(source, 0, 0, [])).toBeNull();
    const context = timelineTaskContext(source, range);
    expect(context).toContain("start=2, end=4");
    expect(context).toContain('"id":"overlap"');
    expect(context).not.toMatch(/"id":"(before|after)"/);
  });

  it("creates, updates and deletes sequence tasks, retaining them in project saves", () => {
    expect(saveTimelineTask(range, "  ")).toBe(false);
    expect(saveTimelineTask(range, "Add a title")).toBe(true);
    const id = tasks()[0].id;
    expect(saveTimelineTask({ start: 0, end: 2 }, "Remove the title", id)).toBe(true);
    const saved: Project = JSON.parse(serializeProjectForAutoSave(useProjectStore.getState().getFullProject()));
    expect(projectTimelineTasks(saved)).toEqual([
      expect.objectContaining({ id, start: 0, end: 2, instruction: "Remove the title", status: "pending" }),
    ]);
    deleteTimelineTask(id);
    expect(tasks()).toEqual([]);
  });

  it("keeps first-sequence tasks attached after a fresh project's sequence is initialized", () => {
    expect(useProjectStore.getState().project.activeSequenceId).toBeUndefined();
    saveTimelineTask(range, "New task");
    const before = useProjectStore.getState().project;
    const saved = JSON.parse(serializeProjectForAutoSave(before));
    const reopened = ensureSequences({
      ...saved,
      tabAudioTimelineTasks: [...saved.tabAudioTimelineTasks, { ...tasks()[0], id: "legacy", sequenceId: null }],
    });
    expect(tasks()[0].sequenceId).toBe(reopened.activeSequenceId);
    expect(projectTimelineTasks(reopened).map(task => task.sequenceId)).toEqual([
      timelineTaskSequenceId(reopened), timelineTaskSequenceId(reopened),
    ]);
  });

  it("processes tasks one at a time and records success or failure from the existing chat turn", async () => {
    saveTimelineTask(range, "First");
    saveTimelineTask(range, "Second");
    const [first, second] = tasks();
    let finish!: () => void;
    const send = vi.spyOn(useChatStore.getState(), "send")
      .mockImplementationOnce(async (_text, _images, scope) => {
        expect(scope?.context()).toContain('"id":"overlap"');
        await new Promise<void>(resolve => { finish = resolve; });
        scope?.complete(null);
      })
      .mockImplementationOnce(async (_text, _images, scope) => {
        scope?.complete("AI unavailable");
      });
    const batch = runTimelineTasks();
    await runTimelineTasks(second.id);
    expect(useTimelineTaskQueue.getState().batch?.runningId).toBe(first.id);
    expect(send).toHaveBeenCalledTimes(1);
    expect(saveTimelineTask(range, "Cannot edit while running", first.id)).toBe(false);
    finish();
    await batch;
    expect(send.mock.calls.map(([text]) => text)).toEqual(["Timeline task: First", "Timeline task: Second"]);
    expect(tasks().map(({ status, error }) => [status, error])).toEqual([["done", undefined], ["failed", "AI unavailable"]]);
    expect(useTimelineTaskQueue.getState().batch).toBeNull();
  });

  it("does not send the next task when the user switches sequences", async () => {
    saveTimelineTask(range, "First");
    saveTimelineTask(range, "Second");
    const send = vi.spyOn(useChatStore.getState(), "send").mockImplementation(async (_text, _images, scope) => {
      const current = useProjectStore.getState().project;
      useProjectStore.setState({ project: { ...current, activeSequenceId: "other" } });
      expect(scope?.isCurrent()).toBe(false);
      scope?.complete("Sequence changed");
    });
    await runTimelineTasks();
    expect(send).toHaveBeenCalledTimes(1);
    expect(tasks().map(task => task.status)).toEqual(["failed", "pending"]);
  });

  it("halts Run all on cancellation and leaves unfinished tasks available to run", async () => {
    saveTimelineTask(range, "First");
    saveTimelineTask(range, "Second");
    const send = vi.spyOn(useChatStore.getState(), "send").mockImplementation(async (_text, _images, scope) => {
      scope?.complete("The AI turn was cancelled.", true);
    });
    await runTimelineTasks();
    expect(send).toHaveBeenCalledTimes(1);
    expect(tasks().map(task => task.status)).toEqual(["pending", "pending"]);
    expect(useTimelineTaskQueue.getState().batch).toBeNull();
  });

  it("records a recovered task's new result and disallows resuming an edited task", async () => {
    saveTimelineTask(range, "Add a title");
    const task = tasks()[0];
    const send = vi.spyOn(useChatStore.getState(), "send").mockImplementation(async (_text, _images, scope) => {
      scope?.complete("Step limit");
    });
    await runTimelineTasks(task.id);
    const scope = send.mock.calls[0][2];
    expect(tasks()[0].status).toBe("failed");
    expect(scope?.resume?.()).toBe(true);
    expect(useTimelineTaskQueue.getState().batch?.runningId).toBe(task.id);
    scope?.complete(null);
    expect(tasks()[0].status).toBe("done");
    expect(useTimelineTaskQueue.getState().batch).toBeNull();
    expect(saveTimelineTask(range, "Different instruction", task.id)).toBe(true);
    expect(scope?.resume?.()).toBe(false);
  });

  it("finishes Keep going with the original range and releases the queue even when chat storage is full", async () => {
    saveTimelineTask(range, "Add a title");
    const id = tasks()[0].id;
    const result = { messages: [], text: "", toolCalls: 0, usage: { inputTokens: 0, outputTokens: 0 } };
    runTurn.mockResolvedValueOnce({ ...result, stoppedReason: "max_steps", committed: false });
    runTurn.mockResolvedValueOnce({ ...result, stoppedReason: "end_turn", committed: true, text: "Done" });
    await runTimelineTasks(id);
    expect(tasks()[0]).toMatchObject({ status: "failed", error: expect.stringContaining("step limit") });
    const save = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
      throw new DOMException("Storage is full", "QuotaExceededError");
    });
    await useChatStore.getState().send(CONTINUE_PROMPT);
    expect(save).toHaveBeenCalledWith("openreel-ai-chat-history", expect.any(String));
    expect(runTurn.mock.calls[1]?.[0].messages.at(-1)?.content).toContain("start=2, end=4");
    expect(useTimelineTaskQueue.getState().batch).toBeNull();
    expect(tasks()[0]).toMatchObject({ id, status: "done" });
  });
});

import type { Project, TimelineAITask } from "@openreel/core";
import { MAIN_SEQUENCE_ID } from "@openreel/core/timeline/sequences";
import { create } from "zustand";
import { useAIConnectionStore } from "../stores/ai-connection-store";
import { useChatStore } from "../stores/chat-store";
import { useProjectStore } from "../stores/project-store";
import { getTimelineItemRanges } from "../utils/timeline-item-actions";

export type TaskRange = Pick<TimelineAITask, "start" | "end">;
const noTasks: readonly TimelineAITask[] = [];
type Batch = { projectId: string; sequenceId: string; runningId: string | null };
export const useTimelineTaskQueue = create<{ batch: Batch | null }>(() => ({ batch: null }));

function validRange(start: number, end: number): boolean {
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start;
}

export function timelineTaskSequenceId(project: Project): string {
  return project.activeSequenceId ?? MAIN_SEQUENCE_ID;
}

export function projectTimelineTasks(project: Project): readonly TimelineAITask[] {
  const tasks = project.tabAudioTimelineTasks;
  if (!Array.isArray(tasks)) return noTasks;
  return tasks.filter((task) => task && typeof task.id === "string" &&
    (task.sequenceId === null || typeof task.sequenceId === "string") &&
    typeof task.instruction === "string" && validRange(task.start, task.end) &&
    ["pending", "done", "failed"].includes(task.status) &&
    (task.error === undefined || typeof task.error === "string"))
    .map(task => task.sequenceId === null ? { ...task, sequenceId: MAIN_SEQUENCE_ID } : task);
}

export function timelineTaskRange(project: Project, start: number, end: number, selectedIds: readonly string[]): TaskRange | null {
  end = Math.min(end, project.timeline.duration);
  if (validRange(start, end)) return { start, end };
  if (!selectedIds.length) return null;
  const selection = new Set(selectedIds);
  const items = getTimelineItemRanges(project).filter(item => selection.has(item.id));
  if (!items.length) return null;
  start = Math.min(...items.map(item => item.startTime));
  end = Math.max(...items.map(item => item.startTime + item.duration));
  return validRange(start, end) ? { start, end } : null;
}

export function timelineTaskContext(project: Project, { start, end }: TaskRange): string {
  const overlapping = getTimelineItemRanges(project)
    .filter(item => item.startTime < end && item.startTime + item.duration > start)
    .map(({ id, trackId, startTime, duration, kind }) => ({ id, trackId, startTime, endTime: startTime + duration, kind }));
  return [
    `Timeline task range (absolute timeline seconds): start=${start}, end=${end}.`,
    "Apply the instruction only to this range. If a clip straddles it, preserve the portions outside it. Do not carry out earlier tasks again.",
    `Overlapping clips at task start: ${JSON.stringify(overlapping)}`,
  ].join("\n");
}

function writeTasks(tasks: readonly TimelineAITask[]) {
  const state = useProjectStore.getState();
  useProjectStore.setState({ project: { ...state.project, tabAudioTimelineTasks: tasks } });
}

export function saveTimelineTask(range: TaskRange, instruction: string, id?: string): boolean {
  const { project, hasOpenProject } = useProjectStore.getState();
  const sequenceId = timelineTaskSequenceId(project);
  const tasks = projectTimelineTasks(project);
  instruction = instruction.trim();
  if (!hasOpenProject || !instruction || !validRange(range.start, range.end) ||
    (id && (!tasks.some(task => task.id === id && task.sequenceId === sequenceId) || isTaskRunning(project.id, id)))) return false;
  const task: TimelineAITask = { id: id ?? crypto.randomUUID(), sequenceId, start: range.start, end: range.end, instruction, status: "pending" };
  writeTasks(id ? tasks.map(item => item.id === id ? task : item) : [...tasks, task]);
  return true;
}

export function deleteTimelineTask(id: string) {
  const { hasOpenProject, project } = useProjectStore.getState();
  if (!hasOpenProject || isTaskRunning(project.id, id)) return;
  const tasks = projectTimelineTasks(project);
  const remaining = tasks.filter(task => task.id !== id || task.sequenceId !== timelineTaskSequenceId(project));
  if (tasks.length !== remaining.length) writeTasks(remaining);
}

function isTaskRunning(projectId: string, id: string) {
  const { batch } = useTimelineTaskQueue.getState();
  return batch?.projectId === projectId && batch.runningId === id;
}

export function chatIsBusy(status: string) {
  return status === "running" || status === "awaiting_confirm";
}

export async function runTimelineTasks(id?: string) {
  const owner = useProjectStore.getState();
  const { id: projectId } = owner.project;
  const sequenceId = timelineTaskSequenceId(owner.project);
  const sameProject = () => {
    const state = useProjectStore.getState();
    return state.hasOpenProject && state.project.id === projectId && state.actionExecutor === owner.actionExecutor;
  };
  const isCurrent = () => sameProject() && timelineTaskSequenceId(useProjectStore.getState().project) === sequenceId;
  if (!owner.hasOpenProject || useTimelineTaskQueue.getState().batch || chatIsBusy(useChatStore.getState().status) ||
    useAIConnectionStore.getState().managedStatus !== "ready") return;
  const ids = projectTimelineTasks(owner.project).filter(task => task.sequenceId === sequenceId &&
    (id ? task.id === id : task.status !== "done")).map(task => task.id);
  if (!ids.length) return;

  useTimelineTaskQueue.setState({ batch: { projectId, sequenceId, runningId: null } });
  try {
    for (const taskId of ids) {
      if (!isCurrent()) break;
      const task = projectTimelineTasks(useProjectStore.getState().project).find(item => item.id === taskId);
      if (!task) continue;
      useTimelineTaskQueue.setState({ batch: { projectId, sequenceId, runningId: taskId } });
      let error: string | null = "The AI turn did not complete.";
      let cancelled = false;
      let resuming = false;
      let recoveryTask: TimelineAITask | undefined;
      const recordResult = (result: string | null) => {
        if (!sameProject()) return;
        const tasks = projectTimelineTasks(useProjectStore.getState().project);
        const current = tasks.find(item => item.id === taskId);
        if (!current) return;
        const updated: TimelineAITask = { ...current, status: result === null ? "done" : "failed", error: result ?? undefined };
        recoveryTask = updated;
        writeTasks(tasks.map(item => item.id === taskId ? updated : item));
      };
      try {
        await useChatStore.getState().send(`Timeline task: ${task.instruction}`, [], {
          isCurrent,
          context: () => timelineTaskContext(useProjectStore.getState().getFullProject(), task),
          resume: () => {
            if (!recoveryTask || useTimelineTaskQueue.getState().batch ||
                !projectTimelineTasks(useProjectStore.getState().project).includes(recoveryTask)) return false;
            resuming = true;
            useTimelineTaskQueue.setState({ batch: { projectId, sequenceId, runningId: taskId } });
            return true;
          },
          complete: (result, stopped = false) => {
            if (!resuming) {
              error = result;
              cancelled = stopped;
              return;
            }
            try {
              if (!stopped) recordResult(result);
            } finally {
              useTimelineTaskQueue.setState({ batch: null });
            }
          },
        });
      } catch (reason) {
        if (reason instanceof Error) error = reason.message;
      }
      if (cancelled) break;
      recordResult(error);
    }
  } finally {
    useTimelineTaskQueue.setState({ batch: null });
  }
}

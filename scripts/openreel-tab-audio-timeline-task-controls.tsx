import { useMemo, useState } from "react";
import type { Project, TimelineAITask } from "@openreel/core";
import { useT } from "@openreel/i18n/react";
import { useAIConnectionStore, hydrateAIConnection } from "../../../stores/ai-connection-store";
import { useChatStore } from "../../../stores/chat-store";
import { useTimelineStore } from "../../../stores/timeline-store";
import { formatFrameTimecode } from "../../../utils/frame-timecode";
import { tabAudioAccountError, tabAudioSignInMessage } from "../../../services/tab-audio-ai";
import {
  chatIsBusy, deleteTimelineTask, projectTimelineTasks, runTimelineTasks,
  saveTimelineTask, timelineTaskRange, timelineTaskSequenceId, useTimelineTaskQueue, type TaskRange,
} from "../../../services/tab-audio-timeline-tasks";
import { TaskPanel, TaskRangeBar } from "../../../services/tab-audio-timeline-task-ui";

const statusLabels = { pending: "Pending", running: "Running", done: "Done", failed: "Failed" } as const;

function useSequenceTasks(project: Project) {
  const sequenceId = timelineTaskSequenceId(project);
  const tasks = useMemo(() => projectTimelineTasks(project).filter(task => task.sequenceId === sequenceId), [project, sequenceId]);
  const runningId = useTimelineTaskQueue(({ batch }) =>
    batch?.projectId === project.id && batch?.sequenceId === sequenceId ? batch.runningId : null);
  return { tasks, runningId };
}

export function TimelineTasks({ project, selectedIds }: { project: Project; selectedIds: readonly string[] }) {
  const t = useT();
  const { tasks, runningId } = useSequenceTasks(project);
  const batchActive = useTimelineTaskQueue(state => state.batch !== null);
  const busy = useChatStore(state => chatIsBusy(state.status));
  const managedStatus = useAIConnectionStore(state => state.managedStatus);
  const inPoint = useTimelineStore(state => state.loopStart);
  const outPoint = useTimelineStore(state => state.loopEnd);
  const selectedRange = useMemo(() => timelineTaskRange(project, inPoint, outPoint, selectedIds), [project, inPoint, outPoint, selectedIds]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<(TaskRange & { id?: string; instruction: string }) | null>(null);
  const labelRange = ({ start, end }: TaskRange) =>
    `${formatFrameTimecode(start, project.settings.frameRate)} – ${formatFrameTimecode(end, project.settings.frameRate)}`;
  const canRun = !busy && !batchActive && managedStatus === "ready";
  const add = () => {
    if (selectedRange) setDraft({ ...selectedRange, instruction: "" });
  };
  const edit = ({ id, start, end, instruction }: TimelineAITask) => setDraft({ id, start, end, instruction });
  return <TaskPanel
    open={open} onToggle={() => setOpen(!open)}
    tasks={tasks.map(task => ({ ...task, range: labelRange(task), statusLabel: t(statusLabels[task.id === runningId ? "running" : task.status]) }))}
    runningId={runningId} canRun={canRun} canAdd={Boolean(selectedRange)}
    draft={draft && { ...draft, range: labelRange(draft) }} onAdd={add} onEdit={edit} onDelete={deleteTimelineTask}
    onInstruction={(instruction: string) => setDraft(current => current && { ...current, instruction })}
    onUseRange={() => { if (selectedRange) setDraft(current => current && { ...current, ...selectedRange }); }}
    onSave={() => { if (draft && saveTimelineTask(draft, draft.instruction, draft.id)) setDraft(null); }}
    onCancel={() => setDraft(null)} onRun={(id: string) => void runTimelineTasks(id)} onRunAll={() => void runTimelineTasks()}
    accountNotice={managedStatus === "ready" ? null : t(managedStatus === "checking" ? "Checking Tab Audio sign-in…" :
      managedStatus === "failed" ? tabAudioAccountError : tabAudioSignInMessage)}
    onAccountRetry={managedStatus === "failed" ? () => void hydrateAIConnection() : undefined}
    labels={{
      title: t("Timeline tasks"), add: t("Add task"), empty: t("No tasks for this sequence yet."), close: t("Close"),
      hint: t("Mark In and Out (I and O) or select clips to set a task range."),
      instruction: t("Instruction"), edit: t("Edit"), delete: t("Delete"), run: t("Run"),
      runAll: t("Run all"), save: t("Save task"), cancel: t("Cancel"),
      useRange: t("Use current range"), retry: t("Retry"),
    }}
  />;
}

export function TimelineTaskMarkers({ project, pixelsPerSecond }: { project: Project; pixelsPerSecond: number }) {
  const { tasks, runningId } = useSequenceTasks(project);
  return tasks.map(task => <TaskRangeBar key={task.id} instruction={task.instruction}
    left={task.start * pixelsPerSecond} width={(task.end - task.start) * pixelsPerSecond}
    status={task.id === runningId ? "running" : task.status}
  />);
}

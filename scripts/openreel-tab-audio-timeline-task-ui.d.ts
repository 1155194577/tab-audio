import type { ReactElement } from "react";
import type { TimelineAITask } from "@openreel/core";

export function TaskPanel(props: {
  open: boolean;
  onToggle: () => void;
  tasks: readonly (TimelineAITask & { range: string; statusLabel: string })[];
  runningId: string | null;
  canRun: boolean;
  canAdd: boolean;
  draft: { id?: string; instruction: string; range: string } | null;
  accountNotice: string | null;
  onAccountRetry?: () => void;
  labels: Record<"title" | "add" | "empty" | "hint" | "instruction" | "edit" | "delete" |
    "run" | "runAll" | "save" | "cancel" | "useRange" | "retry" | "close", string>;
  onAdd: () => void;
  onEdit: (task: TimelineAITask) => void;
  onDelete: (id: string) => void;
  onInstruction: (instruction: string) => void;
  onUseRange: () => void;
  onSave: () => void;
  onCancel: () => void;
  onRun: (id: string) => void;
  onRunAll: () => void;
}): ReactElement;

export function TaskRangeBar(props: {
  instruction: string;
  left: number;
  width: number;
  status: TimelineAITask["status"] | "running";
}): ReactElement;

import React, { useId } from "react";
import { Box, Button, Chip, Paper, Stack, TextField, Typography } from "@mui/material";

const statusColor = { pending: "#818cf8", running: "#38bdf8", done: "#34d399", failed: "#fb7185" };
const buttonStyle = { color: "inherit", textTransform: "none", fontSize: 12, minWidth: 0 };

export function TaskPanel({
  open, onToggle, tasks, runningId, canRun, canAdd, draft, accountNotice, onAccountRetry, labels,
  onAdd, onEdit, onDelete, onInstruction, onUseRange, onSave, onCancel, onRun, onRunAll,
}) {
  const panelId = useId();
  const titleId = useId();
  const running = Boolean(runningId);
  return <>
    <Box sx={{ flexShrink: 0, display: "flex", justifyContent: "flex-end", pr: 1, borderBottom: "1px solid var(--border)" }}>
      <Button size="small" sx={buttonStyle} aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
        {labels.title}{tasks.length ? ` (${tasks.length})` : ""}
      </Button>
    </Box>
    {open && <Paper component="section" aria-labelledby={titleId} id={panelId} elevation={8} sx={{
      position: "absolute", top: 0, right: 0, zIndex: 61, width: "min(380px, 100%)", maxHeight: "100%",
      overflowY: "auto", boxSizing: "border-box", p: 1.5, border: "1px solid var(--border)",
      color: "var(--fg)", backgroundColor: "var(--bg-1)", backgroundImage: "none",
    }}>
      <Stack gap={1}>
        <Stack direction="row" gap={0.5} alignItems="center" justifyContent="space-between">
          <Typography id={titleId} component="h2" sx={{ fontSize: 14, fontWeight: 650, mr: "auto" }}>{labels.title}</Typography>
          <Button size="small" sx={buttonStyle} disabled={!canRun || tasks.every(task => task.status === "done")} onClick={onRunAll}>{labels.runAll}</Button>
          <Button size="small" sx={buttonStyle} onClick={onToggle}>{labels.close}</Button>
        </Stack>
        {accountNotice && <Typography variant="caption" role="status">{accountNotice} {onAccountRetry && <Button size="small" sx={buttonStyle} onClick={onAccountRetry}>{labels.retry}</Button>}</Typography>}
        <Typography variant="caption">{labels.hint}</Typography>
        {draft ? <Stack component="form" gap={0.75} onSubmit={event => { event.preventDefault(); onSave(); }}>
          <Stack direction="row" gap={0.5} alignItems="center" justifyContent="space-between">
            <Typography component="time" variant="caption">{draft.range}</Typography>
            <Button size="small" sx={buttonStyle} disabled={!canAdd} onClick={onUseRange}>{labels.useRange}</Button>
          </Stack>
          <TextField autoFocus fullWidth size="small" multiline minRows={2} maxRows={5} label={labels.instruction}
            sx={{ "& .MuiInputBase-root, & .MuiInputLabel-root": { color: "inherit" }, "& .MuiOutlinedInput-notchedOutline": { borderColor: "var(--border)" } }}
            value={draft.instruction} onChange={event => onInstruction(event.target.value)} />
          <Stack direction="row" gap={0.5} justifyContent="flex-end">
            <Button size="small" sx={buttonStyle} onClick={onCancel}>{labels.cancel}</Button>
            <Button size="small" variant="contained" type="submit" disabled={!draft.instruction.trim() || (running && runningId === draft.id)}>{labels.save}</Button>
          </Stack>
        </Stack> : <Button size="small" variant="outlined" sx={{ ...buttonStyle, alignSelf: "flex-start" }} disabled={!canAdd} onClick={onAdd}>{labels.add}</Button>}
        {!tasks.length && !draft && <Typography variant="caption">{labels.empty}</Typography>}
        <Stack component="ul" gap={0.75} sx={{ listStyle: "none", m: 0, p: 0 }}>
          {tasks.map(task => {
            const active = task.id === runningId;
            return <Box component="li" key={task.id} sx={{ p: 1, border: "1px solid var(--border)", borderRadius: 1 }}>
              <Stack direction="row" gap={0.5} alignItems="center" justifyContent="space-between">
                <Typography component="time" variant="caption">{task.range}</Typography>
                <Chip size="small" variant="outlined" label={task.statusLabel}
                  sx={{ height: 21, color: "inherit", borderColor: statusColor[active ? "running" : task.status] }} />
              </Stack>
              <Typography sx={{ fontSize: 13, overflowWrap: "anywhere", whiteSpace: "pre-wrap", py: 0.5 }}>{task.instruction}</Typography>
              {task.error && !active && <Typography variant="caption" role="status" sx={{ overflowWrap: "anywhere", color: statusColor.failed }}>{task.error}</Typography>}
              <Stack direction="row" gap={0.5}>
                <Button size="small" sx={buttonStyle} disabled={!canRun} onClick={() => onRun(task.id)}>{labels.run}</Button>
                <Button size="small" sx={buttonStyle} disabled={active} onClick={() => onEdit(task)}>{labels.edit}</Button>
                <Button size="small" sx={buttonStyle} disabled={active} onClick={() => { onDelete(task.id); if (draft?.id === task.id) onCancel(); }}>{labels.delete}</Button>
              </Stack>
            </Box>;
          })}
        </Stack>
      </Stack>
    </Paper>}
  </>;
}

export function TaskRangeBar({ instruction, left, width, status }) {
  return <Box role="img" aria-label={instruction} data-timeline-task-range={status} sx={{
    position: "absolute", bottom: 0, height: 4, pointerEvents: "none", zIndex: 21,
    left, width, minWidth: 2, boxSizing: "border-box", backgroundColor: statusColor[status],
    borderInline: "1px solid var(--bg-1)",
  }} />;
}

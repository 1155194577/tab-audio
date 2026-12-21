import { useEffect, useState } from "react";
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Divider, Stack, Tab, Tabs, TextField, Typography,
} from "@mui/material";
import {
  createCustomSkill, createWorkspace, deleteCustomSkill, deleteWorkspace, getActiveWorkspace, getAllSkills,
  getWorkspaces, setActiveWorkspace, subscribeWorkspaces, updateCustomSkill, updateWorkspace,
} from "./video-editor-workspaces.js";

const emptyWorkspace = { name: "", description: "", brandNotes: "", instructions: "", references: [], skillIds: [] };
const emptySkill = { name: "", category: "", summary: "", instructions: "" };
const toggleId = (ids, id) => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id];
const readState = () => ({ workspaces: getWorkspaces(), active: getActiveWorkspace(), skills: getAllSkills() });

function DraftField({ draft, setDraft, field, ...props }) {
  return <TextField size="small" fullWidth {...props} value={draft[field] ?? ""}
    onChange={event => setDraft({ ...draft, [field]: event.target.value })} />;
}

function WorkspaceForm({ draft, setDraft, skills, onSave, onCancel }) {
  const setReference = (id, field, value) => setDraft({ ...draft, references: draft.references.map(reference =>
    reference.id === id ? { ...reference, [field]: value } : reference) });

  return <Stack component="form" spacing={2} onSubmit={event => { event.preventDefault(); onSave(); }}>
    <Typography variant="h6">{draft.id ? "Edit workspace" : "New workspace"}</Typography>
    <DraftField draft={draft} setDraft={setDraft} field="name" label="Name" autoFocus required />
    <DraftField draft={draft} setDraft={setDraft} field="description" label="Description" multiline minRows={2} />
    <DraftField draft={draft} setDraft={setDraft} field="brandNotes" label="Brand guidelines" multiline minRows={2} />
    <DraftField draft={draft} setDraft={setDraft} field="instructions" label="Editing instructions" multiline minRows={3} />
    <Typography variant="subtitle2">References</Typography>
    {draft.references.map((reference, index) => <Stack key={reference.id} direction={{ xs: "column", sm: "row" }} spacing={1}>
      <TextField size="small" fullWidth label={`Reference ${index + 1} label`} value={reference.label}
        onChange={event => setReference(reference.id, "label", event.target.value)} />
      <TextField size="small" fullWidth label={`Reference ${index + 1} note`} value={reference.note}
        onChange={event => setReference(reference.id, "note", event.target.value)} />
      <Button aria-label={`Remove reference ${index + 1}`}
        onClick={() => setDraft({ ...draft, references: draft.references.filter(item => item.id !== reference.id) })}>Remove</Button>
    </Stack>)}
    <Box><Button onClick={() => setDraft({ ...draft, references: [...draft.references, { id: crypto.randomUUID(), label: "", note: "" }] })}>Add reference</Button></Box>
    <Typography variant="subtitle2">Attached skills</Typography>
    <Stack direction="row" useFlexGap flexWrap="wrap" spacing={1}>
      {skills.map(skill => {
        const attached = draft.skillIds.includes(skill.id);
        return <Chip key={skill.id} label={skill.name} clickable aria-pressed={attached}
          color={attached ? "primary" : "default"} variant={attached ? "filled" : "outlined"}
          onClick={() => setDraft({ ...draft, skillIds: toggleId(draft.skillIds, skill.id) })} />;
      })}
    </Stack>
    <Stack direction="row" justifyContent="flex-end" spacing={1}>
      <Button onClick={onCancel}>Cancel</Button><Button type="submit" variant="contained">Save workspace</Button>
    </Stack>
  </Stack>;
}

function SkillForm({ draft, setDraft, onSave, onCancel }) {
  return <Stack component="form" spacing={2} onSubmit={event => { event.preventDefault(); onSave(); }}>
    <Typography variant="h6">{draft.id ? "Edit custom skill" : "New custom skill"}</Typography>
    <DraftField draft={draft} setDraft={setDraft} field="name" label="Name" autoFocus required />
    <DraftField draft={draft} setDraft={setDraft} field="category" label="Category" />
    <DraftField draft={draft} setDraft={setDraft} field="summary" label="Summary" multiline minRows={2} />
    <DraftField draft={draft} setDraft={setDraft} field="instructions" label="Instructions" multiline minRows={3} required />
    <Stack direction="row" justifyContent="flex-end" spacing={1}>
      <Button onClick={onCancel}>Cancel</Button><Button type="submit" variant="contained">Save skill</Button>
    </Stack>
  </Stack>;
}

export function WorkspacesDialog({ onClose }) {
  const [{ workspaces, active, skills }, setState] = useState(readState);
  const [tab, setTab] = useState("workspaces");
  const [workspaceDraft, setWorkspaceDraft] = useState(null);
  const [skillDraft, setSkillDraft] = useState(null);
  const [search, setSearch] = useState("");
  const [pendingDelete, setPendingDelete] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const refresh = () => setState(readState());
    const unsubscribe = subscribeWorkspaces(refresh);
    refresh();
    return unsubscribe;
  }, []);

  function run(action) {
    setError("");
    try {
      action();
    } catch (error) {
      setError(error.message || "Could not save your changes on this device.");
    }
  }

  function toggleSkill(skillId) {
    if (!active) return;
    run(() => {
      const ids = toggleId(active.skillIds, skillId);
      updateWorkspace(active.id, { skillIds: ids });
      setWorkspaceDraft(draft => draft?.id === active.id && draft.skillIds.includes(skillId) !== ids.includes(skillId)
        ? { ...draft, skillIds: toggleId(draft.skillIds, skillId) } : draft);
    });
  }

  const matchingSkills = skills.filter(skill => [skill.name, skill.category, skill.summary, skill.instructions]
    .some(text => text?.toLowerCase().includes(search.trim().toLowerCase())));

  return <>
    <Dialog open onClose={onClose} fullWidth maxWidth="md" aria-labelledby="channel-workspaces-title">
      <DialogTitle id="channel-workspaces-title">Channel workspaces and editing skills</DialogTitle>
      <Box sx={{ px: 3, borderBottom: 1, borderColor: "divider" }}>
        <Tabs value={tab} onChange={(_, next) => { setTab(next); setError(""); }} aria-label="Workspace settings">
          <Tab id="channel-workspaces-tab" aria-controls="channel-workspaces-panel" value="workspaces" label="Workspaces" />
          <Tab id="channel-skills-tab" aria-controls="channel-skills-panel" value="skills" label="Skills" />
        </Tabs>
      </Box>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {tab === "workspaces" ? <Stack id="channel-workspaces-panel" role="tabpanel" aria-labelledby="channel-workspaces-tab" spacing={2}>
          {workspaceDraft ? <WorkspaceForm draft={workspaceDraft} setDraft={setWorkspaceDraft} skills={skills}
            onCancel={() => { setWorkspaceDraft(null); setError(""); }}
            onSave={() => run(() => {
              if (workspaceDraft.id) updateWorkspace(workspaceDraft.id, workspaceDraft);
              else createWorkspace(workspaceDraft);
              setWorkspaceDraft(null);
            })} /> : <>
            <Typography variant="body2" color="text.secondary">Use a workspace to give the editor AI reusable channel preferences. Workspaces and custom skills are saved in this browser.</Typography>
            <Box><Button variant="contained" onClick={() => setWorkspaceDraft(emptyWorkspace)}>New workspace</Button></Box>
            <Stack divider={<Divider />} spacing={1}>
              <Stack direction="row" alignItems="center" spacing={1}>
                <Typography sx={{ flex: 1 }}>None</Typography>
                {active ? <Button onClick={() => run(() => setActiveWorkspace(null))}>Set active</Button> : <Chip size="small" label="Active" color="primary" />}
              </Stack>
              {workspaces.map(workspace => <Stack key={workspace.id} direction={{ xs: "column", sm: "row" }}
                alignItems={{ xs: "flex-start", sm: "center" }} spacing={1} sx={{ py: 0.5 }}>
                <Box sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                  <Typography variant="subtitle1">{workspace.name}</Typography>
                  {workspace.description && <Typography variant="body2" color="text.secondary">{workspace.description}</Typography>}
                  <Typography variant="caption" color="text.secondary">{workspace.skillIds.length} attached {workspace.skillIds.length === 1 ? "skill" : "skills"}</Typography>
                </Box>
                <Stack direction="row" alignItems="center" spacing={0.5}>
                  {active?.id === workspace.id ? <Chip size="small" label="Active" color="primary" />
                    : <Button aria-label={`Set ${workspace.name} active`} onClick={() => run(() => setActiveWorkspace(workspace.id))}>Set active</Button>}
                  <Button aria-label={`Edit workspace ${workspace.name}`} onClick={() => { setWorkspaceDraft(workspace); setError(""); }}>Edit</Button>
                  <Button color="error" aria-label={`Delete workspace ${workspace.name}`}
                    onClick={() => setPendingDelete({ workspace })}>Delete</Button>
                </Stack>
              </Stack>)}
            </Stack>
          </>}
        </Stack> : <Stack id="channel-skills-panel" role="tabpanel" aria-labelledby="channel-skills-tab" spacing={2}>
          {skillDraft ? <SkillForm draft={skillDraft} setDraft={setSkillDraft}
            onCancel={() => { setSkillDraft(null); setError(""); }}
            onSave={() => run(() => {
              if (skillDraft.id) updateCustomSkill(skillDraft.id, skillDraft);
              else createCustomSkill(skillDraft);
              setSkillDraft(null);
            })} /> : <>
            <Typography variant="body2" color="text.secondary">
              {active ? `Attach editing skills to ${active.name}.` : "Set an active workspace to attach editing skills."}
            </Typography>
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1}>
              <TextField size="small" fullWidth label="Search skills" value={search} onChange={event => setSearch(event.target.value)} />
              <Button variant="contained" sx={{ flexShrink: 0 }} onClick={() => setSkillDraft(emptySkill)}>New custom skill</Button>
            </Stack>
            {matchingSkills.length === 0 && <Typography color="text.secondary">No skills match your search.</Typography>}
            <Stack divider={<Divider />} spacing={1.5}>
              {matchingSkills.map(skill => {
                const attached = active?.skillIds.includes(skill.id) ?? false;
                return <Stack key={skill.id} spacing={0.75} sx={{ overflowWrap: "anywhere" }}>
                  <Stack direction="row" alignItems="center" useFlexGap flexWrap="wrap" spacing={1}>
                    <Typography variant="subtitle1">{skill.name}</Typography>
                    {skill.category && <Chip size="small" label={skill.category} />}
                    <Chip size="small" variant="outlined" label={skill.builtIn ? "Built-in" : "Custom"} />
                  </Stack>
                  {skill.summary && <Typography variant="body2">{skill.summary}</Typography>}
                  <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "pre-wrap" }}>{skill.instructions}</Typography>
                  <Stack direction="row" spacing={0.5}>
                    <Button size="small" variant={attached ? "contained" : "outlined"} disabled={!active}
                      aria-label={`${attached ? "Detach" : "Attach"} ${skill.name}`}
                      onClick={() => toggleSkill(skill.id)}>{attached ? "Detach" : "Attach"}</Button>
                    {!skill.builtIn && <>
                      <Button size="small" aria-label={`Edit skill ${skill.name}`} onClick={() => { setSkillDraft(skill); setError(""); }}>Edit</Button>
                      <Button size="small" color="error" aria-label={`Delete skill ${skill.name}`}
                        onClick={() => setPendingDelete({ skill })}>Delete</Button>
                    </>}
                  </Stack>
                </Stack>;
              })}
            </Stack>
          </>}
        </Stack>}
      </DialogContent>
      <DialogActions><Button onClick={onClose}>Close</Button></DialogActions>
    </Dialog>
    <Dialog open={Boolean(pendingDelete)} onClose={() => setPendingDelete(null)} aria-labelledby="workspace-delete-title">
      {pendingDelete && <>
        <DialogTitle id="workspace-delete-title">
          Delete {pendingDelete.workspace ? "workspace" : "skill"} “{(pendingDelete.workspace ?? pendingDelete.skill).name}”?
        </DialogTitle>
        <DialogContent>{pendingDelete.skill ? "This removes the skill from every workspace." : "The workspace and its channel preferences will be removed."}</DialogContent>
        <DialogActions>
          <Button autoFocus onClick={() => setPendingDelete(null)}>Cancel</Button>
          <Button color="error" onClick={() => {
            const { workspace, skill } = pendingDelete;
            setPendingDelete(null);
            run(() => workspace ? deleteWorkspace(workspace.id) : deleteCustomSkill(skill.id));
          }}>Delete</Button>
        </DialogActions>
      </>}
    </Dialog>
  </>;
}

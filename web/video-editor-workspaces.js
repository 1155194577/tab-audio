export const builtInSkills = Object.freeze([
  ["shorts-viral", "Shorts Viral Editor", "Social", "Tight, mobile-first short-form edits.",
    "Open on the payoff or a specific curiosity hook. Cut pauses and repeated beats; use short, readable captions inside vertical safe areas. End on a resolved beat or a deliberate loop."],
  ["talking-head", "Talking Head Editor", "Dialogue", "Clear, natural presenter edits.",
    "Keep speech natural when removing filler and dead air. Cut on pauses and use motivated punch-ins, cutaways, or B-roll to cover distracting jumps. Keep dialogue louder than the music bed."],
  ["whiteboard", "Whiteboard Animator", "Animation", "Build ideas one visual step at a time.",
    "Reveal one idea at a time with simple drawings, arrows, and short labels. Time each reveal to narration and give viewers time to read before clearing the board."],
  ["motion-graphics", "Motion Graphics Pro", "Animation", "Intentional, readable motion and titles.",
    "Use consistent typography and spacing. Animate entrances and exits with restrained easing, and prioritize information hierarchy over decorative movement."],
  ["documentary", "Documentary Editor", "Story", "Shape an evidence-led story without losing context.",
    "Build a story around verified chronology and meaningful interview bites. Use establishing shots, purposeful B-roll and room tone; preserve the meaning and attribution of each quote."],
  ["podcast-clip", "Podcast Clip Editor", "Dialogue", "Self-contained highlights from long conversations.",
    "Find a complete exchange with a strong opener and a satisfying payoff. Switch framing when the active speaker or reaction changes, level voices, and caption speaker changes where needed."],
  ["tutorial", "Tutorial & Screencast", "Education", "Make each on-screen step easy to follow.",
    "Show the expected result up front. Keep actions and narration synchronized, zoom only to highlight relevant details, and trim waits without hiding necessary steps."],
  ["product-demo", "Product Demo", "Marketing", "Show the product solving a concrete problem.",
    "Lead with a user problem, then demonstrate the shortest path to a visible result. Use legible callouts and product close-ups, and avoid claims not supported by the source."],
  ["cinematic-vlog", "Cinematic Vlog", "Story", "Connect scenes through mood, place, and movement.",
    "Use establishing shots and natural sound to ground each scene. Alternate detail and wide shots, match movement across cuts where possible, and let emotional beats breathe."],
  ["news-explainer", "News & Explainer", "Education", "Structure facts for fast comprehension.",
    "Start with the central fact and why it matters. Label sources and dates, keep charts and graphics readable, and distinguish established facts from claims or uncertainty."],
].map(([id, name, category, summary, instructions]) => Object.freeze({ id, name, category, summary, instructions, builtIn: true })));

const workspaceKey = "tab-audio.workspaces.v1";
const skillsKey = "tab-audio.custom-skills.v1";
const activeKey = "tab-audio.active-workspace.v1";
const storageKeys = [workspaceKey, skillsKey, activeKey];
const listeners = new Set();
const clean = value => typeof value === "string" ? value.trim() : "";

function read(key) {
  try {
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readList(key) {
  try {
    const entries = JSON.parse(read(key));
    return Array.isArray(entries) ? entries.filter(entry => clean(entry?.id) && clean(entry.name)) : [];
  } catch {
    return [];
  }
}

function notify() {
  for (const listener of listeners) listener();
}

function write(key, value) {
  if (value === null) globalThis.localStorage.removeItem(key);
  else globalThis.localStorage.setItem(key, value);
  notify();
}

function onStorage(event) {
  if (event.storageArea === globalThis.localStorage && (event.key === null || storageKeys.includes(event.key))) notify();
}

export function subscribeWorkspaces(listener) {
  if (!listeners.size) globalThis.addEventListener?.("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) globalThis.removeEventListener?.("storage", onStorage);
  };
}

export function getCustomSkills() {
  return readList(skillsKey).filter(skill => skill.builtIn === false).map(skill => ({
    ...skill, category: clean(skill.category), summary: clean(skill.summary), instructions: clean(skill.instructions),
  }));
}

export function getAllSkills() {
  return [...builtInSkills, ...getCustomSkills()];
}

function knownSkillIds(ids, skills) {
  return Array.isArray(ids) ? [...new Set(ids.filter(id => skills.some(skill => skill.id === id)))] : [];
}

export function getWorkspaces() {
  const skills = getAllSkills();
  return readList(workspaceKey).map(workspace => ({
    ...workspace,
    description: clean(workspace.description), brandNotes: clean(workspace.brandNotes), instructions: clean(workspace.instructions),
    references: Array.isArray(workspace.references) ? workspace.references.filter(reference => clean(reference?.id))
      .map(reference => ({ id: reference.id, label: clean(reference.label), note: clean(reference.note) })) : [],
    skillIds: knownSkillIds(workspace.skillIds, skills),
  }));
}

function requireText(value, name) {
  const text = clean(value);
  if (!text) throw new Error(`${name} is required.`);
  return text;
}

function editWorkspace(previous, values) {
  const { name, description, brandNotes, instructions, references, skillIds } = { ...previous, ...values };
  const now = new Date().toISOString();
  return {
    id: previous?.id ?? crypto.randomUUID(), name: requireText(name, "Workspace name"),
    description: clean(description), brandNotes: clean(brandNotes), instructions: clean(instructions),
    references: (references ?? []).map(reference => ({
      id: reference.id || crypto.randomUUID(), label: clean(reference.label), note: clean(reference.note),
    })).filter(reference => reference.label || reference.note),
    skillIds: knownSkillIds(skillIds, getAllSkills()),
    createdAt: previous?.createdAt ?? now, updatedAt: now,
  };
}

function editSkill(previous, values) {
  const { name, category, summary, instructions } = { ...previous, ...values };
  return {
    id: previous?.id ?? crypto.randomUUID(), name: requireText(name, "Skill name"),
    category: clean(category), summary: clean(summary),
    instructions: requireText(instructions, "Skill instructions"), builtIn: false,
  };
}

function create(entries, key, edit, values) {
  const entry = edit(null, values);
  write(key, JSON.stringify([...entries, entry]));
  return entry;
}

function update(entries, key, edit, id, values) {
  const index = entries.findIndex(entry => entry.id === id);
  if (index < 0) throw new Error("This item no longer exists or cannot be edited.");
  const entry = edit(entries[index], values);
  entries[index] = entry;
  write(key, JSON.stringify(entries));
  return entry;
}

function remove(entries, key, id) {
  const remaining = entries.filter(entry => entry.id !== id);
  if (remaining.length !== entries.length) write(key, JSON.stringify(remaining));
}

export const createWorkspace = values => create(getWorkspaces(), workspaceKey, editWorkspace, values);
export const updateWorkspace = (id, values) => update(getWorkspaces(), workspaceKey, editWorkspace, id, values);
export const deleteWorkspace = id => remove(getWorkspaces(), workspaceKey, id);
export const createCustomSkill = values => create(getCustomSkills(), skillsKey, editSkill, values);
export const updateCustomSkill = (id, values) => update(getCustomSkills(), skillsKey, editSkill, id, values);
export const deleteCustomSkill = id => remove(getCustomSkills(), skillsKey, id);

export function getActiveWorkspace() {
  const id = read(activeKey);
  return id ? getWorkspaces().find(workspace => workspace.id === id) ?? null : null;
}

export function setActiveWorkspace(id) {
  if (id !== null && !getWorkspaces().some(workspace => workspace.id === id)) {
    throw new Error("This workspace no longer exists.");
  }
  write(activeKey, id);
}

export function buildWorkspacePrompt(workspace, allSkills) {
  if (!workspace) return "";
  const sections = [];
  if (clean(workspace.brandNotes)) sections.push(`Brand guidelines:\n${clean(workspace.brandNotes)}`);
  if (clean(workspace.instructions)) sections.push(`Editing instructions:\n${clean(workspace.instructions)}`);
  const references = (workspace.references ?? []).map(({ label, note }) => [clean(label), clean(note)].filter(Boolean).join(" — ")).filter(Boolean);
  if (references.length) sections.push(`References:\n- ${references.join("\n- ")}`);
  const skills = knownSkillIds(workspace.skillIds, allSkills).map(id => allSkills.find(skill => skill.id === id))
    .filter(skill => clean(skill.instructions));
  if (skills.length) sections.push(`Attached editing skills:\n${skills.map(skill => `- ${skill.name}: ${clean(skill.instructions)}`).join("\n")}`);
  return sections.length ? [`Channel workspace: ${workspace.name}`, ...sections].join("\n\n") : "";
}

export function injectWorkspaceSystemPrompt(body, promptText) {
  if (!clean(promptText) || !Array.isArray(body?.messages)) return body;
  const messages = [...body.messages];
  const index = messages.findIndex(message => message?.role === "system");
  if (index < 0) {
    messages.unshift({ role: "system", content: promptText });
  } else {
    const system = messages[index];
    const content = Array.isArray(system.content) ? [...system.content, { type: "text", text: promptText }] :
      [system.content, promptText].filter(Boolean).join("\n\n");
    messages[index] = { ...system, content };
  }
  return { ...body, messages };
}

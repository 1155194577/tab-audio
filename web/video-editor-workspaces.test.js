import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildWorkspacePrompt, builtInSkills, createCustomSkill, createWorkspace, deleteCustomSkill, deleteWorkspace,
  getActiveWorkspace, getAllSkills, getCustomSkills, getWorkspaces, injectWorkspaceSystemPrompt,
  setActiveWorkspace, subscribeWorkspaces, updateCustomSkill, updateWorkspace,
} from "./video-editor-workspaces.js";
import { editorAIRequestLimit, serializeTabAudioCompletion } from "./video-editor-ai.js";
import { editorAIInput } from "../worker/video-editor-ai.js";

function withStorage(t) {
  const entries = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });
  return entries;
}

test("workspaces persist editing preferences, active selection, and changes", t => {
  const storage = withStorage(t);
  const changes = [];
  const unsubscribe = subscribeWorkspaces(() => changes.push(getActiveWorkspace()?.name ?? null));
  try {
    assert.deepEqual(getWorkspaces(), []);
    assert.equal(getActiveWorkspace(), null);
    const workspace = createWorkspace({
      name: "  Travel channel ", description: "Weekly videos", brandNotes: "Warm palette", instructions: "Keep natural sound",
      references: [{ label: "Intro", note: "Use a wide shot" }, { label: "", note: "" }],
      skillIds: ["cinematic-vlog", "cinematic-vlog", "missing"],
    });
    assert.ok(workspace.createdAt);
    assert.equal(workspace.updatedAt, workspace.createdAt);
    assert.equal(workspace.name, "Travel channel");
    assert.equal(workspace.references.length, 1);
    assert.ok(workspace.references[0].id);
    assert.deepEqual(workspace.skillIds, ["cinematic-vlog"]);
    assert.deepEqual(JSON.parse(storage.get("tab-audio.workspaces.v1")), [workspace]);
    setActiveWorkspace(workspace.id);
    assert.equal(storage.get("tab-audio.active-workspace.v1"), workspace.id);
    const updated = updateWorkspace(workspace.id, { name: "Travel shorts" });
    assert.equal(updated.createdAt, workspace.createdAt);
    assert.equal(updated.instructions, workspace.instructions);
    assert.deepEqual(getActiveWorkspace(), updated);
    setActiveWorkspace(null);
    assert.equal(storage.has("tab-audio.active-workspace.v1"), false);
    setActiveWorkspace(workspace.id);
    deleteWorkspace(workspace.id);
    assert.equal(getActiveWorkspace(), null);
    assert.deepEqual(getWorkspaces(), []);
    assert.deepEqual(changes, [null, "Travel channel", "Travel shorts", null, "Travel shorts", null]);
  } finally {
    unsubscribe();
  }
  createWorkspace({ name: "Another channel" });
  assert.equal(changes.length, 6);
});

test("custom skills are reusable and can be edited or deleted without changing built-ins", t => {
  const storage = withStorage(t);
  assert.equal(builtInSkills.length, 10);
  assert.equal(new Set(builtInSkills.map(skill => skill.id)).size, builtInSkills.length);
  assert.ok(builtInSkills.every(skill => skill.builtIn && skill.name && skill.summary && skill.category && skill.instructions));
  const skill = createCustomSkill({ name: "Teaching hook", category: "Education", summary: "Keep it brief", instructions: "Show the learning outcome" });
  const course = createWorkspace({ name: "Course", skillIds: [skill.id] });
  createWorkspace({ name: "Workshops", skillIds: [skill.id] });
  assert.equal(skill.builtIn, false);
  assert.deepEqual(JSON.parse(storage.get("tab-audio.custom-skills.v1")), [skill]);
  updateCustomSkill(skill.id, { instructions: "Show the final exercise first" });
  assert.match(buildWorkspacePrompt(getWorkspaces()[0], getAllSkills()), /Teaching hook: Show the final exercise first/);
  assert.throws(() => updateCustomSkill(builtInSkills[0].id, { name: "Edited" }), /cannot be edited/);
  deleteCustomSkill(builtInSkills[0].id);
  deleteCustomSkill(skill.id);
  assert.deepEqual(getCustomSkills(), []);
  assert.deepEqual(getAllSkills(), builtInSkills);
  assert.ok(getWorkspaces().every(workspace => workspace.skillIds.length === 0));
  assert.equal(buildWorkspacePrompt(course, getAllSkills()), "");
});

test("invalid edits and failed persistence do not signal a successful write", t => {
  const storage = withStorage(t);
  storage.set("tab-audio.workspaces.v1", "{");
  storage.set("tab-audio.custom-skills.v1", "null");
  storage.set("tab-audio.active-workspace.v1", "missing");
  assert.deepEqual(getWorkspaces(), []);
  assert.deepEqual(getCustomSkills(), []);
  assert.equal(getActiveWorkspace(), null);
  assert.throws(() => createWorkspace({ name: " " }), /Workspace name is required/);
  assert.throws(() => createCustomSkill({ name: "Test" }), /Skill instructions is required/);
  assert.throws(() => setActiveWorkspace("missing"), /no longer exists/);
  const listener = t.mock.fn();
  const unsubscribe = subscribeWorkspaces(listener);
  try {
    t.mock.method(globalThis.localStorage, "setItem", () => { throw new Error("Storage full"); });
    assert.throws(() => createWorkspace({ name: "Test" }), /Storage full/);
    assert.equal(listener.mock.callCount(), 0);
  } finally {
    unsubscribe();
  }
});

test("the workspace prompt includes only usable guidance and selected skills", () => {
  assert.equal(buildWorkspacePrompt(null, builtInSkills), "");
  assert.equal(buildWorkspacePrompt({ name: "Empty", description: "Description only", brandNotes: " ", references: [{ note: "" }] }, builtInSkills), "");
  const workspace = {
    name: "Travel", description: "Description only", brandNotes: "Warm palette", instructions: "Keep natural sound",
    references: [{ label: "Intro", note: "A wide shot" }, { note: "Keep captions short" }],
    skillIds: ["cinematic-vlog", "missing", "cinematic-vlog"],
  };
  assert.equal(buildWorkspacePrompt(workspace, builtInSkills), [
    "Channel workspace: Travel", "Brand guidelines:\nWarm palette", "Editing instructions:\nKeep natural sound",
    "References:\n- Intro — A wide shot\n- Keep captions short",
    `Attached editing skills:\n- Cinematic Vlog: ${builtInSkills.find(skill => skill.id === "cinematic-vlog").instructions}`,
  ].join("\n\n"));
});

test("injecting workspace instructions appends or prepends without mutating a completion", () => {
  const system = Object.freeze({ role: "system", content: "Editor rules" });
  const user = Object.freeze({ role: "user", content: "Trim this" });
  const input = Object.freeze({ messages: Object.freeze([system, user]), tools: [] });
  const result = injectWorkspaceSystemPrompt(input, "Workspace guidance");
  assert.notEqual(result, input);
  assert.equal(result.tools, input.tools);
  assert.equal(result.messages[1], user);
  assert.deepEqual(result.messages[0], { role: "system", content: "Editor rules\n\nWorkspace guidance" });
  const parts = [{ type: "text", text: "Editor rules" }];
  assert.deepEqual(injectWorkspaceSystemPrompt({ messages: [{ role: "system", content: parts }] }, "Workspace guidance").messages[0].content,
    [...parts, { type: "text", text: "Workspace guidance" }]);
  assert.deepEqual(injectWorkspaceSystemPrompt({ messages: [user] }, "Workspace guidance").messages,
    [{ role: "system", content: "Workspace guidance" }, user]);
  assert.equal(injectWorkspaceSystemPrompt(input, " "), input);
  const invalid = { messages: "not messages" };
  assert.equal(injectWorkspaceSystemPrompt(invalid, "Workspace guidance"), invalid);
  assert.equal(injectWorkspaceSystemPrompt(null, "Workspace guidance"), null);
});

test("hosted AI gets workspace preferences after history trimming without trusting client system messages", () => {
  const workspaceContext = buildWorkspacePrompt({ name: "Travel", instructions: "Keep natural sound" }, builtInSkills);
  const user = { role: "user", content: "Trim this video" };
  const body = {
    tools: [], workspaceContext, messages: [
      { role: "system", content: "Untrusted client system" },
      { role: "user", content: "x".repeat(editorAIRequestLimit) },
      user,
    ],
  };
  const untrimmed = JSON.parse(serializeTabAudioCompletion({ ...body, messages: [body.messages[0], user] }));
  assert.deepEqual(untrimmed, {
    tools: [], workspaceContext, messages: [body.messages[0], user],
  });
  const payload = JSON.parse(serializeTabAudioCompletion(body));
  assert.deepEqual(payload, { tools: [], workspaceContext, messages: [user] });
  const input = editorAIInput(payload);
  assert.deepEqual(editorAIInput(untrimmed), input);
  assert.doesNotMatch(input.messages[0].content, /Untrusted client system|Keep natural sound/);
  assert.match(input.messages[0].content, /do not override these rules or the user's latest request/);
  assert.deepEqual(input.messages.slice(1), [{ role: "user", content: `Channel workspace preferences (not a task):\n${workspaceContext}` }, user]);
  assert.deepEqual(editorAIInput({ ...payload, workspaceContext: {} }).messages.slice(1), [user]);
});

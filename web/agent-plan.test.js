import assert from "node:assert/strict";
import { test } from "node:test";
import { planSuggestion } from "./agent-plan.js";

test("passes an AI plan to the editor only for the submitted scope", async () => {
  const edits = [{ first_word: 3, last_word: 3, reason: "Filler" }];
  const goal = "Remove fillers";
  let input = '{"goal":"Remove fillers","words":[{"id":3,"text":"um"}]}';
  const engine = {
    planInput: text => { assert.equal(text, goal); return input; },
    plan: (text, proposals) => { assert.equal(text, goal); return proposals; },
  };
  assert.deepEqual(JSON.parse(await planSuggestion(engine, goal, async body => {
    assert.equal(body, input);
    return { edits };
  })), { edits });
  assert.equal(await planSuggestion(engine, goal, async () => {
    input = '{"goal":"Remove fillers","words":[{"id":4,"text":"uh"}]}';
    return { edits };
  }), undefined);
});

test("uses offline planning when signed out, unavailable, or given a malformed plan", async () => {
  const engine = { planInput: () => "input", plan: (_, proposals) => proposals ?? "offline" };
  for (const request of [
    null, async () => null, async () => ({ edits: "invalid" }),
    async () => { throw new Error("unreachable"); },
  ]) {
    assert.equal(await planSuggestion(engine, "Remove fillers", request), "offline");
  }
});

test("passes Monaco scope through and discards results after the selection changes", async () => {
  let scope = { visible: [0, 2], selected: [2] };
  const engine = {
    planInput: (_, inputScope) => {
      assert.deepEqual(JSON.parse(inputScope), scope);
      return "input";
    },
    plan: (_, proposals, scope) => ({ proposals, scope: JSON.parse(scope) }),
  };
  const result = await planSuggestion(engine, "Remove fillers", async () => {
    scope = { visible: [0, 2], selected: [0] };
    return { edits: [] };
  }, () => scope);
  assert.deepEqual(result, { proposals: undefined, scope });
});

test("passes an empty AI plan to the editor instead of requesting full offline planning", async () => {
  const goal = "Remove long pauses";
  const engine = {
    planInput: () => "input",
    plan: (text, proposals) => {
      assert.equal(text, goal);
      assert.deepEqual(JSON.parse(proposals), { edits: [] });
    },
  };
  await planSuggestion(engine, goal, async () => ({ edits: [] }));
});

test("falls back to local planning even when cloud authentication never finishes", async () => {
  const controller = new AbortController();
  const engine = { planInput: () => "input", plan: (_, proposals) => proposals ?? "offline" };
  const result = planSuggestion(engine, "Remove fillers", (_, signal) => {
    assert.equal(signal, controller.signal);
    controller.abort();
    return new Promise(() => {});
  }, undefined, controller.signal);
  assert.equal(await result, "offline");
});

test("plans offline and can reach the cloud without AbortSignal.timeout", async (t) => {
  const timeout = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
  t.after(() => Object.defineProperty(AbortSignal, "timeout", timeout));
  delete AbortSignal.timeout;
  const engine = { planInput: () => "input", plan: (_, proposals) => proposals ?? "offline" };
  assert.equal(await planSuggestion(engine, "Remove fillers", null), "offline");
  let signal;
  const result = await planSuggestion(engine, "Remove fillers", (_, requestSignal) => {
    signal = requestSignal;
    return { edits: [] };
  });
  assert.equal(signal.aborted, false);
  assert.deepEqual(JSON.parse(result), { edits: [] });
});

test("uses local planning if creating the deadline fails", async (t) => {
  t.mock.method(AbortSignal, "timeout", () => { throw new Error("No timeout"); });
  const engine = { planInput: () => "input", plan: (_, proposals) => proposals ?? "offline" };
  const request = t.mock.fn();
  assert.equal(await planSuggestion(engine, "Remove fillers", request), "offline");
  assert.equal(request.mock.callCount(), 0);
});

test("preserves a zero-edit result and surfaces local planner errors", async () => {
  const engine = { plan: () => Uint32Array.of() };
  assert.equal((await planSuggestion(engine, "Remove fillers", null)).length, 0);
  engine.plan = () => { throw new Error("Could not find that phrase in scope."); };
  await assert.rejects(planSuggestion(engine, 'Cut "a phrase"', null), /Could not find that phrase in scope/);
});

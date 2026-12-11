import assert from "node:assert/strict";
import { test } from "node:test";
import { planSuggestion } from "./agent-plan.js";

test("passes an AI plan to the editor only for the submitted scope", async () => {
  const edits = [{ first_word: 3, last_word: 3, reason: "Filler" }];
  const goal = "Remove fillers";
  let input = '{"goal":"Remove fillers","words":[{"id":3,"text":"um"}]}';
  const engine = {
    plan_input: text => { assert.equal(text, goal); return input; },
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
  const engine = { plan_input: () => "input", plan: (_, proposals) => proposals ?? "offline" };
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
    plan_input: (_, inputScope) => {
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
    plan_input: () => "input",
    plan: (text, proposals) => {
      assert.equal(text, goal);
      assert.deepEqual(JSON.parse(proposals), { edits: [] });
    },
  };
  await planSuggestion(engine, goal, async () => ({ edits: [] }));
});

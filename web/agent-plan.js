export async function planSuggestion(engine, goal, requestPlan) {
  let proposals;
  if (requestPlan) {
    try {
      const input = engine.plan_input(goal);
      const result = await requestPlan(input);
      if (Array.isArray(result?.edits) && result.edits.length > 0 && engine.plan_input(goal) === input) {
        proposals = JSON.stringify({ edits: result.edits });
      }
    } catch {
      // The editor can still plan locally.
    }
  }
  return engine.plan(goal, proposals);
}

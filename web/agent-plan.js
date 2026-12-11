export async function planSuggestion(engine, goal, requestPlan, getScope = () => undefined) {
  const scope = JSON.stringify(getScope());
  let proposals;
  if (requestPlan) {
    try {
      const input = engine.plan_input(goal, scope);
      const result = await requestPlan(input);
      const currentScope = JSON.stringify(getScope());
      if (Array.isArray(result?.edits) && currentScope === scope && engine.plan_input(goal, scope) === input) {
        proposals = JSON.stringify({ edits: result.edits });
      }
    } catch {
      // The editor can still plan locally.
    }
  }
  return engine.plan(goal, proposals, proposals === undefined ? JSON.stringify(getScope()) : scope);
}

export async function planSuggestion(engine, goal, requestPlan, getScope = () => undefined,
    signal = AbortSignal.timeout(30_000)) {
  const scope = JSON.stringify(getScope());
  let proposals;
  if (requestPlan) {
    try {
      const input = engine.planInput(goal, scope);
      signal.throwIfAborted();
      let onAbort;
      const deadline = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
      });
      let result;
      try {
        result = await Promise.race([requestPlan(input, signal), deadline]);
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
      const currentScope = JSON.stringify(getScope());
      if (Array.isArray(result?.edits) && currentScope === scope && engine.planInput(goal, scope) === input) {
        proposals = JSON.stringify({ edits: result.edits });
      }
    } catch {
      // The editor can still plan locally.
    }
  }
  return engine.plan(goal, proposals, proposals === undefined ? JSON.stringify(getScope()) : scope);
}

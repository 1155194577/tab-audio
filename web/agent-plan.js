export async function planSuggestion(engine, goal, requestPlan, getScope = () => undefined, signal) {
  const scope = JSON.stringify(getScope());
  let proposals;
  if (requestPlan) {
    let timer;
    try {
      const input = engine.planInput(goal, scope);
      if (!signal) {
        if (typeof globalThis.AbortSignal?.timeout === "function") {
          signal = AbortSignal.timeout(30_000);
        } else {
          const controller = new AbortController();
          signal = controller.signal;
          timer = setTimeout(() => controller.abort(), 30_000);
        }
      }
      if (signal.aborted) throw signal.reason;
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
    } finally {
      clearTimeout(timer);
    }
  }
  return engine.plan(goal, proposals, proposals === undefined ? JSON.stringify(getScope()) : scope);
}

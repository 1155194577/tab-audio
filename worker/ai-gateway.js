const gatewayOrigin = "https://gateway.ai.cloudflare.com/v1";

export function aiGatewayId(env) {
  return env?.AI_GATEWAY_ID?.trim() || null;
}

export function aiGatewayOptions(env, { skipCache, cacheTtl, metadata } = {}) {
  const id = aiGatewayId(env);
  if (!id) return undefined;
  return {
    gateway: {
      id,
      ...(skipCache !== undefined ? { skipCache } : {}),
      ...(cacheTtl !== undefined ? { cacheTtl } : {}),
      ...(metadata ? { metadata } : {}),
    },
  };
}

function isStreamBody(value) {
  return (typeof ReadableStream === "function" && value instanceof ReadableStream)
    || (typeof FormData === "function" && value instanceof FormData);
}

// Workers AI rejects gateway options when inputs include a ReadableStream or FormData.
function hasStreamInput(input) {
  if (!input || typeof input !== "object") return false;
  return Object.values(input).some(value => isStreamBody(value)
    || (value && typeof value === "object" && "body" in value && isStreamBody(value.body)));
}

export function runWorkersAI(env, model, input, options) {
  const gateway = hasStreamInput(input) ? undefined : aiGatewayOptions(env, options);
  return gateway ? env.AI.run(model, input, gateway) : env.AI.run(model, input);
}

export function withAIGateway(env, options) {
  if (!env?.AI) return env?.AI;
  const gateway = aiGatewayOptions(env, options);
  if (!gateway) return env.AI;
  return {
    run: (model, input, extra) => {
      if (hasStreamInput(input)) return extra ? env.AI.run(model, input, extra) : env.AI.run(model, input);
      return env.AI.run(model, input, extra
        ? { ...extra, gateway: { ...gateway.gateway, ...extra.gateway } }
        : gateway);
    },
  };
}

export function aiGatewayEndpoint(env, providerPath, directUrl, {
  skipCache, cacheTtl, maxAttempts = 2, retryDelayMs = 1000, backoff = "exponential", metadata,
} = {}) {
  const id = aiGatewayId(env);
  const accountId = env?.AI_GATEWAY_ACCOUNT_ID?.trim();
  const token = env?.AI_GATEWAY_TOKEN?.trim();
  if (!id || !accountId || !token) return { url: directUrl, headers: {}, viaGateway: false };
  return {
    url: `${gatewayOrigin}/${encodeURIComponent(accountId)}/${encodeURIComponent(id)}/${providerPath}`,
    headers: {
      "cf-aig-authorization": `Bearer ${token}`,
      "cf-aig-max-attempts": String(maxAttempts),
      "cf-aig-retry-delay": String(retryDelayMs),
      "cf-aig-backoff": backoff,
      ...(skipCache ? { "cf-aig-skip-cache": "true" } : {}),
      ...(cacheTtl !== undefined ? { "cf-aig-cache-ttl": String(cacheTtl) } : {}),
      ...(metadata ? { "cf-aig-metadata": JSON.stringify(metadata) } : {}),
    },
    viaGateway: true,
  };
}

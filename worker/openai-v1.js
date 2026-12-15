import { runWorkersAI } from "./ai-gateway.js";
import { configuredGatewayModels, openAIProviders } from "./ai-models.js";
import { insertEditLogEvent } from "./edit-log.js";
import { authenticateMcp } from "./mcp-keys.js";
import { increment, refund } from "./usage.js";

export const openAIPath = "/v1";
const chatPath = `${openAIPath}/chat/completions`;
const chatLogSource = "openai-v1";
const maxRequestBytes = 8 * 1024 * 1024;
const upstreamHeaderTimeoutMs = 60_000;
const modelCreatedAt = 1_735_689_600;
const providerId = "tab-audio";
const providerPrefix = `${providerId}/`;
const autoModelId = "auto";
const isRecord = value => value && typeof value === "object" && !Array.isArray(value);
const encoder = new TextEncoder();

const forwardedFields = [
  "tools", "tool_choice", "parallel_tool_calls", "temperature", "top_p", "max_tokens", "stop",
  "presence_penalty", "frequency_penalty", "seed", "response_format", "stream", "stream_options",
  "reasoning_effort", "n", "user", "logit_bias", "logprobs", "top_logprobs", "chat_template_kwargs",
];

function openAIJson(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

function openAIError(message, status, { type, code = null, param = null, headers = {} } = {}) {
  const errorType = type ?? (status === 401 ? "authentication_error"
    : status === 429 ? "rate_limit_error"
      : status >= 500 ? "server_error"
        : "invalid_request_error");
  return openAIJson({ error: { message, type: errorType, param, code } }, status, headers);
}

function redactProviderError(message, secrets) {
  for (const secret of secrets) message = message.replaceAll(secret, "[redacted]");
  return message
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[redacted URL]")
    .replace(/\bBearer\s+(?:"[^"]*"|'[^']*'|[^\s"',;]+)/gi, "Bearer [redacted]")
    .replace(/\b(?:ta_|tv_|sk[-_]|nvapi-)[a-z0-9_-]+/gi, "[redacted]")
    .replace(/(\b[a-z0-9_-]*(?:api[-_ ]?key|authorization|token|secret|password|credential)[a-z0-9_-]*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1[redacted]")
    .slice(0, 400);
}

async function logChatOutcome(db, ctx, account, started, data) {
  const write = async () => {
    const id = crypto.randomUUID();
    await insertEditLogEvent(db, account ? `account:${account.subject}` : "system:openai-v1", {
      id, surface: chatLogSource, kind: data.status < 400 ? "output" : "rejection", flowId: id,
      at: new Date(started).toISOString(),
      data: { source: chatLogSource, path: chatPath, latencyMs: Date.now() - started, ...data },
    }).run();
  };
  const pending = write().catch(() => console.warn("OpenAI v1 edit-log write failed"));
  if (ctx?.waitUntil) {
    try {
      ctx.waitUntil(pending);
      return;
    } catch { /* Await the write if it could not be scheduled. */ }
  }
  await pending;
}

function isImageContentPart(part) {
  return part?.type === "image_url" || part?.type === "input_image";
}

function hasImageMessages(messages) {
  return messages.some(message => Array.isArray(message?.content) && message.content.some(isImageContentPart));
}

function normalizeMessages(messages, { stripImages = false, flattenText = false } = {}) {
  return messages.map(message => {
    const role = message.role === "developer" ? "system" : message.role;
    let { content } = message;
    if (Array.isArray(content)) {
      if (flattenText || (stripImages && content.some(isImageContentPart))) {
        content = content
          .map(part => {
            if (part?.type === "text" && typeof part.text === "string") return part.text;
            if (isImageContentPart(part)) return "[Image omitted: fallback model does not support vision]";
            return "";
          })
          .filter(Boolean)
          .join("\n");
      }
    }
    return { ...message, role, content };
  });
}

function buildAutoEntry(models) {
  const maxContext = Math.max(...models.map(model => model.contextTokens));
  const maxOutput = Math.max(...models.map(model => model.outputTokens ?? 8192));
  const vision = models.some(model => model.vision);
  return {
    id: autoModelId,
    name: "Auto (Gateway Fallback)",
    provider: providerId,
    contextTokens: maxContext,
    outputTokens: maxOutput,
    vision,
  };
}

function toOpenAIModelObject(model) {
  return {
    id: model.id,
    object: "model",
    created: modelCreatedAt,
    owned_by: model.provider,
    name: model.name,
    context_length: model.contextTokens,
    provider: model.provider,
    vision: !!model.vision,
  };
}

export function buildOpenCodeConfig(origin, models) {
  const entries = {};
  if (models.length) {
    const auto = buildAutoEntry(models);
    entries[auto.id] = {
      name: auto.name,
      tool_call: true,
      attachment: auto.vision,
      limit: { context: auto.contextTokens, output: auto.outputTokens },
      modalities: { input: auto.vision ? ["text", "image"] : ["text"], output: ["text"] },
    };
  }
  for (const model of models) {
    entries[model.id] = {
      name: model.name,
      tool_call: true,
      attachment: !!model.vision,
      limit: { context: model.contextTokens, output: model.outputTokens ?? 8192 },
      modalities: { input: model.vision ? ["text", "image"] : ["text"], output: ["text"] },
    };
  }
  return {
    $schema: "https://opencode.ai/config.json",
    provider: {
      [providerId]: {
        npm: "@ai-sdk/openai-compatible",
        name: "Tab Audio AI Gateway",
        options: {
          baseURL: `${origin}/v1`,
          apiKey: "{env:TAB_AUDIO_API_KEY}",
        },
        models: entries,
      },
    },
    ...(models.length ? { model: `${providerId}/${autoModelId}` } : {}),
  };
}

export function buildOpenCodeSetupScript(origin) {
  const escapedOrigin = origin.replaceAll("'", "'\\''");
  return `#!/bin/sh
set -eu

ORIGIN='${escapedOrigin}'
USE_ENV=0
KEY="\${TAB_AUDIO_API_KEY:-}"

for arg in "$@"; do
  case "$arg" in
    --env) USE_ENV=1 ;;
    ta_*)
      echo "Error: do not pass the API key as a command-line argument (it is visible in process lists). Use TAB_AUDIO_API_KEY=... or enter it at the prompt." >&2
      exit 1
      ;;
    -h|--help)
      echo "Usage: TAB_AUDIO_API_KEY=ta_... sh -c \\"\\$(curl -fsSL $ORIGIN/v1/opencode-setup.sh)\\""
      echo "  --env   Store {env:TAB_AUDIO_API_KEY} instead of embedding the key in opencode.json"
      exit 0
      ;;
  esac
done

if [ -z "$KEY" ] && [ -r /dev/tty ]; then
  printf "Tab Audio API key (ta_...): " > /dev/tty
  stty -echo < /dev/tty 2>/dev/null || true
  IFS= read -r KEY < /dev/tty || true
  stty echo < /dev/tty 2>/dev/null || true
  printf "\\n" > /dev/tty
fi

case "$KEY" in
  ta_[0-9a-fA-F]*) ;;
  *)
    echo "Error: provide a valid Tab Audio API key via TAB_AUDIO_API_KEY or the interactive prompt." >&2
    exit 1
    ;;
esac

umask 077
TMP_JSON="$(mktemp)"
trap 'rm -f "$TMP_JSON"' EXIT

if ! printf 'header = "Authorization: Bearer %s"\\n' "$KEY" | curl -fsSL -K - "$ORIGIN/v1/opencode.json" -o "$TMP_JSON"; then
  echo "Error: failed to fetch $ORIGIN/v1/opencode.json (check your Tab Audio API key)." >&2
  exit 1
fi

CONFIG_DIR="\${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
CONFIG_FILE="$CONFIG_DIR/opencode.json"
mkdir -p "$CONFIG_DIR"

merge_with_node() {
  TAB_AUDIO_KEY="$KEY" TAB_AUDIO_USE_ENV="$USE_ENV" node - "$TMP_JSON" "$CONFIG_FILE" <<'NODE'
const fs = require("node:fs");
function parseJsonc(text) {
  let out = "", inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], next = text[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\\\") esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\\n") i++;
      if (i < text.length) out += "\\n";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else {
      out += ch;
    }
  }
  let cleaned = "";
  inStr = false;
  esc = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inStr) {
      cleaned += ch;
      if (esc) esc = false;
      else if (ch === "\\\\") esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') {
      inStr = true;
      cleaned += ch;
    } else if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\\s/.test(out[j])) j++;
      if (out[j] !== "}" && out[j] !== "]") cleaned += ch;
    } else {
      cleaned += ch;
    }
  }
  return JSON.parse(cleaned);
}
const [fetchedPath, configPath] = process.argv.slice(2);
const fetched = JSON.parse(fs.readFileSync(fetchedPath, "utf8"));
let current = {};
if (fs.existsSync(configPath)) {
  const raw = fs.readFileSync(configPath, "utf8").trim();
  if (raw) current = parseJsonc(raw);
}
if (!current.$schema) current.$schema = fetched.$schema;
if (!current.provider || typeof current.provider !== "object") current.provider = {};
const provider = fetched.provider["tab-audio"];
if (process.env.TAB_AUDIO_USE_ENV !== "1") {
  provider.options.apiKey = process.env.TAB_AUDIO_KEY;
}
const existing = current.provider["tab-audio"] && typeof current.provider["tab-audio"] === "object"
  ? current.provider["tab-audio"] : {};
const existingModels = existing.models && typeof existing.models === "object" ? existing.models : {};
const mergedModels = { ...existingModels };
for (const [id, model] of Object.entries(provider.models || {})) {
  mergedModels[id] = existingModels[id] && typeof existingModels[id] === "object"
    ? { ...model, ...existingModels[id], limit: { ...model.limit, ...(existingModels[id].limit || {}) } }
    : model;
}
current.provider["tab-audio"] = {
  ...existing,
  ...provider,
  options: { ...(existing.options && typeof existing.options === "object" ? existing.options : {}), ...provider.options },
  models: mergedModels,
};
if (!current.model && fetched.model) current.model = fetched.model;
const tmpOut = configPath + ".tmp." + process.pid;
fs.writeFileSync(tmpOut, JSON.stringify(current, null, 2) + "\\n", { mode: 0o600 });
fs.chmodSync(tmpOut, 0o600);
fs.renameSync(tmpOut, configPath);
const count = Object.keys(mergedModels).length;
console.log("Updated " + configPath + " with " + count + " Tab Audio AI Gateway models.");
NODE
}

merge_with_python() {
  TAB_AUDIO_KEY="$KEY" TAB_AUDIO_USE_ENV="$USE_ENV" python3 - "$TMP_JSON" "$CONFIG_FILE" <<'PY'
import json, os, sys
def parse_jsonc(text):
    out, in_str, esc, i, n = [], False, False, 0, len(text)
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if in_str:
            out.append(ch)
            if esc:
                esc = False
            elif ch == "\\\\":
                esc = True
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
            out.append(ch)
        elif ch == "/" and nxt == "/":
            while i < n and text[i] != "\\n":
                i += 1
            if i < n:
                out.append("\\n")
        elif ch == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                i += 1
            i += 1
        else:
            out.append(ch)
        i += 1
    no_comments = "".join(out)
    cleaned, in_str, esc, i, m = [], False, False, 0, len(no_comments)
    while i < m:
        ch = no_comments[i]
        if in_str:
            cleaned.append(ch)
            if esc:
                esc = False
            elif ch == "\\\\":
                esc = True
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
            cleaned.append(ch)
        elif ch == ",":
            j = i + 1
            while j < m and no_comments[j].isspace():
                j += 1
            if j >= m or no_comments[j] not in "}]":
                cleaned.append(ch)
        else:
            cleaned.append(ch)
        i += 1
    return json.loads("".join(cleaned))
fetched_path, config_path = sys.argv[1], sys.argv[2]
with open(fetched_path, "r", encoding="utf-8") as f:
    fetched = json.load(f)
current = {}
if os.path.exists(config_path):
    with open(config_path, "r", encoding="utf-8") as f:
        raw = f.read().strip()
        if raw:
            current = parse_jsonc(raw)
current.setdefault("$schema", fetched["$schema"])
if not isinstance(current.get("provider"), dict):
    current["provider"] = {}
provider = fetched["provider"]["tab-audio"]
if os.environ.get("TAB_AUDIO_USE_ENV") != "1":
    provider["options"]["apiKey"] = os.environ["TAB_AUDIO_KEY"]
existing = current["provider"].get("tab-audio")
if not isinstance(existing, dict):
    existing = {}
existing_models = existing.get("models") if isinstance(existing.get("models"), dict) else {}
merged_models = dict(existing_models)
for model_id, model in (provider.get("models") or {}).items():
    if isinstance(existing_models.get(model_id), dict):
        merged = {**model, **existing_models[model_id]}
        if isinstance(model.get("limit"), dict) or isinstance(existing_models[model_id].get("limit"), dict):
            merged["limit"] = {**(model.get("limit") or {}), **(existing_models[model_id].get("limit") or {})}
        merged_models[model_id] = merged
    else:
        merged_models[model_id] = model
existing_options = existing.get("options") if isinstance(existing.get("options"), dict) else {}
current["provider"]["tab-audio"] = {
    **existing,
    **provider,
    "options": {**existing_options, **provider["options"]},
    "models": merged_models,
}
if not current.get("model") and fetched.get("model"):
    current["model"] = fetched["model"]
tmp_out = f"{config_path}.tmp.{os.getpid()}"
fd = os.open(tmp_out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f:
    json.dump(current, f, indent=2)
    f.write("\\n")
os.replace(tmp_out, config_path)
print(f"Updated {config_path} with {len(merged_models)} Tab Audio AI Gateway models.")
PY
}

if command -v node >/dev/null 2>&1; then
  merge_with_node
elif command -v python3 >/dev/null 2>&1; then
  merge_with_python
else
  echo "Error: node or python3 is required to update $CONFIG_FILE." >&2
  exit 1
fi

echo "Run 'opencode' and select any 'Tab Audio AI Gateway' model (default: tab-audio/auto)."
`;
}

function normalizeToolCalls(calls) {
  if (!Array.isArray(calls) || !calls.length) return undefined;
  return calls.map((call, index) => {
    const fn = call?.function ?? call;
    const rawArgs = fn?.arguments;
    const args = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {});
    return {
      id: typeof call?.id === "string" && call.id ? call.id : `call_${index}_${crypto.randomUUID()}`,
      type: "function",
      function: { name: String(fn?.name ?? ""), arguments: args },
    };
  });
}

function normalizeChoice(choice, index, fallbackResult) {
  const message = choice?.message;
  const content = message && "content" in message
    ? (message.content ?? null)
    : (typeof fallbackResult?.response === "string" ? fallbackResult.response : null);
  const toolCalls = normalizeToolCalls(message?.tool_calls ?? fallbackResult?.tool_calls);
  const reasoning = typeof message?.reasoning_content === "string" ? message.reasoning_content : undefined;
  const finishReason = choice?.finish_reason ?? (toolCalls?.length ? "tool_calls" : "stop");
  return {
    index: Number.isInteger(choice?.index) ? choice.index : index,
    message: {
      role: typeof message?.role === "string" ? message.role : "assistant",
      content,
      ...(reasoning !== undefined ? { reasoning_content: reasoning } : {}),
      ...(toolCalls ? { tool_calls: toolCalls } : {}),
    },
    ...(choice && "logprobs" in choice ? { logprobs: choice.logprobs } : {}),
    finish_reason: finishReason,
  };
}

function normalizeCompletion(result, modelId) {
  const choices = Array.isArray(result?.choices) && result.choices.length
    ? result.choices.map((choice, index) => normalizeChoice(choice, index, null))
    : [normalizeChoice(null, 0, result)];
  return {
    id: typeof result?.id === "string" && result.id ? result.id : `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion",
    created: Number.isInteger(result?.created) ? result.created : Math.floor(Date.now() / 1000),
    model: typeof result?.model === "string" && result.model ? result.model : modelId,
    choices,
    ...(result?.usage ? { usage: result.usage } : {}),
  };
}

function completionToSSEResponse(completion, candidate) {
  const choice = completion.choices[0];
  const base = {
    id: completion.id,
    object: "chat.completion.chunk",
    created: completion.created,
    model: completion.model,
  };
  const chunks = [];
  chunks.push({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
  if (typeof choice.message.reasoning_content === "string" && choice.message.reasoning_content) {
    chunks.push({ ...base, choices: [{ index: 0, delta: { reasoning_content: choice.message.reasoning_content }, finish_reason: null }] });
  }
  if (typeof choice.message.content === "string" && choice.message.content) {
    chunks.push({ ...base, choices: [{ index: 0, delta: { content: choice.message.content }, finish_reason: null }] });
  }
  if (choice.message.tool_calls?.length) {
    chunks.push({
      ...base,
      choices: [{
        index: 0,
        delta: {
          tool_calls: choice.message.tool_calls.map((call, index) => ({
            index,
            id: call.id,
            type: "function",
            function: { name: call.function.name, arguments: call.function.arguments },
          })),
        },
        finish_reason: null,
      }],
    });
  }
  chunks.push({
    ...base,
    choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason ?? "stop" }],
    ...(completion.usage ? { usage: completion.usage } : {}),
  });
  const body = `${chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(encoder.encode(body), {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Tab-Audio-Provider": candidate.provider,
      "X-Tab-Audio-Model": candidate.id,
    },
  });
}

function isRetryableStatus(status) {
  return (status >= 300 && status < 400) || status === 408 || status === 429 || (status >= 500 && status < 600);
}

function buildOpenAIPayload(body, candidate, { allowImageStrip }) {
  const payload = { ...(candidate.completionOptions ?? {}) };
  for (const key of forwardedFields) {
    if (body[key] !== undefined) payload[key] = body[key];
  }
  if (body.max_tokens === undefined && body.max_completion_tokens !== undefined) {
    payload.max_tokens = body.max_completion_tokens;
  }
  if (candidate.provider === "vaaya" && payload.tool_choice === "auto") {
    delete payload.tool_choice;
  }
  payload.model = candidate.id;
  payload.messages = normalizeMessages(body.messages, { stripImages: allowImageStrip && !candidate.vision });
  return payload;
}

async function runOpenAICandidate(candidate, body, { fetcher, allowImageStrip }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), upstreamHeaderTimeoutMs);
  let response;
  try {
    response = await fetcher(candidate.endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${candidate.apiKey}`,
        "Content-Type": "application/json",
        ...candidate.headers,
      },
      redirect: "manual",
      signal: controller.signal,
      body: JSON.stringify(buildOpenAIPayload(body, candidate, { allowImageStrip })),
    });
  } catch (error) {
    clearTimeout(timer);
    const message = controller.signal.aborted || error?.name === "TimeoutError"
      ? `${candidate.label} request timed out`
      : `${candidate.label} request failed`;
    return {
      ok: false, status: 502, retryable: true, message,
      upstreamError: typeof error?.message === "string" ? `${message}: ${error.message}` : undefined,
    };
  }
  clearTimeout(timer);

  if (!response.ok) {
    let detail = `${candidate.label} returned HTTP ${response.status}`;
    let upstreamError;
    try {
      const errBody = await response.json();
      const upstreamMsg = errBody?.error?.message ?? errBody?.message;
      if (typeof upstreamMsg === "string" && upstreamMsg.trim()) {
        upstreamError = `${candidate.label}: ${upstreamMsg.trim()}`;
        detail = upstreamError.slice(0, candidate.label.length + 2 + 300);
      }
    } catch {
      await response.body?.cancel().catch(() => {});
    }
    const contextOverflow = allowImageStrip && (
      response.status === 413 ||
      (response.status === 400 && /context|token|too (?:long|large)|maximum|length/i.test(detail))
    );
    return {
      ok: false,
      status: response.status >= 400 && response.status < 600 ? response.status : 502,
      retryable: isRetryableStatus(response.status) || contextOverflow,
      message: detail,
      upstreamError,
      upstreamStatus: response.status,
    };
  }

  const contentType = response.headers.get("Content-Type")?.toLowerCase() ?? "";
  if (body.stream) {
    if (contentType.includes("text/event-stream") && response.body) {
      return {
        ok: true,
        response: new Response(response.body, {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Tab-Audio-Provider": candidate.provider,
            "X-Tab-Audio-Model": candidate.id,
          },
        }),
      };
    }
    let data;
    try { data = await response.json(); }
    catch { return { ok: false, status: 502, retryable: true, message: `${candidate.label} returned invalid JSON`, upstreamStatus: response.status }; }
    return { ok: true, response: completionToSSEResponse(normalizeCompletion(data, candidate.id), candidate) };
  }

  let data;
  try { data = await response.json(); }
  catch { return { ok: false, status: 502, retryable: true, message: `${candidate.label} returned invalid JSON`, upstreamStatus: response.status }; }
  return {
    ok: true,
    response: openAIJson(normalizeCompletion(data, candidate.id), 200, {
      "X-Tab-Audio-Provider": candidate.provider,
      "X-Tab-Audio-Model": candidate.id,
    }),
  };
}

async function runWorkersAICandidate(env, candidate, body) {
  const includeTools = Array.isArray(body.tools) && body.tools.length && body.tool_choice !== "none";
  const aiInput = {
    messages: normalizeMessages(body.messages, { stripImages: true, flattenText: true }),
    ...(includeTools ? { tools: body.tools } : {}),
    ...(includeTools && body.tool_choice !== undefined ? { tool_choice: body.tool_choice } : {}),
    ...(body.response_format !== undefined ? { response_format: body.response_format } : {}),
    ...(body.max_tokens !== undefined ? { max_tokens: body.max_tokens }
      : body.max_completion_tokens !== undefined ? { max_tokens: body.max_completion_tokens } : {}),
    ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
    ...(body.top_p !== undefined ? { top_p: body.top_p } : {}),
  };
  try {
    const result = await runWorkersAI(env, candidate.id, aiInput, { metadata: { surface: "openai-v1" } });
    const normalized = normalizeCompletion(result, candidate.id);
    if (body.stream) return { ok: true, response: completionToSSEResponse(normalized, candidate) };
    return {
      ok: true,
      response: openAIJson(normalized, 200, {
        "X-Tab-Audio-Provider": candidate.provider,
        "X-Tab-Audio-Model": candidate.id,
      }),
    };
  } catch (error) {
    const msg = typeof error?.message === "string" ? error.message : String(error);
    const status = /^4006:/.test(msg) ? 503 : 502;
    return { ok: false, status, retryable: true, message: `Workers AI failed: ${msg.slice(0, 200)}`, upstreamError: `Workers AI failed: ${msg}` };
  }
}

export async function handleOpenAIV1(request, env, url, readBody, { fetcher = fetch, ctx } = {}) {
  const path = url.pathname;
  const started = Date.now();

  if (path === "/v1/opencode-setup.sh") {
    if (request.method !== "GET") return openAIError("Method not allowed", 405, { headers: { Allow: "GET" } });
    return new Response(buildOpenCodeSetupScript(url.origin), {
      status: 200,
      headers: {
        "Content-Type": "text/x-shellscript; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  if (!env?.DB) return openAIError("Account service unavailable", 503);
  let account;
  try { account = await authenticateMcp(env.DB, request); }
  catch {
    const error = "Account service unavailable";
    if (path === chatPath) await logChatOutcome(env.DB, ctx, null, started, { status: 503, error, stage: "authentication" });
    return openAIError(error, 503);
  }
  if (!account) {
    return openAIError(
      "Invalid or missing Tab Audio API key. Create one in Tab Audio and pass Authorization: Bearer ta_...",
      401,
      { type: "authentication_error", code: "invalid_api_key" },
    );
  }

  const models = configuredGatewayModels(env, { surface: "openai-v1" });

  if (path === "/v1/opencode.json") {
    if (request.method !== "GET") return openAIError("Method not allowed", 405, { headers: { Allow: "GET" } });
    return openAIJson(buildOpenCodeConfig(url.origin, models));
  }

  if (path === "/v1/models") {
    if (request.method !== "GET") return openAIError("Method not allowed", 405, { headers: { Allow: "GET" } });
    const data = models.length
      ? [toOpenAIModelObject(buildAutoEntry(models)), ...models.map(toOpenAIModelObject)]
      : [];
    return openAIJson({ object: "list", data });
  }

  if (path.startsWith("/v1/models/")) {
    if (request.method !== "GET") return openAIError("Method not allowed", 405, { headers: { Allow: "GET" } });
    let requested;
    try { requested = decodeURIComponent(path.slice("/v1/models/".length)); }
    catch { return openAIError("Invalid model ID", 400, { param: "model" }); }
    const normalizedId = requested.startsWith(providerPrefix) ? requested.slice(providerPrefix.length) : requested;
    if (normalizedId === autoModelId && models.length) {
      return openAIJson(toOpenAIModelObject(buildAutoEntry(models)));
    }
    const found = models.find(model => model.id === normalizedId);
    if (!found) return openAIError(`Model not found: ${requested}`, 404, { param: "model", code: "model_not_found" });
    return openAIJson(toOpenAIModelObject(found));
  }

  if (path === chatPath) {
    let requestedModel = null;
    let candidate;
    const attempts = [];
    const finish = async (response, error = null) => {
      if (response.status >= 400 && response.status < 500 && !attempts.length) return response;
      await logChatOutcome(env.DB, ctx, account, started, {
        status: response.status, error, requestedModel, attempts,
        provider: candidate?.provider ?? null, model: candidate?.id ?? null,
      });
      return response;
    };
    const reject = (message, status, options, loggedError = message) => finish(openAIError(message, status, options), loggedError);
    if (request.method !== "POST") return reject("Method not allowed", 405, { headers: { Allow: "POST" } });
    const mediaType = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
    if (mediaType !== "application/json") return reject("Use application/json", 415);
    const raw = await readBody(request, maxRequestBytes);
    if (!raw) return reject("Request body exceeds 8 MiB limit", 413);
    let body;
    try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); }
    catch { return reject("Invalid JSON body", 400); }
    if (!isRecord(body)) return reject("Request body must be a JSON object", 400);
    if (typeof body.model !== "string" || !body.model.trim()) {
      return reject("Missing required string field: model", 400, { param: "model" });
    }
    if (!Array.isArray(body.messages) || !body.messages.length) {
      return reject("Missing required non-empty array field: messages", 400, { param: "messages" });
    }
    for (const message of body.messages) {
      if (!isRecord(message) || typeof message.role !== "string" || !message.role) {
        return reject("Each message must be an object with a string role", 400, { param: "messages" });
      }
    }
    const requested = body.model.trim();
    const normalizedId = requested.startsWith(providerPrefix) ? requested.slice(providerPrefix.length) : requested;
    const isAuto = normalizedId === autoModelId;
    const match = models.find(model => model.id === normalizedId);
    requestedModel = isAuto ? autoModelId : match?.id ?? null;
    if (!models.length) return reject("No AI Gateway models are configured", 503);

    let candidates;
    if (isAuto) {
      candidates = hasImageMessages(body.messages)
        ? [...models.filter(model => model.vision), ...models.filter(model => !model.vision)]
        : models;
    } else {
      if (!match) return reject(`Model not found: ${requested}`, 404, { param: "model", code: "model_not_found" });
      candidates = [match];
    }

    let charged;
    try {
      charged = await increment(env.DB, account, new Date());
    } catch {
      return reject("Account service unavailable", 503);
    }
    if (!charged) {
      return reject("Monthly Tab Audio AI allowance reached", 429, {
        type: "rate_limit_error",
        code: "rate_limit_exceeded",
      });
    }

    let lastFailure = { status: 502, message: "Upstream model request failed" };
    let secrets;
    for (let index = 0; index < candidates.length; index++) {
      candidate = candidates[index];
      const result = candidate.type === "openai"
        ? await runOpenAICandidate(candidate, body, { fetcher, allowImageStrip: isAuto })
        : await runWorkersAICandidate(env, candidate, body);
      if (result.ok) return finish(result.response);
      secrets ??= [
        request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1],
        env.AI_GATEWAY_TOKEN?.trim(),
        ...openAIProviders.map(({ secretKey }) => env[secretKey]?.trim()),
      ].filter(Boolean).sort((a, b) => b.length - a.length);
      const detail = typeof result.upstreamError === "string" ? result.upstreamError : result.message;
      attempts.push({
        provider: candidate.provider, model: candidate.id, status: result.status,
        upstreamStatus: result.upstreamStatus ?? null, error: redactProviderError(detail, secrets),
      });
      lastFailure = result;
      if (!result.retryable || index + 1 === candidates.length) break;
    }
    try { await refund(env.DB, charged, 1); } catch { /* Best-effort refund on upstream failure. */ }
    return reject(lastFailure.message, lastFailure.status, undefined, attempts.at(-1)?.error);
  }

  return openAIError("Not found", 404);
}

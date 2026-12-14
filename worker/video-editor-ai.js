import { editorAIResponseTokens } from "../web/video-editor-ai.js";

const model = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const toolName = /^[a-zA-Z0-9_-]{1,64}$/;
const toolId = /^[a-zA-Z0-9_-]{1,128}$/;
const isRecord = value => value && typeof value === "object" && !Array.isArray(value);

export function editorAIInput(input) {
  if (!Array.isArray(input?.messages) || !input.messages.length || input.messages.length > 128 ||
      !Array.isArray(input.tools) || input.tools.length > 64) return null;
  const messages = [];
  for (const message of input.messages) {
    const { role, content, tool_calls, tool_call_id } = message ?? {};
    if (role === "assistant" && (content === null || typeof content === "string")) {
      if (tool_calls === undefined) {
        messages.push({ role, content: content ?? "" });
      } else {
        if (!Array.isArray(tool_calls) || !tool_calls.length || tool_calls.length > 32) return null;
        const calls = [];
        for (const call of tool_calls) {
          const { id, function: fn } = call ?? {};
          if (typeof id !== "string" || !toolId.test(id) || typeof fn?.name !== "string" ||
              !toolName.test(fn.name) || typeof fn.arguments !== "string") return null;
          calls.push({ id, type: "function", function: { name: fn.name, arguments: fn.arguments } });
        }
        messages.push({ role, content: content ?? "", tool_calls: calls });
      }
    } else if (role === "tool" && typeof content === "string" &&
        typeof tool_call_id === "string" && toolId.test(tool_call_id)) {
      messages.push({ role, content, tool_call_id });
    } else if ((role === "system" || role === "user") && typeof content === "string") {
      messages.push({ role, content });
    } else {
      return null;
    }
  }
  const tools = [];
  for (const tool of input.tools) {
    const { name, description, parameters } = tool?.function ?? {};
    if (tool?.type !== "function" || typeof name !== "string" || !toolName.test(name) ||
        typeof description !== "string" || !isRecord(parameters)) return null;
    tools.push({ name, description, parameters });
  }
  return { messages, ...(tools.length ? { tools } : {}), max_tokens: editorAIResponseTokens };
}

export async function completeEditorTurn(ai, input) {
  const result = await ai.run(model, input);
  const choice = result?.choices?.[0];
  const content = choice?.message?.content ?? result?.response;
  const calls = choice?.message?.tool_calls ?? result?.tool_calls;
  if (typeof content !== "string" && !calls?.length) throw new Error("Missing assistant message");
  const toolCalls = (calls ?? []).map((call, index) => {
    const fn = call.function ?? call;
    if (typeof fn.name !== "string" || !toolName.test(fn.name)) throw new Error("Invalid tool call");
    return {
      id: call.id || `call_${index}_${crypto.randomUUID()}`,
      type: "function",
      function: {
        name: fn.name,
        arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
      },
    };
  });
  return {
    choices: [{
      message: { role: "assistant", content: content || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
      finish_reason: toolCalls.length ? "tool_calls" : choice?.finish_reason ?? "stop",
    }],
    usage: result.usage,
  };
}

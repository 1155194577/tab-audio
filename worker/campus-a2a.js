import { campusTools, produceEditions } from "./campus-agents.js";
import { runCampusTool } from "./campus-ai.js";
import { CampusError } from "./campus-script.js";

const stages = new Set([...campusTools.map(tool => tool.name), "campus_produce_edited"]);
const mediaType = "application/json";

export function campusAgentCard(origin) {
  return {
    protocolVersion: "0.3.0", name: "Campus Short Video Director",
    description: "Plan, audit and package Chinese vertical lessons for four platforms.",
    url: `${origin}/api/campus/a2a`, preferredTransport: "JSONRPC", version: "1.0.0",
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: [mediaType], defaultOutputModes: [mediaType],
    skills: campusTools.map(tool => ({
      id: tool.name, name: tool.name, description: tool.description, tags: ["education", "short-video"],
    })),
  };
}

export async function campusMessage(rpc, origin, ai) {
  const id = typeof rpc?.id === "string" || Number.isInteger(rpc?.id) ? rpc.id : null;
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (id === null || rpc.jsonrpc !== "2.0") return fail(-32600, "Invalid JSON-RPC request.");
  if (rpc.method !== "message/send") return fail(-32601, "Use message/send.");
  const message = rpc.params?.message;
  if (message?.kind !== "message" || message.role !== "user" || typeof message.messageId !== "string" ||
      !Array.isArray(message.parts) || message.parts.length !== 1 || message.parts[0]?.kind !== "data") {
    return fail(-32602, "Send one A2A message data part.");
  }
  const { skill, args } = message.parts[0].data ?? {};
  if (!stages.has(skill) || !args || typeof args !== "object" || Array.isArray(args)) return fail(-32602, "Invalid Campus skill or arguments.");
  try {
    const data = skill === "campus_produce_edited" ? produceEditions(args, origin) : await runCampusTool(skill, args, origin, ai);
    return { jsonrpc: "2.0", id, result: { kind: "message", role: "agent", messageId: crypto.randomUUID(), parts: [{ kind: "data", data }] } };
  } catch (error) {
    return error instanceof CampusError ? fail(-32602, error.message) : fail(-32603, "Campus production could not finish.");
  }
}

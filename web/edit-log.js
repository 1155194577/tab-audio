import { workspaceToken } from "./video-api.js";

export const fileMetadata = ({ name, size, type }) => ({ name, size, type });
export const flowId = () => crypto.randomUUID();

export function workspaceFetch(path, options) {
  return fetch(path, { ...options, headers: { ...options?.headers, Authorization: `Bearer ${workspaceToken()}` } });
}

export function createEditLog(surface, request = workspaceFetch) {
  const drafts = new Map();
  const inFlight = new Set();

  function send(event, transport) {
    const task = Promise.resolve().then(() => {
      const body = JSON.stringify(event);
      return transport("/api/edit-log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: new TextEncoder().encode(body).length <= 32 * 1024,
      });
    }).catch(() => {});
    inFlight.add(task);
    void task.finally(() => inFlight.delete(task));
  }

  function flush(key) {
    const pending = drafts.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    drafts.delete(key);
    send(pending.event, pending.transport);
  }

  function flushDrafts() {
    for (const key of drafts.keys()) flush(key);
  }

  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flushDrafts);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushDrafts();
    });
  }
  const event = (kind, flow, data, { contextId, id = flowId() } = {}) => ({
    id, surface, kind, flowId: flow, contextId, at: new Date().toISOString(), data,
  });

  return {
    record(kind, flow, data, options = {}) {
      const transport = options.request ?? request;
      if (!transport) return;
      flushDrafts();
      send(event(kind, flow, data, options), transport);
    },
    draft(field, kind, flow, data, options = {}) {
      const transport = options.request ?? request;
      if (!transport) return;
      const key = `${flow}:${field}`;
      clearTimeout(drafts.get(key)?.timer);
      drafts.set(key, { event: event(kind, flow, { field, ...data }, options), transport,
        timer: setTimeout(() => flush(key), 800) });
    },
    async export(transport = request) {
      flushDrafts();
      await Promise.all(inFlight);
      const response = await transport("/api/edit-log.jsonl");
      if (!response.ok) throw new Error("Could not export input and edit history. Try again.");
      return response.blob();
    },
  };
}

import { Button } from "@openreel/ui";
import { useT } from "@openreel/i18n/react";
import { useEffect, useRef, useState } from "react";
import { rememberedName } from "../services/collab/collab-session";
import { useCollabStore } from "../services/collab/collab-store";
import { startCollab } from "../services/collab/collab-session";

const clients = [
  ["opencode", "OpenCode"],
  ["claude", "Claude Code"],
  ["generic", "Any HTTP MCP client"],
] as const;

function snippet(client: string, url: string, key: string): string {
  const bearer = key || "<TAB_AUDIO_API_KEY>";
  if (client === "claude") return `claude mcp add --transport http tab-audio-video "${url}" --header "Authorization: Bearer ${bearer}"`;
  const server = { type: "remote", url, oauth: false, headers: { Authorization: `Bearer ${bearer}` } };
  if (client === "generic") return JSON.stringify({ mcpServers: { "tab-audio-video": { url, headers: { Authorization: `Bearer ${bearer}` } } } }, null, 2);
  return JSON.stringify({ $schema: "https://opencode.ai/config.json", mcp: { "tab-audio-video": server } }, null, 2);
}

function ConnectAgentDialog({ close }: { close: () => void }) {
  const t = useT();
  const room = useCollabStore(state => state.session?.roomId);
  const tab = useCollabStore(state => state.snapshot?.role === "editor" ? state.snapshot.clientId : undefined);
  const [key, setKey] = useState("");
  const [client, setClient] = useState<string>("opencode");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const started = useRef(false);
  const ready = !!room && !!tab;
  const url = `${location.origin}/mcp${ready ? `?${new URLSearchParams({ room, tab })}` : ""}`;

  useEffect(() => {
    if (started.current || useCollabStore.getState().session) return;
    started.current = true;
    void startCollab({ name: rememberedName() || "Editor" })
      .catch((reason) => setError(reason instanceof Error ? reason.message : "Could not create the collaboration room."));
  }, []);

  const generate = async () => {
    setBusy(true);
    setError("");
    try {
      const bridge = await import("../services/tab-audio-account.js");
      const account = await bridge.initialize();
      if (!account.profile) throw new Error("Sign in to Tab Audio first.");
      const response = await bridge.accountFetch("/api/mcp/key", { method: "POST" });
      const body = await response.json();
      if (!response.ok || !body.key) throw new Error("Could not generate the MCP key.");
      setKey(body.key);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not generate the MCP key.");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(snippet(client, url, key));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Could not copy. Select the text and copy it manually.");
    }
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/30" onClick={close}>
      <div role="dialog" aria-label={t("Connect Agent")} className="w-[560px] max-w-[calc(100vw-24px)] space-y-3 rounded-lg border border-border bg-bg-1 p-4 text-sm text-fg" onClick={(event) => event.stopPropagation()}>
        <h2 className="font-semibold">{t("Connect an agent")}</h2>
        {ready
          ? <p className="text-fg-2">{t("Room {room} is live in this tab. Edits appear here as the agent makes them; Ctrl+Z undoes each step.", { room })}</p>
          : <p className="text-fg-2">{t("Waiting for this tab to join as an editor…")}</p>}
        <label className="block space-y-1">
          <span className="text-fg-2">{t("Client")}</span>
          <select value={client} onChange={(event) => setClient(event.target.value)} className="w-full rounded border border-border bg-bg-0 px-2 py-1">
            {clients.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </select>
        </label>
        <pre className="max-h-56 overflow-auto rounded border border-border bg-bg-0 p-2 text-xs">{snippet(client, url, key)}</pre>
        <p className="text-xs text-fg-2">{key ? t("Save this key now: it is not shown again. Generating a new key replaces the old one.") : t("Generate a key to fill it into the snippet; it replaces any existing MCP key.")}</p>
        {error && <p role="alert" className="text-xs text-status-danger">{t(error)}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>{t("Close")}</Button>
          <Button variant="secondary" disabled={busy} onClick={() => void generate()}>{t("Generate key")}</Button>
          <Button disabled={!ready} onClick={() => void copy()}>{copied ? t("Copied") : t("Copy")}</Button>
        </div>
      </div>
    </div>
  );
}

export function ConnectAgentButton() {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" className="workspace-agent" onClick={() => setOpen(true)}>{t("Connect Agent")}</Button>
      {open && <ConnectAgentDialog close={() => setOpen(false)} />}
    </>
  );
}

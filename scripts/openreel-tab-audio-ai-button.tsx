import { useEffect, useRef, useState } from "react";
import { Button } from "@openreel/ui";
import { useT } from "@openreel/i18n/react";
import { connectTabAudioAI } from "../services/tab-audio-ai";

export function TabAudioAIButton({ onConnect }: { onConnect: () => void }) {
  const t = useT();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function connect() {
    const attempt = new AbortController();
    controller.current = attempt;
    setError("");
    setBusy(true);
    try {
      await connectTabAudioAI(attempt.signal);
      onConnect();
    } catch (error) {
      if (!attempt.signal.aborted) setError(error instanceof Error ? error.message : "Could not connect to Tab Audio AI.");
    } finally {
      if (!attempt.signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" onClick={() => void connect()} disabled={busy}>
        {busy ? t("Connecting…") : t("Connect with Tab Audio AI")}
      </Button>
      <p className="text-xs text-fg-2">
        {t("Your Free Tab Audio plan includes monthly AI credits. No API key or payment needed. Each model call uses one credit; a request that uses timeline tools may make multiple calls. Check your remaining credits in the account menu.")}
      </p>
      <p className="text-xs text-fg-2">
        {t("Prompts, timeline details, images you attach and preview frames the AI inspects may be sent to NVIDIA NIM, Vaaya, or Cloudflare Workers AI. Your media files stay on this device.")}
      </p>
      {error && <p className="text-xs text-fg-2" role="alert">
        {t(error)} <a className="underline" href="/app" target="_blank" rel="noopener noreferrer">{t("Open Tab Audio")}</a>
      </p>}
    </div>
  );
}

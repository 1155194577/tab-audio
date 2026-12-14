import { create } from "zustand";

/**
 * Floating assistant window (Document Picture-in-Picture). Same JS context, so the chat
 * store keeps working: the chat panel is portaled into the PiP document.
 */
interface ChatPipState {
  window: Window | null;
  setWindow: (window: Window | null) => void;
}

export const useChatPip = create<ChatPipState>((set) => ({
  window: null,
  setWindow: (window) => set({ window }),
}));

interface DocumentPip {
  requestWindow: (options: { width: number; height: number }) => Promise<Window>;
}

function copyStyles(target: Window) {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const css = Array.from(sheet.cssRules).map((rule) => rule.cssText).join("\n");
      const style = target.document.createElement("style");
      style.textContent = css;
      target.document.head.append(style);
    } catch {
      // Cross-origin sheets cannot be read: link them instead.
      if (!sheet.href) continue;
      const link = target.document.createElement("link");
      link.rel = "stylesheet";
      link.href = sheet.href;
      target.document.head.append(link);
    }
  }
}

export async function openChatPip(): Promise<void> {
  const api = (window as unknown as { documentPictureInPicture?: DocumentPip }).documentPictureInPicture;
  if (!api) throw new Error("The floating assistant needs Chrome or Edge. Open the editor there.");
  if (useChatPip.getState().window) return;
  const pipWindow = await api.requestWindow({ width: 420, height: 900 });
  copyStyles(pipWindow);
  pipWindow.document.documentElement.className = document.documentElement.className;
  pipWindow.document.body.className = document.body.className;
  pipWindow.document.body.style.margin = "0";
  pipWindow.document.body.style.height = "100vh";
  pipWindow.document.title = "Tab Audio assistant";
  pipWindow.addEventListener("pagehide", () => useChatPip.getState().setWindow(null), { once: true });
  useChatPip.getState().setWindow(pipWindow);
}

export function closeChatPip(): void {
  useChatPip.getState().window?.close();
  useChatPip.getState().setWindow(null);
}

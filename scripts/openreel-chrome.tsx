import { useState } from "react";
import { create } from "zustand";

/** Regions of the editor shell the user can close. The layout menu can always restore them. */
export type ChromeRegion = "toolbar" | "rail" | "left" | "stage" | "right" | "timeline" | "statusbar";

export const chromeLabels: Record<ChromeRegion, string> = {
  toolbar: "Toolbar",
  rail: "Left bar",
  left: "Media / Assistant",
  stage: "Preview",
  right: "Inspector / Changes",
  timeline: "Timeline",
  statusbar: "Status bar",
};

const storageKey = "tab-audio.hidden-chrome";

function stored(): ChromeRegion[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is ChromeRegion => typeof id === "string" && id in chromeLabels) : [];
  } catch {
    return [];
  }
}

function save(hidden: ChromeRegion[]) {
  try { localStorage.setItem(storageKey, JSON.stringify(hidden)); } catch { /* Storage may be unavailable. */ }
}

interface ChromeState {
  hidden: ChromeRegion[];
  toggle: (region: ChromeRegion) => void;
  showAll: () => void;
}

export const useHiddenChrome = create<ChromeState>((set, get) => ({
  hidden: stored(),
  toggle: (region) => {
    const hidden = get().hidden.includes(region)
      ? get().hidden.filter((id) => id !== region)
      : [...get().hidden, region];
    save(hidden);
    set({ hidden });
  },
  showAll: () => { save([]); set({ hidden: [] }); },
}));

/** A ✕ for one region, for that region's own header. */
export function ChromeClose({ region, className = "" }: { region: ChromeRegion; className?: string }) {
  return <button
    type="button"
    aria-label={`Hide ${chromeLabels[region]}`}
    title={`Hide ${chromeLabels[region]}`}
    onClick={(event) => { event.stopPropagation(); useHiddenChrome.getState().toggle(region); }}
    className={`grid h-6 w-6 shrink-0 place-items-center rounded text-[11px] leading-none text-fg-muted opacity-60 transition-opacity hover:bg-hover hover:text-fg hover:opacity-100 focus-visible:opacity-100 ${className}`}
  >✕</button>;
}

/** Layout menu: hide or restore any region, including the toolbar and the status bar. */
export function ChromeLayoutMenu() {
  const hidden = useHiddenChrome((state) => state.hidden);
  const [open, setOpen] = useState(false);
  return <div className="fixed bottom-9 right-2 z-[100] flex flex-col items-end gap-1">
    {open && <div className="w-60 rounded-md border border-border bg-bg-1 p-1 text-xs text-fg shadow-lg">
      <div className="px-2 py-1 text-[11px] font-medium text-fg-muted">Interface</div>
      {(Object.keys(chromeLabels) as ChromeRegion[]).map((region) => {
        const visible = !hidden.includes(region);
        return <button key={region} type="button" aria-pressed={visible}
          onClick={() => useHiddenChrome.getState().toggle(region)}
          className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-hover">
          {chromeLabels[region]}
          <span className={visible ? "text-accent" : "text-fg-muted"}>{visible ? "✓" : "✕"}</span>
        </button>;
      })}
      {hidden.length > 0 && <button type="button"
        onClick={() => { useHiddenChrome.getState().showAll(); setOpen(false); }}
        className="mt-1 w-full rounded border-t border-border px-2 py-1.5 text-left font-medium hover:bg-hover">
        Show everything
      </button>}
    </div>}
    <button type="button" aria-label="Interface layout" title="Interface layout" aria-expanded={open}
      onClick={() => setOpen((value) => !value)}
      className="grid h-7 w-7 place-items-center rounded-full border border-border bg-bg-1 text-[11px] text-fg-2 shadow hover:text-fg">
      ▣
    </button>
  </div>;
}

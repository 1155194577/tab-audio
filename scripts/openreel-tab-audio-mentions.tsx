import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type SyntheticEvent } from "react";
import { useT } from "@openreel/i18n/react";
import { useProjectStore } from "../../../stores/project-store";
import { activeMediaMention, insertMediaMention, mediaMentionLabels, workspaceMentionItems } from "../../../services/video-editor-mentions.js";

export function useMediaMentions(text: string, setText: (text: string) => void) {
  const t = useT();
  const listId = useId();
  const files = useProjectStore((s) => s.hasOpenProject ? s.project.mediaLibrary.items : null);
  const subtitles = useProjectStore((s) => s.hasOpenProject ? s.project.timeline.subtitles : null);
  const labels = useMemo(() => mediaMentionLabels(workspaceMentionItems(files ?? [], subtitles ?? [])), [files, subtitles]);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const selectedOption = useRef<HTMLLIElement>(null);
  const nextCaret = useRef<number | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const range = caret === null || !files ? null : activeMediaMention(text, caret);
  const options = range ? labels.filter(({ file }) =>
    [file.name, file.type, file.subtitleId, file.captionTrackId].some(value =>
      value?.toLowerCase().includes(range.query.toLowerCase()))) : [];
  const selected = Math.min(index, options.length - 1);
  const dismiss = () => setCaret(null);

  useEffect(() => {
    if (nextCaret.current === null) return;
    textarea.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  }, [text]);
  useEffect(() => {
    selectedOption.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  const choose = (token: string) => {
    if (!range) return;
    const result = insertMediaMention(text, range, token);
    nextCaret.current = result.caret;
    dismiss();
    setText(result.text);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!range || event.nativeEvent.isComposing) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      return true;
    }
    if (!options.length) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
      return true;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      choose(options[selected].token);
      return true;
    }
    return false;
  };

  const inputProps = {
    ref: textarea,
    "aria-autocomplete": "list" as const,
    "aria-controls": range ? listId : undefined,
    "aria-activedescendant": selected >= 0 ? `${listId}-${selected}` : undefined,
    onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
      setText(event.currentTarget.value);
      setCaret(event.currentTarget.selectionStart);
      setIndex(0);
    },
    onSelect: (event: SyntheticEvent<HTMLTextAreaElement>) => {
      const { selectionStart, selectionEnd } = event.currentTarget;
      setCaret(selectionStart === selectionEnd ? selectionStart : null);
    },
    onBlur: dismiss,
  };

  const suggestions = range && (
    <div className="max-h-32 overflow-y-auto rounded-md border border-border bg-bg-2">
      <ul id={listId} role="listbox" aria-label={t("Workspace media")}>
        {options.map(({ file, token, duplicate }, i) => (
          <li
            id={`${listId}-${i}`}
            key={file.id}
            ref={i === selected ? selectedOption : undefined}
            role="option"
            aria-selected={i === selected}
            className={`flex cursor-pointer items-center gap-2 px-2 py-2 text-xs ${i === selected ? "bg-accent/20" : "hover:bg-accent/10"}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(token)}
          >
            <span className="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span>
            <span className="shrink-0 text-fg-muted">{file.type}{duplicate ? ` · ${file.id.slice(-8)}` : ""}</span>
          </li>
        ))}
      </ul>
      {!options.length && <p role="status" className="px-2 py-2 text-xs text-fg-muted">{t("No matching workspace media")}</p>}
    </div>
  );
  return { inputProps, suggestions, onKeyDown, dismiss };
}

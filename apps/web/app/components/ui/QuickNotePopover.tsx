// Reusable inline quick-note popover for fast, non-blocking annotations across cards and readers.
import { useEffect, useRef, useState, type ReactNode } from "react";

export function QuickNotePopover({
  note,
  onSave,
  placeholder = "写一句批注（支持 Cmd/Ctrl + Enter 保存）…",
  compact = true,
  align = "right",
  placement = "bottom",
  triggerLabel,
  triggerClassName,
  children,
}: {
  note: string | null | undefined;
  onSave: (nextNote: string | null) => Promise<boolean | void> | boolean | void;
  placeholder?: string;
  compact?: boolean;
  align?: "left" | "right";
  placement?: "bottom" | "top";
  triggerLabel?: string;
  triggerClassName?: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(note ?? "");
    setError(null);
    const focusTimer = setTimeout(() => {
      textareaRef.current?.focus();
    }, 10);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("touchstart", onDown, { passive: true });
    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("touchstart", onDown);
    };
  }, [open, note]);

  const submit = async (nextVal: string | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const ok = await onSave(nextVal);
      if (ok === false) {
        setError("保存失败，请重试");
        return;
      }
      setOpen(false);
    } catch {
      setError("网络异常，请重试");
    } finally {
      setBusy(false);
    }
  };

  const hasNote = Boolean(note && note.trim());

  return (
    <span ref={wrapRef} className={`relative ${children ? "block" : "inline-flex"}`}>
      {children ? (
        <span
          role="button"
          tabIndex={0}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOpen((v) => !v);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              setOpen((v) => !v);
            }
          }}
          className={triggerClassName ?? "block cursor-pointer"}
          title="点击原地修改批注"
        >
          {children}
        </span>
      ) : (
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOpen((v) => !v);
          }}
          className={
            triggerClassName
            ?? `inline-flex shrink-0 items-center gap-1 rounded-full border transition-colors ${
              compact ? "px-2 py-0.5 text-[11px]" : "rounded-lg px-2.5 py-1 text-ui-caption"
            } font-medium ${
              hasNote
                ? "border-accent/35 bg-accent/10 text-accent"
                : "border-line bg-bg text-ink-3 hover:border-accent hover:text-accent"
            }`
          }
          title={hasNote ? `修改批注：${note}` : "速写批注（保存后自动同步到工作台）"}
        >
          {triggerLabel ?? (hasNote ? "✎ 改批注" : "✎ 批注")}
        </button>
      )}

      {open && (
        <>
          <div
            aria-hidden="true"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }}
            className="fixed inset-0 z-[55] bg-black/35 sm:hidden"
          />
          <div
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            className={`fixed inset-x-3 bottom-[max(16px,env(safe-area-inset-bottom))] z-[60] space-y-2.5 rounded-2xl border border-line bg-surface p-3.5 text-left text-ui-caption shadow-2xl sm:absolute ${align === "left" ? "sm:left-0 sm:right-auto" : "sm:left-auto sm:right-0"} ${placement === "top" ? "sm:bottom-full sm:top-auto sm:mb-1.5" : "sm:bottom-auto sm:top-full sm:mt-1.5"} sm:z-50 sm:w-[300px] sm:max-w-[calc(100vw-2rem)] sm:rounded-xl sm:p-3 sm:shadow-xl`}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-ink">{hasNote ? "修改批注" : "速写批注"}</span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="inline-flex size-7 items-center justify-center rounded-full text-ui-body text-ink-4 hover:bg-bg-sunk hover:text-ink"
                aria-label="关闭"
              >
                ×
              </button>
            </div>
            <textarea
              ref={textareaRef}
              rows={3}
              value={draft}
              maxLength={600}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void submit(draft.trim() || null);
                }
              }}
              placeholder={placeholder}
              className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ui-caption-lg leading-relaxed text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
            />
            {error && <p className="text-hot">{error}</p>}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {hasNote && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void submit(null)}
                    className="rounded px-2 py-1 text-ink-4 hover:text-hot disabled:opacity-50"
                  >
                    清空
                  </button>
                )}
                <span className="hidden text-[10px] text-ink-4 sm:inline">Cmd/Ctrl+Enter</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-lg border border-line bg-bg px-3 py-1.5 font-medium text-ink-3 sm:hidden"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void submit(draft.trim() || null)}
                  className="rounded-lg bg-accent px-3.5 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50 sm:px-3 sm:py-1"
                >
                  {busy ? "保存中..." : "保存"}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </span>
  );
}

// Shared mobile drawer ergonomics: body scroll lock, Escape close, browser Back / iOS left-edge swipe trap,
// and horizontal right-swipe gesture to dismiss reader drawers without leaving the parent route.
import { useCallback, useEffect, useRef, type TouchEvent } from "react";

let drawerSeq = 0;

function isInsideHorizontalScrollable(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("pre, code, table, input, textarea, select, [data-no-drawer-swipe]")) {
    return true;
  }
  let el: HTMLElement | null = target instanceof HTMLElement ? target : target.parentElement;
  while (el && el !== document.body) {
    if (el.scrollWidth > el.clientWidth + 8) {
      const style = window.getComputedStyle(el);
      if (style.overflowX === "auto" || style.overflowX === "scroll") {
        return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

export function useDrawerMobileErgonomics(open: boolean, onClose: () => void): {
  onTouchStart: (e: TouchEvent<HTMLElement>) => void;
  onTouchEnd: (e: TouchEvent<HTMLElement>) => void;
  skipNextBack: () => void;
} {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const skipBackRef = useRef(false);
  const touchStartRef = useRef<{ x: number; y: number; t: number; ignore: boolean } | null>(null);

  const skipNextBack = useCallback(() => {
    skipBackRef.current = true;
  }, []);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;

    skipBackRef.current = false;
    const openedHref = window.location.href;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const token = `evobio-drawer-${++drawerSeq}-${Date.now()}`;
    let closedByPopstate = false;
    let pushed = false;

    try {
      const currentState = window.history.state && typeof window.history.state === "object"
        ? window.history.state
        : {};
      window.history.pushState({ ...currentState, __evobioDrawer: token }, "");
      pushed = true;
    } catch {
      // Ignore history push restrictions in embedded frames.
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
      }
    };

    const onPopState = () => {
      closedByPopstate = true;
      onCloseRef.current();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("popstate", onPopState);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("popstate", onPopState);

      const shouldSkipBack = skipBackRef.current;
      skipBackRef.current = false;

      if (
        pushed
        && !closedByPopstate
        && !shouldSkipBack
        && window.location.href === openedHref
        && window.history.state
        && typeof window.history.state === "object"
        && (window.history.state as { __evobioDrawer?: string }).__evobioDrawer === token
      ) {
        try {
          window.history.back();
        } catch {
          // Ignore cleanup failure.
        }
      }
    };
  }, [open]);

  const onTouchStart = useCallback((e: TouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1) {
      touchStartRef.current = null;
      return;
    }
    const touch = e.touches[0]!;
    touchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      t: Date.now(),
      ignore: isInsideHorizontalScrollable(e.target),
    };
  }, []);

  const onTouchEnd = useCallback((e: TouchEvent<HTMLElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || start.ignore || e.changedTouches.length !== 1) return;
    const touch = e.changedTouches[0]!;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    const dt = Date.now() - start.t;
    if (dt <= 650 && dx >= 76 && Math.abs(dy) <= 54 && dx > Math.abs(dy) * 1.8) {
      onCloseRef.current();
    }
  }, []);

  return { onTouchStart, onTouchEnd, skipNextBack };
}

import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDialog } from "@/lib/useDialog";
import { cn } from "@/lib/utils";

export type ContextMenuItem =
  | {
      type?: "item";
      id: string;
      label: string;
      icon?: ReactNode;
      shortcut?: string;
      disabled?: boolean;
      danger?: boolean;
      onSelect: () => void;
    }
  | {
      type: "separator";
      id: string;
    };

export interface ContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  ariaLabel: string;
  items: ContextMenuItem[];
  onClose: () => void;
  className?: string;
}

const VIEWPORT_MARGIN = 8;

/**
 * Shared accessible right-click context menu rendered in a portal with
 * viewport clamping, keyboard navigation, and Escape/outside-click dismissal.
 */
export function ContextMenu({
  open,
  x,
  y,
  ariaLabel,
  items,
  onClose,
  className,
}: ContextMenuProps) {
  const ref = useDialog({ open, onClose, modal: false });
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: x, top: y });

  useLayoutEffect(() => {
    if (!open) return;
    const el = ref.current;
    if (!el) {
      setPos({ left: x, top: y });
      return;
    }
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = x;
    let top = y;
    if (left + rect.width > vw - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, vw - rect.width - VIEWPORT_MARGIN);
    }
    if (top + rect.height > vh - VIEWPORT_MARGIN) {
      top = Math.max(VIEWPORT_MARGIN, vh - rect.height - VIEWPORT_MARGIN);
    }
    setPos({ left, top });
  }, [open, x, y, items.length, ref]);

  useLayoutEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onDismiss = () => onClose();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("scroll", onDismiss, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("scroll", onDismiss, true);
    };
  }, [open, onClose, ref]);

  if (!open || items.length === 0) return null;

  const moveFocus = (dir: "next" | "prev" | "first" | "last") => {
    const el = ref.current;
    if (!el) return;
    const enabled = Array.from(
      el.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')
    );
    if (enabled.length === 0) return;
    const currentIdx = enabled.indexOf(document.activeElement as HTMLButtonElement);
    let nextIdx = 0;
    if (dir === "first") nextIdx = 0;
    else if (dir === "last") nextIdx = enabled.length - 1;
    else if (dir === "next") nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % enabled.length;
    else nextIdx = currentIdx <= 0 ? enabled.length - 1 : currentIdx - 1;
    enabled[nextIdx]?.focus();
  };

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={ariaLabel}
      tabIndex={-1}
      style={{ left: pos.left, top: pos.top }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          moveFocus("next");
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          moveFocus("prev");
        } else if (e.key === "Home") {
          e.preventDefault();
          moveFocus("first");
        } else if (e.key === "End") {
          e.preventDefault();
          moveFocus("last");
        }
      }}
      className={cn(
        "fixed z-[70] min-w-[196px] max-w-[280px] rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-xl focus:outline-none",
        className
      )}
    >
      {items.map((item) => {
        if (item.type === "separator") {
          return <div key={item.id} role="separator" className="my-1 border-t border-border" />;
        }
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={item.disabled}
            onClick={() => {
              if (item.disabled) return;
              onClose();
              item.onSelect();
            }}
            className={cn(
              "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left transition-colors focus:outline-none",
              item.disabled
                ? "cursor-not-allowed opacity-45"
                : item.danger
                  ? "text-destructive hover:bg-destructive/10 focus:bg-destructive/10"
                  : "hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground"
            )}
          >
            {item.icon && <span className="shrink-0 opacity-80">{item.icon}</span>}
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.shortcut && (
              <kbd className="shrink-0 font-mono text-[10px] text-muted-foreground">
                {item.shortcut}
              </kbd>
            )}
          </button>
        );
      })}
    </div>,
    document.body
  );
}

import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Minimize2, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface FullscreenModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  headerExtra?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  closeLabel?: string;
}

export function FullscreenModal({
  open,
  title,
  onClose,
  headerExtra,
  children,
  className,
  bodyClassName,
  closeLabel = "Close fullscreen preview",
}: FullscreenModalProps) {
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="fullscreen-modal"
      className={cn(
        "fixed inset-0 z-50 flex flex-col bg-background/98 backdrop-blur-xs",
        className
      )}
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2 className="truncate text-sm font-semibold text-foreground" title={title}>
            {title}
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {headerExtra && (
            <div className="flex flex-wrap items-center gap-1.5">{headerExtra}</div>
          )}
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            Exit
          </button>
          <button
            type="button"
            aria-label={closeLabel}
            onClick={onClose}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", bodyClassName)}>
        {children}
      </div>
    </div>,
    document.body
  );
}

export default FullscreenModal;

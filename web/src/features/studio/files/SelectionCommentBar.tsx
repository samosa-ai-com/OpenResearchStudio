import { MessageSquarePlus, X } from "lucide-react";

export interface SelectionCommentBarProps {
  anchorLabel: string | null;
  quote?: string;
  position?: { x: number; y: number } | null;
  dockBottom?: boolean;
  onComment: () => void;
  onDismiss?: () => void;
  onInteractStart?: () => void;
}

/**
 * Touch-friendly selection-comment affordance.
 * - On touch / narrow mobile (`dockBottom`), renders a bottom-docked bar that
 *   clears the MobileBottomNav and never collides with OS Copy/Share bubbles.
 * - On fine-pointer desktop, renders the compact inline pill near the selection.
 */
export function SelectionCommentBar({
  anchorLabel,
  quote,
  position,
  dockBottom = false,
  onComment,
  onDismiss,
  onInteractStart,
}: SelectionCommentBarProps) {
  if (dockBottom) {
    return (
      <div
        role="region"
        aria-label="Comment on selected text"
        data-testid="mobile-selection-comment-bar"
        onPointerDown={onInteractStart}
        className="fixed inset-x-3 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-[65] mx-auto flex max-w-lg items-center justify-between gap-2.5 rounded-xl border border-primary/40 bg-popover/95 px-3 py-2 shadow-xl backdrop-blur-md md:bottom-[calc(1rem+env(safe-area-inset-bottom))]"
      >
        <div className="min-w-0 flex-1">
          <div className="font-mono text-[11px] font-medium text-primary">
            {anchorLabel ?? "Selected text"}
          </div>
          {quote && (
            <p className="truncate text-xs italic text-muted-foreground">
              “{quote}”
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onComment}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground shadow-xs transition-opacity hover:opacity-90"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
            Comment
          </button>
          {onDismiss && (
            <button
              type="button"
              aria-label="Dismiss selection bar"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onDismiss}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!position) return null;

  return (
    <button
      type="button"
      data-testid="desktop-selection-comment-pill"
      style={{ left: position.x, top: position.y }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onComment}
      className="fixed z-[65] inline-flex h-7 items-center gap-1.5 rounded-full border border-primary/40 bg-popover px-2.5 text-xs font-medium text-primary shadow-md transition-colors hover:bg-primary hover:text-primary-foreground"
    >
      <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
      Comment ({anchorLabel ?? "text"})
    </button>
  );
}

import { useEffect, useRef, useState } from "react";
import { ChevronDown, MoreHorizontal, type LucideIcon } from "lucide-react";
import { moveFocus } from "@/lib/moveFocus";
import { useDialog } from "@/lib/useDialog";
import { buttonVariants } from "./buttonVariants";
import { cn } from "@/lib/utils";

export interface MenuAction {
  label: string;
  Icon: LucideIcon;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  testId?: string;
}

/** The "…" button at the end of a row, for things that are done now and then. With `text`, a named button. */
export function ActionsMenu({
  label,
  text,
  actions,
  className,
  up = false,
}: {
  /** Names the button, for example "Actions for Sleep Study". */
  label: string;
  /** Shown on the button in place of the dots. */
  text?: string;
  actions: MenuAction[];
  className?: string;
  /** Open above the button, for a bar at the lower edge of the screen. */
  up?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useDialog({ open, onClose: () => setOpen(false), modal: false });

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <button
        type="button"
        aria-label={label}
        title={text ? undefined : "More actions"}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className={
          text
            ? buttonVariants({ variant: "outline", size: "sm" })
            : "flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted aria-expanded:text-foreground"
        }
      >
        {text}
        {text ? (
          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
      {open && (
        <div
          ref={menuRef}
          tabIndex={-1}
          role="menu"
          aria-label={label}
          onKeyDown={(event) => {
            if (moveFocus(event, event.currentTarget, "[role=menuitem]", { wrap: true })) return;
            if (event.key === "Tab") {
              event.preventDefault();
              setOpen(false);
            }
          }}
          className={cn(
            "absolute z-30 rounded-md border border-border bg-popover p-1 shadow-lg focus:outline-none",
            up ? "bottom-full mb-1" : "top-full mt-1",
            text ? "left-0 w-64 md:left-auto md:right-0" : "right-0 w-max min-w-44 max-w-64"
          )}
        >
          {(() => {
            const firstEnabled = actions.findIndex((a) => !a.disabled);
            return actions.map(({ label: name, Icon, onSelect, danger, disabled, testId }, idx) => (
            <button
              key={name}
              type="button"
              role="menuitem"
              tabIndex={-1}
              data-autofocus={idx === firstEnabled || undefined}
              data-testid={testId}
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onSelect();
              }}
              className={cn(
                "flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left text-sm focus:outline-none disabled:opacity-50",
                danger
                  ? "text-danger hover:bg-danger-fill/10 focus:bg-danger-fill/10"
                  : "text-foreground hover:bg-accent focus:bg-accent"
              )}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              {name}
            </button>
          ));
          })()}
        </div>
      )}
    </div>
  );
}

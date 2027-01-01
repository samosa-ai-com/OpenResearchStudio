import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

/*
 * Status and Tag state facts, so neither has a border or a fill: in this app a box means
 * "you can press this". For something pressable use Button, or a link.
 */

export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

const statusVariants = cva(
  [
    "inline-flex items-center gap-1.5 text-xs font-medium",
    // The dot. An icon passed as a child takes its place.
    "before:size-1.5 before:shrink-0 before:rounded-full before:content-[''] has-[>svg]:before:hidden",
    "[&>svg]:shrink-0",
  ],
  {
    variants: {
      tone: {
        success: "text-foreground before:bg-success-fill [&>svg]:text-success",
        warning: "text-warning before:bg-warning-fill",
        danger: "text-danger before:bg-danger-fill",
        info: "text-info before:bg-info-fill",
        neutral: "text-muted-foreground before:bg-muted-foreground/60",
      },
    },
    defaultVariants: { tone: "neutral" },
  }
);

export interface StatusProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof statusVariants> {}

/** How something is doing: a coloured dot (or icon) and a word. */
export function Status({ className, tone, ...props }: StatusProps) {
  return (
    <span
      data-slot="status"
      data-tone={tone ?? "neutral"}
      className={cn(statusVariants({ tone }), className)}
      {...props}
    />
  );
}

/** A plain fact about something: its kind, owner, format, count. Neighbours get a middle dot (index.css). */
export function Tag({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="tag"
      className={cn(
        "inline-flex items-center gap-1 text-xs text-muted-foreground [&>svg]:shrink-0",
        className
      )}
      {...props}
    />
  );
}

/** For a fact that is also a way to somewhere. Put it on the Link; the underline is what says "press me". */
export const factLinkClass =
  "inline-flex min-w-0 items-center rounded-sm underline decoration-muted-foreground/50 underline-offset-4 transition-colors hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** One entry of an editable list. It has a box because the box holds a remove button. */
export function RemovableChip({
  onRemove,
  removeLabel,
  className,
  children,
}: {
  onRemove: () => void;
  removeLabel: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border border-border bg-background pl-2 text-xs text-foreground",
        className
      )}
    >
      <span>{children}</span>
      <button
        type="button"
        aria-label={removeLabel}
        onClick={onRemove}
        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </span>
  );
}

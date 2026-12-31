import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** A form control with its name above it. */
export function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={cn("block min-w-0 space-y-1", className)}>
      <span className="block text-xs font-medium text-foreground">{label}</span>
      {children}
    </label>
  );
}

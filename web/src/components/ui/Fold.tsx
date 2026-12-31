import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Choices and facts that few people need: one line until it is opened. */
export function Fold({
  title,
  hint,
  open,
  onToggle,
  className,
  children,
}: {
  title: string;
  /** What is inside, so nobody has to open it to find out. */
  hint?: string;
  open?: boolean;
  onToggle?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <details
      open={open}
      onToggle={onToggle && ((e) => e.target === e.currentTarget && onToggle(e.currentTarget.open))}
      className={cn("text-sm", className)}
    >
      <summary className="w-fit cursor-pointer rounded-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {title}
        {hint && <span className="font-normal text-muted-foreground"> ({hint})</span>}
      </summary>
      <div className="mt-4">{children}</div>
    </details>
  );
}

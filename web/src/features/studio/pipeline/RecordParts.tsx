import type { ReactNode } from "react";
import { Fold } from "@/components/ui/Fold";
import { LoadError } from "@/components/ui/listParts";

export function RecordPart({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <Fold title={title} hint={String(count)} className="py-2">
      {children}
    </Fold>
  );
}

export function RecordFailedPart({
  title,
  what,
  error,
  onRetry,
}: {
  title: string;
  what: string;
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-1 py-3">
      <h3 className="text-sm font-medium text-foreground">{title}</h3>
      <LoadError what={what} error={error} onRetry={onRetry} />
    </div>
  );
}

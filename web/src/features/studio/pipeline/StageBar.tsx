import { cn } from "@/lib/utils";
import type { PhaseDriftSummary } from "../studioApi";
import { LIFECYCLE_STAGES, stageProgress, type StageState } from "./lifecycle";

const BAR: Record<StageState, string> = {
  done: "bg-success-fill/80",
  current: "bg-primary",
  ahead: "bg-warning-fill/70",
  todo: "bg-muted-foreground/25",
};

/** How far a project is, small enough for a list. */
export function StageBar({
  phase,
  drift,
  className,
}: {
  phase: string;
  drift?: PhaseDriftSummary | null;
  className?: string;
}) {
  const progress = stageProgress(phase, drift);
  return (
    <div
      role="img"
      aria-label={`Stage ${progress.current + 1} of ${LIFECYCLE_STAGES.length}: ${LIFECYCLE_STAGES[progress.current].label}`}
      className={cn("grid grid-cols-9 gap-1", className)}
    >
      {LIFECYCLE_STAGES.map((stage, idx) => (
        <span key={stage.label} className={cn("h-1.5 rounded-full", BAR[progress.stateOf(idx)])} />
      ))}
    </div>
  );
}

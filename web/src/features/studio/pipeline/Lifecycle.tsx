import { Link } from "react-router-dom";
import { Check } from "lucide-react";
import { humanizeGate, humanizeGateStatus } from "@/lib/labels";
import { cn } from "@/lib/utils";
import type { PhaseDriftSummary } from "../studioApi";
import { LIFECYCLE_STAGES, stageProgress, type StageState } from "./lifecycle";
import { StageBar } from "./StageBar";

const DOT: Record<StageState, string> = {
  done: "text-success",
  current: "bg-primary text-primary-foreground",
  ahead: "text-warning",
  todo: "text-muted-foreground",
};

const LABEL: Record<StageState, string> = {
  done: "text-muted-foreground",
  current: "font-semibold text-foreground",
  ahead: "text-warning",
  todo: "text-muted-foreground",
};

const GATE_LINK: Record<string, string> = {
  approved: "border-success-fill/40 text-success",
  delegated_approved: "border-success-fill/40 text-success",
  waived: "border-info-fill/40 text-info",
  pending: "border-warning-fill/60 bg-warning-fill/10 text-warning",
  revision_requested: "border-warning-fill/40 text-warning",
  rejected: "border-danger-fill/40 text-danger",
};

/** The stages of the study in a row. Only the gates between them can be opened. */
export function Lifecycle({
  phase,
  drift,
  gateStatus,
  openGate,
  onOpenGate,
}: {
  phase: string;
  drift: PhaseDriftSummary | null;
  gateStatus: Map<string, string>;
  openGate: string | null;
  onOpenGate: () => void;
}) {
  const progress = stageProgress(phase, drift);
  return (
    // The whole row needs about 1000px. Next to the menu, narrower windows get the small bar.
    <section aria-label="Stages of the study" className="@container">
      <div className="space-y-2 @min-[64rem]:hidden">
        <StageBar phase={phase} drift={drift} />
        <p className="text-xs text-muted-foreground">
          Stage {progress.current + 1} of {LIFECYCLE_STAGES.length}:{" "}
          <span className="font-medium text-foreground">
            {LIFECYCLE_STAGES[progress.current].label}
          </span>
        </p>
      </div>

      <ol className="hidden items-center justify-between gap-2 @min-[64rem]:flex">
        {LIFECYCLE_STAGES.map(({ label, gateAfter }, idx) => {
          const state = progress.stateOf(idx);
          const status = gateAfter ? (gateStatus.get(gateAfter) ?? "locked") : "";
          return (
            <li key={label} className="flex items-center gap-2">
              <span
                aria-current={state === "current" ? "step" : undefined}
                title={
                  state === "ahead" ? "Files of this stage already exist" : undefined
                }
                className={cn("flex items-center gap-1.5 whitespace-nowrap text-xs", LABEL[state])}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex h-5 min-w-5 items-center justify-center rounded-full text-xs font-semibold tabular-nums",
                    DOT[state]
                  )}
                >
                  {state === "done" ? <Check className="h-3.5 w-3.5" /> : idx + 1}
                </span>
                {label}
                {state === "done" && <span className="sr-only">, done</span>}
              </span>
              {gateAfter && (
                <Link
                  to={`?gate=${encodeURIComponent(gateAfter)}`}
                  replace
                  onClick={onOpenGate}
                  aria-label={`${humanizeGate(gateAfter)}: ${humanizeGateStatus(status)}`}
                  title={`${humanizeGate(gateAfter)}: ${humanizeGateStatus(status)}`}
                  aria-current={openGate === gateAfter ? "true" : undefined}
                  className={cn(
                    "rounded border px-1.5 py-0.5 text-xs font-semibold transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    GATE_LINK[status] ?? "border-border text-muted-foreground",
                    openGate === gateAfter && "ring-1 ring-current"
                  )}
                >
                  {humanizeGate(gateAfter, true)}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

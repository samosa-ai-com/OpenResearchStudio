import { Tag } from "@/components/ui/status";
import type { PhaseDriftSummary } from "../studioApi";
import { LIFECYCLE_STAGES, stageProgress } from "./stages";
import { StageBar } from "./StageBar";

/** How far the study is and what the files show. */
export function Lifecycle({
  phase,
  drift,
  workflowStatus,
}: {
  phase: string;
  drift: PhaseDriftSummary | null;
  workflowStatus: string;
}) {
  const progress = stageProgress(phase, drift);
  const statusText =
    workflowStatus.charAt(0).toUpperCase() + workflowStatus.slice(1).replace(/_/g, " ");
  return (
    <section aria-label="Stage of the study" className="space-y-2">
      <StageBar phase={phase} drift={drift} />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="text-sm text-muted-foreground">
          {`Stage ${progress.current + 1} of ${LIFECYCLE_STAGES.length}: ${LIFECYCLE_STAGES[progress.current].label}`}
        </p>
        {workflowStatus !== "active" && <Tag>{statusText}</Tag>}
      </div>
    </section>
  );
}

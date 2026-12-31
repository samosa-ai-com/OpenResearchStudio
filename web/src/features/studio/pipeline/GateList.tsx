import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { humanizeGate, humanizeStage } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { GateStatus } from "./GateReview";
import { signedBy } from "./signedBy";
import type { GateRow } from "./types";

/** All gates of the project. Choosing one opens it for review. */
export function GateList({
  gates,
  openGate,
  onOpenGate,
}: {
  gates: GateRow[];
  openGate: string | null;
  onOpenGate: () => void;
}) {
  const waiting = gates.some((gate) => gate.status === "pending");
  return (
    <section>
      <div className="flex items-center gap-2 pb-1">
        <h2 className="text-base font-semibold">Approval gates</h2>
        <InfoTooltip
          title="Approval gates"
          content="Five points at which a person decides whether the study may go on. Your decision is signed and saved with a snapshot of the files. Agents can ask for a review, but they can only pass a gate that you handed over to them in Project settings."
        />
      </div>
      {!waiting && gates.length > 0 && (
        <p className="pb-2 text-sm text-muted-foreground">No gate is waiting for your review.</p>
      )}
      <ul className="divide-y divide-border border-y border-border">
        {gates.map((gate) => (
          <li key={gate.gate_key}>
            <Link
              to={`?gate=${encodeURIComponent(gate.gate_key)}`}
              replace
              onClick={onOpenGate}
              aria-current={openGate === gate.gate_key ? "true" : undefined}
              className={cn(
                "flex items-center gap-x-4 px-3 py-2.5 transition-colors hover:bg-muted",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                openGate === gate.gate_key && "bg-primary/8"
              )}
            >
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-0.5">
              <span className="min-w-0 flex-1 basis-60 text-sm font-medium text-foreground">
                {humanizeGate(gate.gate_key)}
              </span>
              <span className="text-xs text-muted-foreground">
                {signedBy(gate) ? (
                  signedBy(gate)
                ) : (
                  <span className="inline-flex flex-wrap items-center gap-x-2">
                    <GateStatus status={gate.status} />
                    <span>Unlocks {humanizeStage(gate.unlocks_stage)}</span>
                  </span>
                )}
              </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

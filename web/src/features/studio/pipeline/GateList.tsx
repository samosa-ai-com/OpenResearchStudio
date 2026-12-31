import { Link } from "react-router-dom";
import { humanizeGate } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { GateStatus } from "./GateStatus";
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
  onOpenGate: (gateKey: string) => void;
}) {
  return (
    <section aria-labelledby="gates-title">
      <h2 id="gates-title" className="text-base font-semibold">
        Approval gates
      </h2>
      <p className="pb-2 text-sm text-muted-foreground">
        At each gate you decide whether the study goes on.
      </p>
      <ul aria-label="Approval gates" className="divide-y divide-border border-y border-border">
        {gates.map((gate) => {
          const signed = signedBy(gate);
          return (
            <li key={gate.gate_key}>
              <Link
                id={`gate-row-${gate.gate_key}`}
                to={`?gate=${encodeURIComponent(gate.gate_key)}`}
                replace
                onClick={() => onOpenGate(gate.gate_key)}
                aria-current={openGate === gate.gate_key ? "true" : undefined}
                className={cn(
                  "flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5 px-3 py-2.5 transition-colors hover:bg-muted",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  openGate === gate.gate_key && "bg-primary/8"
                )}
              >
                <span className="min-w-0 flex-1 basis-60 break-words text-sm font-medium text-foreground">
                  {humanizeGate(gate.gate_key)}
                </span>
                <span className="break-words text-sm text-muted-foreground">
                  {signed || <GateStatus status={gate.status} />}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

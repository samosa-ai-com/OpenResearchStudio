import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, XCircle } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Status, type StatusTone } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { humanizeGate, humanizeGateStatus, humanizeStage, STAGE_LABELS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { GateReviewPacket } from "../GateReviewPacket";
import { studioApi } from "../studioApi";
import { signedBy } from "./signedBy";
import type { GateRow } from "./types";

type Decision = "approved" | "waived" | "revision_requested" | "rejected";

const DECIDED: Record<Decision, string> = {
  approved: "approved and signed",
  waived: "waived and signed",
  revision_requested: "sent back for revision",
  rejected: "rejected",
};

const GATE_STATUS_TONE: Record<string, StatusTone> = {
  approved: "success",
  delegated_approved: "success",
  waived: "info",
  pending: "warning",
  revision_requested: "warning",
  rejected: "danger",
};

const SETTLED = ["approved", "waived", "delegated_approved"];

const PHASES = Object.keys(STAGE_LABELS);

export function GateStatus({ status }: { status: string }) {
  return (
    <Status tone={GATE_STATUS_TONE[status] ?? "neutral"}>{humanizeGateStatus(status)}</Status>
  );
}

/** One gate: what the agent says, the evidence, and the decision, which stays in view. */
export function GateReview({
  slug,
  gate,
  currentPhase,
  onDecided,
}: {
  slug: string;
  gate: GateRow;
  currentPhase: string;
  onDecided: () => void;
}) {
  const [note, setNote] = useState("");
  const [advance, setAdvance] = useState(true);
  // A locked or settled gate shows its decision buttons only when asked to.
  const [deciding, setDeciding] = useState(false);

  const settled = SETTLED.includes(gate.status);
  const locked = gate.status === "locked";
  const open = deciding || (!settled && !locked);
  const name = humanizeGate(gate.gate_key, true);
  const missing = gate.missing_checks ?? [];
  const movesOn = PHASES.indexOf(gate.unlocks_stage) > PHASES.indexOf(currentPhase);

  const decideM = useMutation({
    mutationFn: (decision: Decision) =>
      studioApi.post(`/projects/${slug}/gates/${gate.gate_key}/decide`, {
        decision,
        reviewer: "human",
        note,
        advance_to_stage: advance && (decision === "approved" || decision === "waived"),
      }),
    onSuccess: (_d, decision) => {
      pushToast(`${name} ${DECIDED[decision]}`);
      setNote("");
      setDeciding(false);
      onDecided();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <section
      aria-labelledby="gate-review-title"
      data-testid={`gate-review-${gate.gate_key}`}
      className="rounded-lg border border-border bg-card"
    >
      <div className="space-y-4 p-4 md:p-5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 space-y-1">
            <h2
              id="gate-review-title"
              tabIndex={-1}
              className="scroll-mt-32 text-xl font-semibold tracking-tight focus:outline-none"
            >
              {humanizeGate(gate.gate_key)}
            </h2>
            <GateStatus status={gate.status} />
          </div>
          <AgentPromptButton
            prompt={agentPrompts.manageGates(slug, gate.gate_key)}
            label="Ask Agent About This Gate"
            size="xs"
            variant="secondary"
          />
        </div>

        {gate.summary && (
          <p className="max-w-3xl whitespace-pre-line text-base text-foreground">{gate.summary}</p>
        )}
        {locked && !gate.summary && (
          <p className="text-sm text-muted-foreground">
            No agent has asked for this review yet.
          </p>
        )}

        {missing.length > 0 && (
          <div className="space-y-1 text-sm">
            <h3 className={cn("font-semibold", settled ? "text-foreground" : "text-warning")}>
              {settled ? "Still missing when signed" : "Still missing"}
            </h3>
            <ul className="list-disc space-y-0.5 pl-5 text-foreground">
              {missing.map((check) => (
                <li key={check}>{check}</li>
              ))}
            </ul>
          </div>
        )}

        {gate.decided_by && (
          <div className="space-y-0.5 text-sm">
            <p className="text-foreground">{signedBy(gate)}</p>
            {gate.reviewer_note && (
              <p className="text-muted-foreground">Note: {gate.reviewer_note}</p>
            )}
            {gate.attestation_id && (
              <p className="text-xs text-muted-foreground">
                Signature <span className="font-mono">{gate.attestation_id.slice(0, 12)}</span>
              </p>
            )}
          </div>
        )}

        <GateReviewPacket slug={slug} gateKey={gate.gate_key} gateTitle={humanizeGate(gate.gate_key)} />
      </div>

      <div
        role="group"
        aria-label={`Your decision on ${name}`}
        className={cn(
          "rounded-b-lg border-t border-border bg-card px-4 py-3 md:px-5",
          // On a phone only the buttons stay in view: with the note they would cover the evidence.
          open &&
            "max-sm:contents sm:sticky sm:bottom-0 sm:z-10 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end sm:gap-x-3 sm:gap-y-2.5"
        )}
      >
        {!open ? (
          <Button size="sm" variant="outline" onClick={() => setDeciding(true)}>
            {settled ? "Change decision" : "Manual Override…"}
          </Button>
        ) : (
          <>
            <label className="block space-y-1 max-sm:border-t max-sm:border-border max-sm:px-4 max-sm:py-3">
              <span className="block text-xs font-medium text-foreground">
                Note{" "}
                <span className="font-normal text-muted-foreground">
                  (optional, kept with your decision)
                </span>
              </span>
              <Input
                autoFocus={deciding}
                className="h-8 text-xs"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            {!settled && movesOn && (
              <label className="flex w-fit items-center gap-2 text-xs text-muted-foreground max-sm:px-4 max-sm:pb-3 sm:order-last sm:col-span-2">
                <input
                  type="checkbox"
                  checked={advance}
                  onChange={(e) => setAdvance(e.target.checked)}
                  className="accent-primary"
                />
                Approving or waiving moves the project on to {humanizeStage(gate.unlocks_stage)}
              </label>
            )}
            <div className="flex flex-wrap items-center gap-2 max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:rounded-b-lg max-sm:border-t max-sm:border-border max-sm:gap-1 max-sm:bg-card max-sm:px-3 max-sm:py-3 max-sm:[&_button]:px-2 max-sm:[&_svg]:hidden">
              {!settled && (
                <>
                  <Button
                    size="sm"
                    disabled={decideM.isPending}
                    onClick={() => decideM.mutate("approved")}
                    data-testid={`approve-${gate.gate_key}`}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={decideM.isPending}
                    onClick={() => decideM.mutate("waived")}
                    data-testid={`waive-${gate.gate_key}`}
                  >
                    Waive
                  </Button>
                </>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={decideM.isPending}
                onClick={() => decideM.mutate("revision_requested")}
              >
                Request Revision
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-danger hover:bg-danger-fill/10 hover:text-danger"
                disabled={decideM.isPending}
                onClick={() => decideM.mutate("rejected")}
              >
                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                Reject
              </Button>
              {deciding && (
                <Button size="sm" variant="ghost" onClick={() => setDeciding(false)}>
                  Cancel
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

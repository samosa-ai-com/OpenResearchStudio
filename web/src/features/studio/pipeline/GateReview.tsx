import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ShieldOff, XCircle } from "lucide-react";
import { ActionsMenu, type MenuAction } from "@/components/ui/ActionsMenu";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { humanizeGate, humanizeStage, STAGE_LABELS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { GateReviewPacket } from "../GateReviewPacket";
import { studioApi } from "../studioApi";
import { GateStatus } from "./GateStatus";
import { signedBy } from "./signedBy";
import type { GateRow } from "./types";

type Decision = "approved" | "waived" | "revision_requested" | "rejected";

const DECIDED: Record<Decision, string> = {
  approved: "approved and signed",
  waived: "waived and signed",
  revision_requested: "sent back for revision",
  rejected: "rejected",
};

const SETTLED = ["approved", "waived", "delegated_approved"];

const PHASES = Object.keys(STAGE_LABELS);

/** One gate: what it is, the evidence, and the decision, which stays in view. */
export function GateReview({
  slug,
  gate,
  currentPhase,
  canClose,
  onClose,
  onDecided,
}: {
  slug: string;
  gate: GateRow;
  currentPhase: string;
  canClose: boolean;
  onClose: () => void;
  onDecided: () => void;
}) {
  const [note, setNote] = useState("");
  const [advance, setAdvance] = useState(true);
  // A locked or settled gate shows its decision buttons only when asked to.
  const [deciding, setDeciding] = useState(false);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocus = useRef(false);

  const settled = SETTLED.includes(gate.status);
  const locked = gate.status === "locked";
  const open = deciding || (!settled && !locked);
  const name = humanizeGate(gate.gate_key, true);
  const missing = gate.missing_checks ?? [];
  const movesOn = PHASES.indexOf(gate.unlocks_stage) > PHASES.indexOf(currentPhase);
  const signed = signedBy(gate);

  useEffect(() => {
    if (open || !restoreFocus.current) return;
    restoreFocus.current = false;
    openerRef.current?.focus();
  }, [open]);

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

  const menuActions: MenuAction[] = [
    ...(!settled
      ? [
          {
            label: "Waive",
            Icon: ShieldOff,
            testId: `waive-${gate.gate_key}`,
            disabled: decideM.isPending,
            onSelect: () => decideM.mutate("waived"),
          },
        ]
      : []),
    {
      label: "Reject",
      Icon: XCircle,
      danger: true,
      disabled: decideM.isPending,
      onSelect: () => decideM.mutate("rejected"),
    },
  ];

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
              className="scroll-mt-32 text-base font-semibold focus:outline-none"
            >
              {humanizeGate(gate.gate_key)}
            </h2>
            {signed ? (
              <p className="text-sm text-muted-foreground">{signed}</p>
            ) : (
              <GateStatus status={gate.status} />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <AgentPromptButton
              prompt={agentPrompts.manageGates(slug, gate.gate_key)}
              label="Ask your agent about this gate"
              size="xs"
              variant="secondary"
            />
            {canClose && (
              <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                Close
              </Button>
            )}
          </div>
        </div>

        {gate.decided_by && gate.reviewer_note && (
          <p className="text-sm text-muted-foreground">Note: {gate.reviewer_note}</p>
        )}

        {gate.summary && (
          <p className="max-w-3xl whitespace-pre-line text-sm text-foreground">{gate.summary}</p>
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

        {gate.attestation_id && (
          <Fold title="Signature">
            <p className="break-all font-mono text-sm text-muted-foreground">
              {gate.attestation_id}
            </p>
          </Fold>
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
          <Button
            ref={openerRef}
            size="sm"
            variant="outline"
            onClick={() => setDeciding(true)}
          >
            {settled ? "Change decision" : "Decide anyway"}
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
            <div className="flex flex-wrap items-center gap-2 max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:rounded-b-lg max-sm:border-t max-sm:border-border max-sm:gap-1 max-sm:bg-card max-sm:px-3 max-sm:py-3 max-sm:[&_button]:px-2">
              {!settled && (
                <Button
                  size="sm"
                  disabled={decideM.isPending}
                  onClick={() => decideM.mutate("approved")}
                  data-testid={`approve-${gate.gate_key}`}
                >
                  Approve
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={decideM.isPending}
                onClick={() => decideM.mutate("revision_requested")}
              >
                Ask for changes
              </Button>
              <ActionsMenu label="More decisions" up actions={menuActions} />
              {deciding && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    restoreFocus.current = true;
                    setDeciding(false);
                  }}
                >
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

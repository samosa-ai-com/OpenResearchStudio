import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { TextButton } from "@/components/ui/listParts";
import { Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { studioApi, type DatasetItem, type PhiFindingItem } from "../studioApi";
import { humanizeKind } from "./helpers";

function AnsweredDescription({ finding }: { finding: PhiFindingItem }) {
  if (finding.kind === "phi_column" && finding.column) {
    return <code className="font-mono text-xs text-foreground">{finding.column}</code>;
  }
  return (
    <span className="text-sm text-foreground">
      {finding.detail || humanizeKind(finding.kind)}
      {finding.file ? ` in ${finding.file}` : ""}
    </span>
  );
}

function QuestionDescription({ finding }: { finding: PhiFindingItem }) {
  if (finding.kind === "phi_column" && finding.column) {
    return (
      <p>
        The column <code className="font-mono text-xs">{finding.column}</code> may hold
        patient data.
        {finding.file ? ` It is in ${finding.file}.` : ""}
      </p>
    );
  }
  return (
    <p>
      {finding.detail || humanizeKind(finding.kind)}
      {finding.file ? ` in ${finding.file}` : ""}
    </p>
  );
}

function answerLabel(disposition: string | undefined): string {
  if (disposition === "confirmed_phi") return "Patient data";
  if (disposition === "remediated") return "Cleaned";
  return "Not patient data";
}

export function Findings({ dataset }: { dataset: DatasetItem }) {
  const qc = useQueryClient();
  // An answer takes its buttons away, so the keyboard goes on from here.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [editing, setEditing] = useState<Record<string, boolean>>({});
  const decideM = useMutation({
    mutationFn: ({
      findingHash,
      decision,
      column,
    }: {
      findingHash: string;
      decision: "confirmed_phi" | "dismissed_fp";
      column?: string;
    }) =>
      studioApi.post(`/datasets/${dataset.id}/phi-findings/${findingHash}/decide`, {
        decision,
        column,
        escalate_dataset: decision === "confirmed_phi",
        note:
          decision === "dismissed_fp"
            ? "Dismissed as false positive by researcher"
            : "Confirmed PHI by researcher",
      }),
    onSuccess: (_, vars) => {
      pushToast(
        vars.decision === "dismissed_fp"
          ? "Marked as not patient data"
          : "Marked as patient data. Cloud agents cannot see its rows."
      );
      setEditing((prev) => ({ ...prev, [vars.findingHash]: false }));
      rootRef.current?.focus();
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const pendingHash = decideM.isPending ? decideM.variables?.findingHash : null;
  const unanswered = dataset.phi_findings.filter(
    (f) => !f.disposition || f.disposition === "unreviewed"
  );
  const answered = dataset.phi_findings.filter(
    (f) => f.disposition && f.disposition !== "unreviewed"
  );

  const vote = (
    finding: PhiFindingItem,
    decision: "confirmed_phi" | "dismissed_fp"
  ) => {
    if (!finding.finding_hash) return;
    decideM.mutate({
      findingHash: finding.finding_hash,
      decision,
      column: finding.column,
    });
  };

  return (
    <div ref={rootRef} tabIndex={-1} className="space-y-4 focus:outline-none">
      {unanswered.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-foreground">Is this patient data?</h3>
          <ul className="divide-y divide-border">
            {unanswered.map((f, idx) => {
              const key = f.finding_hash ?? `${dataset.id}-${idx}`;
              const busy = Boolean(f.finding_hash && pendingHash === f.finding_hash);
              return (
                <li key={key} className="space-y-2 py-3 text-sm">
                  <QuestionDescription finding={f} />
                  {f.finding_hash && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => vote(f, "confirmed_phi")}
                      >
                        Yes, patient data
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => vote(f, "dismissed_fp")}
                      >
                        No
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {answered.length > 0 && (
        <Fold title="Already answered" hint={String(answered.length)}>
          <ul className="divide-y divide-border">
            {answered.map((f, idx) => {
              const hash = f.finding_hash;
              const isEditing = Boolean(hash && editing[hash]);
              const busy = Boolean(hash && pendingHash === hash);
              const key = hash ?? `${dataset.id}-a-${idx}`;
              return (
                <li key={key} className="space-y-2 py-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <AnsweredDescription finding={f} />
                      <Tag>{answerLabel(f.disposition)}</Tag>
                    </div>
                    {hash && !isEditing && (
                      <TextButton
                        onClick={() => setEditing((prev) => ({ ...prev, [hash]: true }))}
                      >
                        Change
                      </TextButton>
                    )}
                  </div>
                  {hash && isEditing && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        autoFocus
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => vote(f, "confirmed_phi")}
                      >
                        Yes, patient data
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => vote(f, "dismissed_fp")}
                      >
                        No
                      </Button>
                      <TextButton
                        onClick={() => {
                          setEditing((prev) => ({ ...prev, [hash]: false }));
                          rootRef.current?.focus();
                        }}
                      >
                        Cancel
                      </TextButton>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Fold>
      )}
    </div>
  );
}

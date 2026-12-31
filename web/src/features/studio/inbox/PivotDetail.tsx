import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { studioApi } from "../studioApi";
import type { PivotInboxItem } from "./types";

type DecidablePivot = Pick<
  PivotInboxItem,
  "id" | "project_slug" | "title" | "rationale" | "options"
> &
  Partial<Pick<PivotInboxItem, "revision_type" | "impact_class">>;

function approvalNote(pivot: DecidablePivot): string | null {
  if (pivot.revision_type === "journal_migration") return "Approving it reopens Gate 4.";
  if (pivot.impact_class === "Class A") return "Approving it reopens Gate 1 and Gate 2.";
  if (pivot.impact_class === "Class B") return "Approving it reopens Gate 2.";
  if (pivot.impact_class === "Class C") return "Approving it reopens no gate.";
  return null;
}

/** A proposed change to the study: read the reason, pick an option, approve or reject. */
export function PivotDetail({ pivot, onDone }: { pivot: DecidablePivot; onDone: () => void }) {
  const options = Array.isArray(pivot.options) ? pivot.options : [];
  const [selectedOpt, setSelectedOpt] = useState(options[0]?.label || options[0]?.name || "");
  const note = approvalNote(pivot);

  const decideM = useMutation({
    mutationFn: (decision: "approved" | "rejected") =>
      studioApi.post(`/projects/${encodeURIComponent(pivot.project_slug)}/pivots/${pivot.id}/decide`, {
        decision,
        chosen_option: selectedOpt,
        actor: "human",
      }),
    onSuccess: (_d, decision) => {
      pushToast(decision === "approved" ? "Change approved" : "Change rejected");
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <div className="space-y-5 text-sm">
      {pivot.rationale && (
        <p className="whitespace-pre-line text-foreground">{pivot.rationale}</p>
      )}

      {options.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="mb-2 font-semibold text-foreground">Choose an option</legend>
          {options.map((opt, idx) => {
            const label = opt.label || opt.name || `Option ${idx + 1}`;
            const more = opt.description || opt.detail || opt.trade_offs;
            const picked = selectedOpt === label;
            return (
              <label
                key={label}
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 transition-colors",
                  picked ? "border-primary bg-primary/8" : "border-border hover:bg-muted"
                )}
              >
                <input
                  type="radio"
                  name={`pivot-${pivot.id}`}
                  checked={picked}
                  onChange={() => setSelectedOpt(label)}
                  className="mt-1 accent-primary"
                />
                <span className="min-w-0">
                  <span className="font-medium text-foreground">{label}</span>
                  {more && <span className="block text-sm text-muted-foreground">{more}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
      )}

      <div className="space-y-3 border-t border-border pt-4">
        {note && <p className="text-sm text-muted-foreground">{note}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={decideM.isPending}
            onClick={() => decideM.mutate("approved")}
          >
            Approve
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={decideM.isPending}
            onClick={() => decideM.mutate("rejected")}
          >
            Reject
          </Button>
        </div>
      </div>
    </div>
  );
}

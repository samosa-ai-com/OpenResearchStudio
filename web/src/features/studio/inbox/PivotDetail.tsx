import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { studioApi } from "../studioApi";
import type { PivotInboxItem } from "./types";

type DecidablePivot = Pick<PivotInboxItem, "id" | "project_slug" | "title" | "rationale" | "options">;

/** A proposed change to the study: read the reason, pick an option, approve or reject. */
export function PivotDetail({ pivot, onDone }: { pivot: DecidablePivot; onDone: () => void }) {
  const options = Array.isArray(pivot.options) ? pivot.options : [];
  const [selectedOpt, setSelectedOpt] = useState(options[0]?.label || options[0]?.name || "");

  const decideM = useMutation({
    mutationFn: (decision: "approved" | "rejected") =>
      studioApi.post(`/projects/${encodeURIComponent(pivot.project_slug)}/pivots/${pivot.id}/decide`, {
        decision,
        chosen_option: selectedOpt,
        actor: "human",
      }),
    onSuccess: (_d, decision) => {
      pushToast(`Pivot "${pivot.title}" ${decision}`);
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <div className="space-y-5 text-sm">
      {pivot.rationale && (
        <section className="space-y-1">
          <h3 className="font-semibold text-foreground">Why</h3>
          <p className="whitespace-pre-line text-foreground">{pivot.rationale}</p>
        </section>
      )}

      {options.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="mb-2 font-semibold text-foreground">Select option</legend>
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
                  {more && <span className="block text-xs text-muted-foreground">{more}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <Button
          type="button"
          size="sm"
          disabled={decideM.isPending}
          onClick={() => decideM.mutate("approved")}
        >
          Approve &amp; Reopen Impacted Gates
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={decideM.isPending}
          onClick={() => decideM.mutate("rejected")}
        >
          Reject Pivot
        </Button>
      </div>
    </div>
  );
}

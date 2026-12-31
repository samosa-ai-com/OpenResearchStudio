import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { GitBranch } from "lucide-react";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { studioApi } from "../studioApi";
import { formatRelativeTime } from "../useLiveStudioStatus";
import type { PivotInboxItem } from "./types";

export function PivotDecisionCard({
  pivot,
  onMutated,
}: {
  pivot: PivotInboxItem;
  onMutated: () => void;
}) {
  const firstOpt =
    pivot.options?.[0]?.label || pivot.options?.[0]?.name || "";
  const [selectedOpt, setSelectedOpt] = useState(firstOpt);

  const decideM = useMutation({
    mutationFn: (decision: "approved" | "rejected") =>
      studioApi.post(`/projects/${encodeURIComponent(pivot.project_slug)}/pivots/${pivot.id}/decide`, {
        decision,
        chosen_option: selectedOpt,
        actor: "human",
      }),
    onSuccess: (_d, decision) => {
      pushToast(`Pivot "${pivot.title}" ${decision}`);
      onMutated();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <Card className="border-warning-fill/40">
      <CardHeader className="space-y-1.5 pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <Status tone="warning" className="capitalize">
            {pivot.impact_class}
          </Status>
          <Tag>
            <GitBranch className="h-3 w-3" aria-hidden="true" />
            Study Pivot Proposal
          </Tag>
          <Link
            to={`/projects/${encodeURIComponent(pivot.project_slug)}/pipeline`}
            className={cn(factLinkClass, "text-xs font-medium text-foreground")}
          >
            {pivot.project_name}
          </Link>
          <span className="text-xs text-muted-foreground">
            {formatRelativeTime(pivot.created_at)}
          </span>
        </div>
        <CardTitle className="text-sm">{pivot.title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        {pivot.rationale && <p className="text-muted-foreground">{pivot.rationale}</p>}
        {Array.isArray(pivot.options) && pivot.options.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-foreground">Select option:</div>
            <div className="flex flex-wrap gap-1.5">
              {pivot.options.map((opt, idx) => {
                const label = opt.label || opt.name || `Option ${idx + 1}`;
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setSelectedOpt(label)}
                    className={cn(
                      "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                      selectedOpt === label
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-background text-muted-foreground hover:bg-muted",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={decideM.isPending}
            onClick={() => decideM.mutate("rejected")}
          >
            Reject Pivot
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={decideM.isPending}
            onClick={() => decideM.mutate("approved")}
          >
            Approve &amp; Reopen Impacted Gates
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

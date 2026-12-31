import type { ComponentProps, ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, GitBranch, Inbox } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { factLinkClass } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { describePhaseDrift, humanizeStage, plural } from "@/lib/labels";
import { agentPrompts } from "../agentPrompts";
import { studioApi, type PhaseDriftSummary } from "../studioApi";
import type { RevisionRow } from "./types";

function Notice({
  icon,
  children,
  actions,
  ...item
}: { icon: ReactNode; actions?: ReactNode } & ComponentProps<"li">) {
  return (
    <li {...item} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 text-sm">
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-2.5 [&>svg]:mt-0.5 [&>svg]:h-4 [&>svg]:w-4 [&>svg]:shrink-0">
        {icon}
        <div className="min-w-0">{children}</div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </li>
  );
}

/** What else needs attention in this project, one line each. Renders nothing when there is nothing. */
export function Notices({
  slug,
  projectId,
  drift,
  revisions,
  onChanged,
}: {
  slug: string;
  projectId: string;
  drift: PhaseDriftSummary | null;
  revisions: RevisionRow[];
  onChanged: () => void;
}) {
  const requestsQ = useQuery({
    queryKey: ["studio", "human-requests", "open", slug],
    queryFn: () =>
      studioApi.get<{ requests: Array<{ id: string; title: string }> }>(
        `/human-requests?status=open&project_id=${encodeURIComponent(slug)}`
      ),
  });
  const requests = requestsQ.data?.requests ?? [];
  const proposed = revisions.filter((r) => r.status === "proposed");

  const syncM = useMutation({
    mutationFn: (phase: string) => studioApi.patch(`/projects/${slug}`, { current_phase: phase }),
    onSuccess: (_d, phase) => {
      pushToast(`Phase set to ${humanizeStage(phase)}`);
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  const ackM = useMutation({
    mutationFn: (fingerprint?: string) =>
      studioApi.post("/alerts/acknowledge", {
        alert_kind: "phase_drift",
        entity_id: projectId,
        fingerprint,
      }),
    onSuccess: () => {
      pushToast("Alert acknowledged");
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  const restoreM = useMutation({
    mutationFn: () =>
      studioApi.del(`/alerts/acknowledge/phase_drift/${encodeURIComponent(projectId)}`),
    onSuccess: () => {
      pushToast("Alert restored");
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  if (requests.length === 0 && proposed.length === 0 && !drift?.out_of_sync) return null;

  return (
    <ul className="divide-y divide-border border-y border-border">
      {requests.length > 0 && (
        <Notice icon={<Inbox className="text-warning" aria-hidden="true" />}>
          {plural(requests.length, "inbox request")} waiting on you:{" "}
          <Link
            to={`/inbox?id=${encodeURIComponent(requests[0].id)}`}
            className={`${factLinkClass} inline font-medium`}
          >
            {requests[0].title}
          </Link>
        </Notice>
      )}

      {proposed.length > 0 && (
        <Notice icon={<GitBranch className="text-warning" aria-hidden="true" />}>
          {plural(proposed.length, "study pivot")} to decide:{" "}
          <a href="#study-pivots" className={`${factLinkClass} inline font-medium`}>
            {proposed[0].title}
          </a>
        </Notice>
      )}

      {drift?.out_of_sync && !drift.acknowledged && (
        <Notice
          data-testid="phase-drift-banner"
          icon={<AlertTriangle className="text-warning" aria-hidden="true" />}
          actions={
            <>
              {drift.bypassed_gates.length === 0 ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={syncM.isPending}
                  onClick={() => syncM.mutate(drift.detected_stage)}
                >
                  Set phase to {humanizeStage(drift.detected_stage)}
                </Button>
              ) : (
                <AgentPromptButton
                  prompt={agentPrompts.syncProjectPhaseAndGates(slug, drift.summary)}
                  label="Ask Agent to Catch Up"
                  size="xs"
                  variant="secondary"
                  testId="copy-sync-gates-prompt"
                />
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="ack-phase-drift-btn"
                disabled={ackM.isPending}
                onClick={() => ackM.mutate(drift.fingerprint)}
              >
                Acknowledge
              </Button>
            </>
          }
        >
          <p>{describePhaseDrift(drift)}</p>
          {drift.evidence.length > 0 && (
            <p className="text-xs text-muted-foreground">Found: {drift.evidence.join(", ")}</p>
          )}
        </Notice>
      )}

      {drift?.out_of_sync && drift.acknowledged && (
        <li
          data-testid="phase-drift-acknowledged-bar"
          className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs text-muted-foreground"
        >
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
            You acknowledged that the files are ahead of the recorded phase. You will be told again
            if another gate is passed over.
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={restoreM.isPending}
            onClick={() => restoreM.mutate()}
          >
            Show Alert
          </Button>
        </li>
      )}
    </ul>
  );
}

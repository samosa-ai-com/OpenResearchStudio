import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { TextButton } from "@/components/ui/listParts";
import { factLinkClass, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { describePhaseDrift, humanizeStage } from "@/lib/labels";
import { agentPrompts } from "../agentPrompts";
import { studioApi, type PhaseDriftSummary } from "../studioApi";
import { focusPage } from "./focusPage";
import type { RevisionRow } from "./types";

function RowLink({ to, children }: { to: string; children: string }) {
  return (
    <Link to={to} className={`${factLinkClass} break-words text-sm font-medium text-foreground`}>
      {children}
    </Link>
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
  const warningShown = Boolean(drift?.out_of_sync && !drift.acknowledged);

  const syncM = useMutation({
    mutationFn: (phase: string) => studioApi.patch(`/projects/${slug}`, { current_phase: phase }),
    onSuccess: (_d, phase) => {
      pushToast(`The project is now at ${humanizeStage(phase)}`);
      focusPage();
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
      pushToast("Warning hidden");
      focusPage();
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  if (requests.length === 0 && proposed.length === 0 && !warningShown) return null;

  const shownRequests = requests.slice(0, 3);
  const shownChanges = proposed.slice(0, 3);
  const hiddenCount = requests.length - shownRequests.length + proposed.length - shownChanges.length;

  return (
    <section aria-labelledby="waiting-title">
      <h2 id="waiting-title" className="pb-2 text-base font-semibold">
        Waiting for you
      </h2>
      <ul aria-label="Waiting for you" className="divide-y divide-border border-y border-border">
        {shownRequests.map((request) => (
          <li key={request.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2.5">
            <RowLink to={`/inbox?id=${encodeURIComponent(request.id)}`}>{request.title}</RowLink>
            <Tag>Request</Tag>
          </li>
        ))}
        {shownChanges.map((revision) => (
          <li key={revision.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2.5">
            <RowLink to={`/inbox?id=${encodeURIComponent(`pivot:${revision.id}`)}`}>
              {revision.title}
            </RowLink>
            <Tag>Change to the study</Tag>
          </li>
        ))}
        {hiddenCount > 0 && (
          <li className="py-2.5">
            <Link
              to={`/inbox?project=${encodeURIComponent(slug)}`}
              className={`${factLinkClass} text-sm font-medium text-foreground`}
            >
              {`${hiddenCount} more in the Inbox`}
            </Link>
          </li>
        )}
        {warningShown && drift && (
          <li data-testid="phase-drift-banner" className="space-y-2 py-3 text-sm">
            <p>{describePhaseDrift(drift)}</p>
            {drift.evidence.length > 0 && (
              <Fold title="Why">
                <p className="text-sm text-muted-foreground">{drift.evidence.join(", ")}</p>
              </Fold>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {drift.bypassed_gates.length === 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={syncM.isPending}
                  onClick={() => syncM.mutate(drift.detected_stage)}
                >
                  {`Move the project to ${humanizeStage(drift.detected_stage)}`}
                </Button>
              ) : (
                <AgentPromptButton
                  prompt={agentPrompts.syncProjectPhaseAndGates(slug, drift.summary)}
                  label="Ask your agent to catch up"
                  size="xs"
                  testId="copy-sync-gates-prompt"
                />
              )}
              <TextButton
                data-testid="ack-phase-drift-btn"
                disabled={ackM.isPending}
                onClick={() => ackM.mutate(drift.fingerprint)}
              >
                Hide this warning
              </TextButton>
            </div>
          </li>
        )}
      </ul>
    </section>
  );
}

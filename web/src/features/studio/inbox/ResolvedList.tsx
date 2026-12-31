import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { studioApi } from "../studioApi";
import { formatRelativeTime } from "../useLiveStudioStatus";
import { projectPath } from "./items";
import type { DismissedAlertItem, HumanRequestDTO } from "./types";

function DismissedAlert({ alert, onChanged }: { alert: DismissedAlertItem; onChanged: () => void }) {
  const restoreM = useMutation({
    mutationFn: () =>
      studioApi.del(
        `/alerts/acknowledge/${encodeURIComponent(alert.alert_kind)}/${encodeURIComponent(alert.entity_id)}`
      ),
    onSuccess: () => {
      pushToast("Alert restored");
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div className="min-w-0 flex-1 basis-60 space-y-1">
        <h3 className="break-words text-sm font-medium text-foreground">{alert.title}</h3>
        <div className="flex flex-wrap items-center gap-x-2">
          <Tag className="capitalize">{alert.alert_kind.replace(/_/g, " ")}</Tag>
          {alert.project_name && <Tag>{alert.project_name}</Tag>}
          {alert.acknowledged_at && (
            <Tag>Acknowledged {formatRelativeTime(alert.acknowledged_at)}</Tag>
          )}
        </div>
        {alert.summary && (
          <p className="break-words text-xs text-muted-foreground">{alert.summary}</p>
        )}
        {alert.note && <p className="break-words text-xs text-muted-foreground">{alert.note}</p>}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={restoreM.isPending}
        onClick={() => restoreM.mutate()}
      >
        Restore Alert
      </Button>
    </li>
  );
}

function ResolvedRequest({ req, highlighted }: { req: HumanRequestDTO; highlighted: boolean }) {
  const ref = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView?.({ block: "center" });
  }, [highlighted]);
  const artifactInProject =
    req.project_slug &&
    !req.response_artifact.startsWith("/") &&
    !req.response_artifact.includes("://");
  return (
    <li
      ref={ref}
      aria-current={highlighted || undefined}
      className={cn(
        "flex flex-wrap items-start justify-between gap-3 py-3",
        highlighted && "-mx-3 rounded-md bg-primary/8 px-3"
      )}
    >
      <div className="min-w-0 flex-1 basis-60 space-y-1">
        <h3 className="break-words text-sm font-medium text-foreground">{req.title}</h3>
        <div className="flex flex-wrap items-center gap-x-2">
          <Status tone={req.status === "fulfilled" ? "success" : "neutral"} className="capitalize">
            {req.status}
          </Status>
          {req.project_name && <Tag>{req.project_name}</Tag>}
          {req.resolved_at && <Tag>{formatRelativeTime(req.resolved_at)}</Tag>}
        </div>
        {req.response_text && (
          <p className="break-words text-xs text-muted-foreground">{req.response_text}</p>
        )}
        {req.response_artifact && (
          <p className="break-all font-mono text-xs text-foreground">
            {artifactInProject && req.project_slug ? (
              <Link
                to={`${projectPath(req.project_slug, "files")}?path=${encodeURIComponent(req.response_artifact)}`}
                className={factLinkClass}
              >
                {req.response_artifact}
              </Link>
            ) : (
              req.response_artifact
            )}
          </p>
        )}
      </div>
      <AgentPromptButton
        prompt={agentPrompts.resumeAfterHumanRequest({
          id: req.id,
          title: req.title,
          status: req.status,
          projectSlug: req.project_slug,
          responseArtifact: req.response_artifact,
          responseText: req.response_text,
        })}
        label="Copy Resume Prompt"
        size="xs"
        variant="secondary"
      />
    </li>
  );
}

/** What has been answered or dismissed. */
export function ResolvedList({
  requests,
  alerts,
  highlightId,
  onChanged,
}: {
  requests: HumanRequestDTO[];
  alerts: DismissedAlertItem[];
  highlightId: string | null;
  onChanged: () => void;
}) {
  if (requests.length === 0 && alerts.length === 0) {
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">
        No resolved requests or dismissed alerts yet.
      </p>
    );
  }
  return (
    <div className="max-w-4xl space-y-6">
      {requests.length > 0 && (
        <section>
          <h2 className="text-xs font-medium text-muted-foreground">
            Resolved requests ({requests.length})
          </h2>
          <ul className="divide-y divide-border">
            {requests.map((req) => (
              <ResolvedRequest key={req.id} req={req} highlighted={highlightId === req.id} />
            ))}
          </ul>
        </section>
      )}
      {alerts.length > 0 && (
        <section>
          <h2 className="text-xs font-medium text-muted-foreground">
            Dismissed alerts ({alerts.length})
          </h2>
          <ul className="divide-y divide-border">
            {alerts.map((alert) => (
              <DismissedAlert
                key={`${alert.alert_kind}:${alert.entity_id}`}
                alert={alert}
                onChanged={onChanged}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { TextButton } from "@/components/ui/listParts";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { studioApi } from "../studioApi";
import { formatRelativeTime } from "../useLiveStudioStatus";
import { projectPath } from "./items";
import type { DismissedAlertItem, HumanRequestDTO } from "./types";

/** At most two lines, with the rest one press away. */
function ShortText({ children }: { children: string }) {
  const [open, setOpen] = useState(false);
  const long = children.length > 180 || children.split("\n").length > 2;
  return (
    <div className="space-y-1">
      <p
        className={cn(
          "whitespace-pre-line break-words text-sm text-muted-foreground",
          long && !open && "line-clamp-2"
        )}
      >
        {children}
      </p>
      {long && (
        <TextButton aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show all of it"}
        </TextButton>
      )}
    </div>
  );
}

function DismissedAlert({ alert, onChanged }: { alert: DismissedAlertItem; onChanged: () => void }) {
  const restoreM = useMutation({
    mutationFn: () =>
      studioApi.del(
        `/alerts/acknowledge/${encodeURIComponent(alert.alert_kind)}/${encodeURIComponent(alert.entity_id)}`
      ),
    onSuccess: () => {
      pushToast("Warning is back in the list");
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div className="min-w-0 flex-1 basis-60 space-y-1">
        <h3 className="break-words text-sm font-medium text-foreground">{alert.title}</h3>
        <div className="flex flex-wrap items-center gap-x-2">
          {alert.project_name && <Tag>{alert.project_name}</Tag>}
          {alert.acknowledged_at && (
            <Tag>Hidden {formatRelativeTime(alert.acknowledged_at)}</Tag>
          )}
        </div>
        {alert.summary && <ShortText>{alert.summary}</ShortText>}
        {alert.note && (
          <p className="break-words text-sm text-muted-foreground">{alert.note}</p>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={restoreM.isPending}
        onClick={() => restoreM.mutate()}
      >
        Bring back
      </Button>
    </li>
  );
}

function ResolvedRequest({ req, highlighted }: { req: HumanRequestDTO; highlighted: boolean }) {
  const ref = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView?.({ block: "center" });
  }, [highlighted]);
  const artifact = req.response_artifact ?? "";
  const datasetMatch = /^dataset:([^\s,]+)$/.exec(artifact);
  const artifactInProject =
    Boolean(req.project_slug) &&
    Boolean(artifact) &&
    !artifact.startsWith("/") &&
    !artifact.includes("://") &&
    !artifact.startsWith("dataset:") &&
    !artifact.startsWith("paper:") &&
    !artifact.startsWith("${secret:") &&
    !artifact.includes(", ");
  const statusLabel =
    req.status === "fulfilled" ? "Answered" : req.status === "dismissed" ? "Skipped" : req.status;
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
          <Status tone={req.status === "fulfilled" ? "success" : "neutral"}>{statusLabel}</Status>
          {req.project_name && <Tag>{req.project_name}</Tag>}
          {req.resolved_at && <Tag>{formatRelativeTime(req.resolved_at)}</Tag>}
        </div>
        {/* "Dismissed by human" is what a skip without a reason is stored as. */}
        {req.response_text && req.response_text !== "Dismissed by human" && (
          <ShortText>{req.response_text}</ShortText>
        )}
        {artifact && (
          <p className="break-all font-mono text-xs text-foreground">
            {datasetMatch && req.project_slug ? (
              <Link
                to={`${projectPath(req.project_slug, "data")}?dataset=${encodeURIComponent(datasetMatch[1])}`}
                className={factLinkClass}
              >
                {artifact}
              </Link>
            ) : artifactInProject && req.project_slug ? (
              <Link
                to={`${projectPath(req.project_slug, "files")}?path=${encodeURIComponent(artifact)}`}
                className={factLinkClass}
              >
                {artifact}
              </Link>
            ) : (
              artifact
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
        label="Tell your agent"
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
  const [showAll, setShowAll] = useState(false);
  if (requests.length === 0 && alerts.length === 0) {
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">Nothing here yet.</p>
    );
  }
  const both = requests.length > 0 && alerts.length > 0;
  const first = requests.slice(0, 20);
  const highlighted = highlightId ? requests.find((r) => r.id === highlightId) : undefined;
  const visibleRequests =
    showAll || requests.length <= 20
      ? requests
      : highlighted && !first.some((r) => r.id === highlighted.id)
        ? [...first, highlighted]
        : first;
  return (
    <div className="max-w-4xl space-y-6">
      {requests.length > 0 && (
        <section>
          {both && (
            <h2 className="text-sm font-medium text-muted-foreground">Answered requests</h2>
          )}
          <ul className="divide-y divide-border">
            {visibleRequests.map((req) => (
              <ResolvedRequest key={req.id} req={req} highlighted={highlightId === req.id} />
            ))}
          </ul>
          {!showAll && requests.length > 20 && (
            <TextButton className="py-2" onClick={() => setShowAll(true)}>
              Show all {requests.length}
            </TextButton>
          )}
        </section>
      )}
      {alerts.length > 0 && (
        <section>
          {both && <h2 className="text-sm font-medium text-muted-foreground">Hidden warnings</h2>}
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

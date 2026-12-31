import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { factLinkClass } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { describePhaseDrift, humanizeStage, plural, TASK_STATUS_LABELS } from "@/lib/labels";
import { studioApi } from "../studioApi";
import { projectPath, type InboxSource } from "./items";
import { PivotDetail } from "./PivotDetail";
import { RequestDetail } from "./RequestDetail";
import type { TaskInboxItem } from "./types";

interface Callbacks {
  /** The item has been dealt with: reload, and go to the next one. */
  onDone: () => void;
  /** Something changed, but the item still waits: only reload. */
  onChanged: () => void;
}

const primaryLink = buttonVariants({ size: "sm" });

function Body({ children }: { children: ReactNode }) {
  return <div className="space-y-5 text-sm text-foreground">{children}</div>;
}

function Actions({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">{children}</div>
  );
}

type AlertRef = { alert_kind: string; entity_id: string; fingerprint?: string };

function AcknowledgeButton({
  alert,
  onDone,
  children,
  testId,
}: {
  alert: AlertRef;
  onDone: () => void;
  children: ReactNode;
  testId?: string;
}) {
  const ackM = useMutation({
    mutationFn: () => studioApi.post("/alerts/acknowledge", alert),
    onSuccess: () => {
      pushToast("Alert acknowledged and cleared");
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid={testId}
      disabled={ackM.isPending}
      onClick={() => ackM.mutate()}
    >
      {children}
    </Button>
  );
}

function ResolveThreadButton({ commentId, onDone }: { commentId: string; onDone: () => void }) {
  const resolveM = useMutation({
    mutationFn: () =>
      studioApi.patch(`/comments/${encodeURIComponent(commentId)}`, { status: "resolved" }),
    onSuccess: () => {
      pushToast("Comment thread resolved");
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={resolveM.isPending}
      onClick={() => resolveM.mutate()}
    >
      Resolve Thread
    </Button>
  );
}

function TaskDetail({ task, onDone, onChanged }: { task: TaskInboxItem } & Callbacks) {
  const statusM = useMutation({
    mutationFn: (status: string) => studioApi.patch(`/tasks/${task.id}`, { status }),
    onSuccess: (_d, status) => {
      pushToast("Task status updated");
      // An agent's own task is only here while it is blocked.
      const yours = task.owner === "human" || task.owner === "joint";
      if (status === "done" || (!yours && status !== "blocked")) onDone();
      else onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  return (
    <Body>
      {task.description && <p className="whitespace-pre-line">{task.description}</p>}
      <p className="text-muted-foreground">Stage: {humanizeStage(task.phase)}</p>
      <Actions>
        <Button
          type="button"
          size="sm"
          disabled={statusM.isPending}
          onClick={() => statusM.mutate("done")}
        >
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          Mark done
        </Button>
        <select
          aria-label={`Status for ${task.title}`}
          value={task.status}
          disabled={statusM.isPending}
          onChange={(e) => statusM.mutate(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs disabled:opacity-60"
        >
          {Object.entries(TASK_STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Actions>
    </Body>
  );
}

/** What there is to know and do about one inbox item. Its title and project are shown above it. */
export function ItemDetail({ source, onDone, onChanged }: { source: InboxSource } & Callbacks) {
  switch (source.type) {
    case "request":
      return <RequestDetail req={source.request} onDone={onDone} />;

    case "pivot":
      return <PivotDetail pivot={source.pivot} onDone={onDone} />;

    case "task":
      return <TaskDetail task={source.task} onDone={onDone} onChanged={onChanged} />;

    case "gate": {
      const { gate } = source;
      return (
        <Body>
          {gate.summary && <p className="whitespace-pre-line">{gate.summary}</p>}
          <Actions>
            <Link
              to={`${projectPath(gate.project_slug, "pipeline")}?gate=${encodeURIComponent(gate.gate_key)}`}
              className={primaryLink}
            >
              Open Gate Review
            </Link>
          </Actions>
        </Body>
      );
    }

    case "papers":
      return (
        <Body>
          <p>Get each PDF from its publisher, then add it to the project&apos;s literature.</p>
          <ul className="divide-y divide-border border-y border-border">
            {source.papers.map((paper) => (
              <li key={paper.id} className="flex items-start justify-between gap-4 py-2.5">
                <span className="min-w-0 break-words">{paper.title}</span>
                {paper.publisher_url && (
                  <a
                    href={paper.publisher_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Publisher page for ${paper.title}`}
                    className={`${factLinkClass} shrink-0 gap-1`}
                  >
                    Publisher
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                )}
              </li>
            ))}
          </ul>
          <Link to={projectPath(source.papers[0].project_slug, "literature")} className={primaryLink}>
            Add PDFs in Literature
          </Link>
        </Body>
      );

    case "template": {
      const { template } = source;
      return (
        <Body>
          <p>The submission needs this journal&apos;s template.</p>
          <Actions>
            <Link to={projectPath(template.project_slug, "submission")} className={primaryLink}>
              Open Submission
            </Link>
            {template.official_url && (
              <a
                href={template.official_url}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Official template page
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )}
          </Actions>
        </Body>
      );
    }

    case "phi": {
      const { dataset } = source;
      return (
        <Body>
          <p>{plural(dataset.unreviewed_high_phi_count, "unreviewed high-PHI finding")}.</p>
          <p className="text-muted-foreground">
            Confirm or redact findings in Data to clear this safety alert.
          </p>
          <Actions>
            <Link
              to={dataset.project_slug ? projectPath(dataset.project_slug, "data") : "/data"}
              className={primaryLink}
            >
              Review PHI Findings
            </Link>
          </Actions>
        </Body>
      );
    }

    case "comment": {
      const { comment } = source;
      const file = `${projectPath(comment.project_slug, "files")}?path=${encodeURIComponent(comment.artifact_path)}`;
      return (
        <Body>
          <p className="text-muted-foreground">
            On <span className="break-words font-mono text-xs text-foreground">{comment.artifact_path}</span>
            {comment.author_role && <> by {comment.author_role}</>}
          </p>
          <Actions>
            <Link to={file} className={primaryLink}>
              Open File
            </Link>
            <ResolveThreadButton commentId={comment.id} onDone={onDone} />
            <AcknowledgeButton
              alert={{
                alert_kind: "comment_alert",
                entity_id: comment.id,
                fingerprint: comment.fingerprint,
              }}
              onDone={onDone}
            >
              Dismiss Alert
            </AcknowledgeButton>
          </Actions>
        </Body>
      );
    }

    case "batch": {
      const { batch } = source;
      return (
        <Body>
          <p className="text-muted-foreground">{plural(batch.record_count, "record")} in this batch</p>
          {batch.anomalies.length > 0 && (
            <ul className="list-disc space-y-1 pl-5">
              {batch.anomalies.map((anomaly, i) => (
                <li key={i} className="break-words">
                  {typeof anomaly === "string" ? anomaly : JSON.stringify(anomaly)}
                </li>
              ))}
            </ul>
          )}
          <Actions>
            <Link to={projectPath(batch.project_slug, "data")} className={primaryLink}>
              Inspect in Data
            </Link>
            <AcknowledgeButton
              alert={{
                alert_kind: "failed_batch",
                entity_id: batch.id,
                fingerprint: batch.fingerprint,
              }}
              onDone={onDone}
            >
              Acknowledge
            </AcknowledgeButton>
          </Actions>
        </Body>
      );
    }

    case "drift": {
      const { drift } = source;
      return (
        <Body>
          <p className="break-words">{describePhaseDrift(drift)}</p>
          <Actions>
            <Link to={projectPath(drift.project_slug, "pipeline")} className={primaryLink}>
              Open project overview
            </Link>
            <AcknowledgeButton
              testId={`ack-drift-${drift.project_slug}`}
              alert={{
                alert_kind: "phase_drift",
                entity_id: drift.project_id,
                fingerprint: drift.fingerprint,
              }}
              onDone={onDone}
            >
              Acknowledge
            </AcknowledgeButton>
          </Actions>
        </Body>
      );
    }
  }
}

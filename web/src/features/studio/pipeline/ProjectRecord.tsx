import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight, RotateCcw } from "lucide-react";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { humanizeGate, humanizeStage, plural } from "@/lib/labels";
import { studioApi } from "../studioApi";
import type { BatchQcRow, CommitDetail, CommitRow, ProvenanceSnapshot } from "./types";

const fileLink = (slug: string, path: string) =>
  `/projects/${encodeURIComponent(slug)}/files?path=${encodeURIComponent(path)}`;

function Part({
  title,
  count,
  about,
  children,
}: {
  title: string;
  count: number;
  about: string;
  children: ReactNode;
}) {
  return (
    <details className="group/part">
      <summary className="flex cursor-pointer list-none items-center gap-2 py-3 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open/part:rotate-90"
          aria-hidden="true"
        />
        <span className="font-medium text-foreground">{title}</span>
        <span className="tabular-nums text-muted-foreground">{count}</span>
      </summary>
      <div className="pb-4 pl-6">
        <p className="pb-2 text-xs text-muted-foreground">{about}</p>
        {count > 0 && <ul className="divide-y divide-border">{children}</ul>}
      </div>
    </details>
  );
}

function Commit({ slug, commit, onChanged }: { slug: string; commit: CommitRow; onChanged: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const detailQ = useQuery({
    queryKey: ["studio", "commit", slug, commit.sha],
    enabled: expanded,
    queryFn: () => studioApi.get<CommitDetail>(`/projects/${slug}/commits/${commit.sha}`),
  });
  const revertM = useMutation({
    mutationFn: () => studioApi.post(`/projects/${slug}/commits/${commit.sha}/revert`),
    onSuccess: () => {
      pushToast("Reverted commit cleanly");
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  return (
    <li className="py-1.5 text-xs">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="min-w-0 flex-1 rounded py-1 text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="break-words font-medium text-foreground">{commit.subject}</span>{" "}
          <span className="text-muted-foreground">
            by {commit.agent_role} during {humanizeStage(commit.phase)},{" "}
            <span className="font-mono">{commit.short_sha}</span>
          </span>
        </button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Revert ${commit.subject}`}
          disabled={revertM.isPending}
          onClick={() => {
            void askToConfirm({
              title: `Revert ${commit.short_sha}?`,
              body: commit.subject,
              confirmLabel: "Revert",
              danger: true,
            }).then((confirmed) => {
              if (confirmed) revertM.mutate();
            });
          }}
        >
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
          Revert
        </Button>
      </div>
      {expanded && (
        <div className="pb-2 text-muted-foreground">
          {detailQ.isPending ? (
            "Loading changes..."
          ) : detailQ.data?.stat ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">
              {detailQ.data.stat}
            </pre>
          ) : (
            "No list of changed files is available."
          )}
        </div>
      )}
    </li>
  );
}

const GATE_TRIGGERS: Record<string, string> = {
  gate_approved: "approved",
  gate_waived: "waived",
  gate_delegated_approved: "approved by an agent you delegated to",
};

function describeTrigger(trigger: string): string {
  const [event, gate] = trigger.split(":");
  if (gate && GATE_TRIGGERS[event]) return `${humanizeGate(gate, true)} ${GATE_TRIGGERS[event]}`;
  return trigger.replace(/[_:]/g, " ");
}

/** What has been kept about the project. Closed until someone wants to look something up. */
export function ProjectRecord({
  slug,
  commits,
  batches,
  onChanged,
}: {
  slug: string;
  commits: CommitRow[];
  batches: BatchQcRow[];
  onChanged: () => void;
}) {
  const runsQ = useQuery({
    queryKey: ["studio", "runs", slug],
    queryFn: () =>
      studioApi.get<{
        runs: Array<{
          id: string;
          run_label: string;
          script_path: string;
          git_commit_sha?: string;
          metrics?: Record<string, unknown>;
        }>;
      }>(`/projects/${slug}/runs`),
  });
  const figuresQ = useQuery({
    queryKey: ["studio", "figures", slug],
    queryFn: () =>
      studioApi.get<{
        figures: Array<{ id?: string; figure_label?: string; rel_path: string; caption?: string }>;
      }>(`/projects/${slug}/figures`),
  });
  const snapshotsQ = useQuery({
    queryKey: ["studio", "provenance", slug],
    queryFn: () =>
      studioApi.get<{ snapshots: ProvenanceSnapshot[] }>(`/projects/${slug}/provenance`),
  });
  const runs = runsQ.data?.runs ?? [];
  const figures = figuresQ.data?.figures ?? [];
  const snapshots = snapshotsQ.data?.snapshots ?? [];

  return (
    <section>
      <h2 className="pb-3 text-base font-semibold">Project record</h2>
      <div className="divide-y divide-border border-y border-border">
        <Part
          title="Analysis runs"
          count={runs.length}
          about={runs.length ? "The scripts behind the results." : "No analysis run has been recorded yet."}
        >
          {runs.map((run) => (
            <li key={run.id} className="space-y-0.5 py-2 text-xs">
              <div className="font-medium text-foreground">{run.run_label}</div>
              <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                <Link to={fileLink(slug, run.script_path)} className={`${factLinkClass} font-mono`}>
                  {run.script_path}
                </Link>
                {run.git_commit_sha && <Tag className="font-mono">{run.git_commit_sha.slice(0, 8)}</Tag>}
                {Object.entries(run.metrics ?? {})
                  .slice(0, 4)
                  .map(([key, value]) => (
                    <Tag key={key} className="font-mono">
                      {key}={String(value)}
                    </Tag>
                  ))}
              </div>
            </li>
          ))}
        </Part>

        <Part
          title="Registered figures"
          count={figures.length}
          about={figures.length ? "Figures that are linked to the analysis." : "No figure has been registered yet."}
        >
          {figures.map((figure, idx) => (
            <li key={figure.id ?? `${figure.rel_path}-${idx}`} className="space-y-0.5 py-2 text-xs">
              <Link
                to={fileLink(slug, figure.rel_path)}
                className={`${factLinkClass} font-medium text-foreground`}
              >
                {figure.figure_label || figure.rel_path}
              </Link>
              {figure.caption && <p className="text-muted-foreground">{figure.caption}</p>}
            </li>
          ))}
        </Part>

        <Part
          title="File history"
          count={commits.length}
          about={
            commits.length
              ? "Every change made through the studio. Reverting one adds a new change and keeps the old one in the history."
              : "Nothing has been changed yet."
          }
        >
          {commits.map((commit) => (
            <Commit key={commit.sha} slug={slug} commit={commit} onChanged={onChanged} />
          ))}
        </Part>

        <Part
          title="Snapshots"
          count={snapshots.length}
          about={
            snapshots.length
              ? "A fingerprint of all files, saved when a gate is signed or an analysis is run. It shows whether anything changed since."
              : "Signing a gate or running an analysis saves the first snapshot."
          }
        >
          {snapshots.map((snapshot) => (
            <li key={snapshot.id} className="space-y-0.5 py-2 text-xs">
              <div className="font-medium text-foreground">{describeTrigger(snapshot.trigger)}</div>
              <div className="flex flex-wrap items-center gap-x-2">
                <Tag>{new Date(snapshot.created_at).toLocaleString()}</Tag>
                <Tag>{plural(snapshot.file_count, "file")}</Tag>
                <Tag className="font-mono">{snapshot.root_hash.slice(0, 16)}</Tag>
              </div>
              {snapshot.note && <p className="text-muted-foreground">{snapshot.note}</p>}
            </li>
          ))}
        </Part>

        <Part
          title="Data collection checks"
          count={batches.length}
          about={
            batches.length
              ? "The quality check of each batch of collected data."
              : "No batch of collected data has been checked yet."
          }
        >
          {batches.map((batch) => (
            <li key={batch.id} className="space-y-1 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-2">
                <span className="font-medium text-foreground">{batch.batch_label}</span>
                <Status
                  tone={
                    batch.qc_status === "pass"
                      ? "success"
                      : batch.qc_status === "fail"
                        ? "danger"
                        : "warning"
                  }
                  className="capitalize"
                >
                  {batch.qc_status}
                </Status>
                <Tag>{plural(batch.record_count, "record")}</Tag>
              </div>
              {batch.anomalies.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-4 text-warning">
                  {batch.anomalies.map((anomaly, idx) => (
                    <li key={idx}>{anomaly}</li>
                  ))}
                </ul>
              )}
              {batch.advice_markdown && (
                <p className="text-muted-foreground">{batch.advice_markdown}</p>
              )}
            </li>
          ))}
        </Part>
      </div>
    </section>
  );
}

import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { humanizeGate, plural } from "@/lib/labels";
import { studioApi } from "../studioApi";
import { RecordCommit } from "./RecordCommit";
import { RecordFailedPart, RecordPart } from "./RecordParts";
import type { BatchQcRow, CommitRow, ProvenanceSnapshot } from "./types";

const fileLink = (slug: string, path: string) =>
  `/projects/${encodeURIComponent(slug)}/files?path=${encodeURIComponent(path)}`;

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

  const hasAny =
    runs.length > 0 ||
    figures.length > 0 ||
    commits.length > 0 ||
    snapshots.length > 0 ||
    batches.length > 0 ||
    runsQ.isError ||
    figuresQ.isError ||
    snapshotsQ.isError;
  if (!hasAny) return null;

  return (
    <section aria-labelledby="record-title">
      <h2 id="record-title" className="pb-3 text-base font-semibold">
        Project record
      </h2>
      <div className="divide-y divide-border border-y border-border">
        {(runs.length > 0 || runsQ.isError) &&
          (runsQ.isError ? (
            <RecordFailedPart
              title="Analysis runs"
              what="the analysis runs"
              error={runsQ.error}
              onRetry={() => void runsQ.refetch()}
            />
          ) : (
            <RecordPart title="Analysis runs" count={runs.length}>
              <ul className="divide-y divide-border border-y border-border">
                {runs.map((run) => (
                  <li key={run.id} className="space-y-0.5 py-2 text-xs">
                    <div className="font-medium text-foreground">{run.run_label}</div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                      <Link to={fileLink(slug, run.script_path)} className={`${factLinkClass} font-mono`}>
                        {run.script_path}
                      </Link>
                      {run.git_commit_sha && (
                        <Tag className="font-mono">{run.git_commit_sha.slice(0, 8)}</Tag>
                      )}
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
              </ul>
            </RecordPart>
          ))}

        {(figures.length > 0 || figuresQ.isError) &&
          (figuresQ.isError ? (
            <RecordFailedPart
              title="Figures"
              what="the figures"
              error={figuresQ.error}
              onRetry={() => void figuresQ.refetch()}
            />
          ) : (
            <RecordPart title="Figures" count={figures.length}>
              <ul className="divide-y divide-border border-y border-border">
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
              </ul>
            </RecordPart>
          ))}

        {commits.length > 0 && (
          <RecordPart title="File history" count={commits.length}>
            <ul className="divide-y divide-border border-y border-border">
              {commits.map((commit) => (
                <RecordCommit key={commit.sha} slug={slug} commit={commit} onChanged={onChanged} />
              ))}
            </ul>
          </RecordPart>
        )}

        {(snapshots.length > 0 || snapshotsQ.isError) &&
          (snapshotsQ.isError ? (
            <RecordFailedPart
              title="Snapshots"
              what="the snapshots"
              error={snapshotsQ.error}
              onRetry={() => void snapshotsQ.refetch()}
            />
          ) : (
            <RecordPart title="Snapshots" count={snapshots.length}>
              <ul className="divide-y divide-border border-y border-border">
                {snapshots.map((snapshot) => (
                  <li key={snapshot.id} className="space-y-1 py-2 text-xs">
                    <div className="font-medium text-foreground">
                      {describeTrigger(snapshot.trigger)}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Tag>{new Date(snapshot.created_at).toLocaleString()}</Tag>
                      <Tag>{plural(snapshot.file_count, "file")}</Tag>
                      <Tag className="font-mono">
                        {`Fingerprint ${snapshot.root_hash.slice(0, 16)}`}
                      </Tag>
                    </div>
                    {snapshot.note && <p className="text-muted-foreground">{snapshot.note}</p>}
                  </li>
                ))}
              </ul>
            </RecordPart>
          ))}

        {batches.length > 0 && (
          <RecordPart title="Checks of collected data" count={batches.length}>
            <ul className="divide-y divide-border border-y border-border">
              {batches.map((batch) => (
                <li key={batch.id} className="space-y-1 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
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
            </ul>
          </RecordPart>
        )}
      </div>
    </section>
  );
}

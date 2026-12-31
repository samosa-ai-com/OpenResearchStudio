import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Copy, Download, Plus } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { formatRelativeTime } from "@/features/clients/utils";
import { api } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { plural } from "@/lib/labels";
import { useSseEvent } from "@/lib/sse";
import { ProblemForm } from "./ProblemForm";
import {
  groupProblems,
  problemTimesLabel,
  type DiagnosticsSummary,
  type ProblemGroup,
} from "./problemKinds";
import { downloadFileFromApi, fullLocalTime } from "./utils";

function ProblemRow({
  group,
  open,
  onToggle,
}: {
  group: ProblemGroup;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-start gap-2.5 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {open ? (
          <ChevronDown
            className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        ) : (
          <ChevronRight
            className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        )}
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="break-words text-sm font-medium text-foreground">
              {group.title}
            </span>
            {group.severity === "critical" && (
              <Status tone="danger">Blocks work</Status>
            )}
          </span>
          {group.message && group.message !== group.title && (
            <span className="block break-words text-sm text-muted-foreground">
              {group.message}
            </span>
          )}
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            {group.count > 1 && <Tag>{plural(group.count, "time")}</Tag>}
            {group.project_slug && <Tag>{group.project_slug}</Tag>}
            <Tag>
              <time dateTime={group.ts} title={fullLocalTime(group.ts)}>
                {formatRelativeTime(group.ts)}
              </time>
            </Tag>
          </span>
        </span>
      </button>
      {open && (
        <div className="space-y-3 pb-3 pl-6 text-sm">
          {group.suggested_fix && <p>{group.suggested_fix}</p>}
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
            {group.error_code && (
              <>
                <dt className="text-muted-foreground">Code</dt>
                <dd className="break-all font-mono">{group.error_code}</dd>
              </>
            )}
            {group.actor && (
              <>
                <dt className="text-muted-foreground">Who</dt>
                <dd className="break-all font-mono">{group.actor}</dd>
              </>
            )}
            {group.tool_name && (
              <>
                <dt className="text-muted-foreground">Request</dt>
                <dd className="break-all font-mono">{group.tool_name}</dd>
              </>
            )}
            {group.duration_ms !== null && (
              <>
                <dt className="text-muted-foreground">Took</dt>
                <dd className="break-all font-mono">{group.duration_ms} ms</dd>
              </>
            )}
            <dt className="text-muted-foreground">When</dt>
            <dd>
              {problemTimesLabel(group.times)}
            </dd>
          </dl>
          {group.redacted_args && (
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">What was sent</p>
              <pre className="whitespace-pre-wrap break-all font-mono text-xs">
                {group.redacted_args}
              </pre>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export function Problems() {
  const queryClient = useQueryClient();
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const closeForm = () => {
    setFormOpen(false);
    titleRef.current?.focus();
  };

  const summaryQuery = useQuery({
    queryKey: ["studio", "diagnostics"],
    queryFn: () =>
      api.get<DiagnosticsSummary>("/api/v1/studio/diagnostics/summary", {
        query: { limit: 30 },
      }),
    retry: false,
  });

  useSseEvent("audit.entry", () => {
    void queryClient.invalidateQueries({ queryKey: ["studio", "diagnostics"] });
  });

  const data = summaryQuery.data;
  const grouped = groupProblems(data?.recent_incidents ?? []);
  const shown = showAll ? grouped : grouped.slice(0, 5);

  const handleDownloadReport = async () => {
    setExporting(true);
    try {
      await downloadFileFromApi(
        "/api/v1/studio/diagnostics/export",
        "ors-diagnostics-report.md"
      );
      pushToast("Downloaded the report");
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : "Could not download the report",
        "destructive"
      );
    } finally {
      setExporting(false);
    }
  };

  if (summaryQuery.isLoading) {
    return (
      <div className="space-y-3">
        <h2 className="text-base font-semibold">Problems</h2>
        <div
          className="space-y-2"
          aria-busy="true"
          aria-label="Loading problems"
        >
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      </div>
    );
  }

  return (
    <section aria-label="Problems" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 ref={titleRef} tabIndex={-1} className="text-base font-semibold focus:outline-none">
          Problems
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {grouped.length > 0 && data?.debug_prompt && (
            <AgentPromptButton
              prompt={data.debug_prompt}
              label="Ask your agent to look into it"
              testId="copy-debug-prompt"
            />
          )}
          <ActionsMenu
            label="More for problems"
            actions={[
              {
                label: "Write down a problem",
                Icon: Plus,
                onSelect: () => setFormOpen(true),
              },
              {
                label: "Download a report",
                Icon: Download,
                disabled: exporting || !data,
                onSelect: () => void handleDownloadReport(),
              },
              {
                label: "Copy the folder's path",
                Icon: Copy,
                disabled: !data?.diagnostics_dir,
                onSelect: () => {
                  if (data?.diagnostics_dir) {
                    void copyToClipboard(data.diagnostics_dir, {
                      label: "the folder path",
                    });
                  }
                },
              },
            ]}
          />
        </div>
      </div>

      {formOpen && (
        <ProblemForm onSaved={closeForm} onCancel={closeForm} />
      )}

      {summaryQuery.isError ? (
        <LoadError
          what="the problems"
          error={summaryQuery.error}
          onRetry={() => void summaryQuery.refetch()}
        />
      ) : grouped.length === 0 ? (
        <p className="text-sm text-muted-foreground">No problems recorded.</p>
      ) : (
        <div className="space-y-3">
          <ul aria-label="Problems" className="divide-y divide-border">
            {shown.map((group) => (
              <ProblemRow
                key={group.key}
                group={group}
                open={expandedKey === group.key}
                onToggle={() =>
                  setExpandedKey((current) =>
                    current === group.key ? null : group.key
                  )
                }
              />
            ))}
          </ul>
          {!showAll && grouped.length > 5 && (
            <TextButton onClick={() => setShowAll(true)}>
              Show {grouped.length - 5} more
            </TextButton>
          )}
        </div>
      )}
    </section>
  );
}

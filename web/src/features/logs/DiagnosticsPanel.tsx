import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Bug,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileWarning,
  Plus,
  RefreshCw,
} from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { useSseEvent } from "@/lib/sse";
import { downloadFileFromApi, formatTimestamp } from "./utils";
import { plural } from "@/lib/labels";
import { AutoLinkProjectFiles } from "@/features/studio/AutoLinkProjectFiles";

interface DiagnosticIncident {
  id: string;
  ts: string;
  severity: "info" | "warning" | "error" | "critical" | string;
  category: string;
  title: string;
  message: string;
  project_slug?: string | null;
  actor?: string | null;
  server_slug?: string | null;
  tool_name?: string | null;
  error_code?: string | null;
  duration_ms?: number | null;
  redacted_args?: string | null;
  suggested_fix?: string;
  source?: string;
}

interface DiagnosticsSummary {
  total_incidents: number;
  counts_by_severity: {
    critical: number;
    error: number;
    warning: number;
    info: number;
  };
  behavioral_flags: number;
  counts_by_category: Record<string, number>;
  top_error_codes: Array<{ code: string; count: number }>;
  recent_incidents: DiagnosticIncident[];
  diagnostics_dir: string;
  global_incidents_path: string;
  global_events_path: string;
  summary_markdown_path: string;
  project_slug?: string | null;
  project_log_path?: string | null;
  debug_prompt: string;
}

function severityVariant(sev: string): "danger" | "warning" | "neutral" {
  if (sev === "critical" || sev === "error") return "danger";
  if (sev === "warning") return "warning";
  if (sev === "info") return "neutral";
  return "neutral";
}

export function DiagnosticsPanel() {
  const qc = useQueryClient();
  const [severityFilter, setSeverityFilter] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showReportForm, setShowReportForm] = useState(false);
  const [reportTitle, setReportTitle] = useState("");
  const [reportDesc, setReportDesc] = useState("");
  const [reportCategory, setReportCategory] = useState("behavioral_issue");
  const [reportSeverity, setReportSeverity] = useState("warning");
  const [exporting, setExporting] = useState(false);

  const summaryQuery = useQuery({
    queryKey: ["studio", "diagnostics", severityFilter],
    queryFn: () =>
      api.get<DiagnosticsSummary>("/api/v1/studio/diagnostics/summary", {
        query: {
          severity: severityFilter || undefined,
          limit: 30,
        },
      }),
    retry: false,
  });

  useSseEvent("audit.entry", () => {
    void qc.invalidateQueries({ queryKey: ["studio", "diagnostics"] });
  });

  const reportM = useMutation({
    mutationFn: () =>
      api.post("/api/v1/studio/diagnostics/issues", {
        title: reportTitle.trim(),
        description: reportDesc.trim(),
        category: reportCategory,
        severity: reportSeverity,
      }),
    onSuccess: () => {
      pushToast("Logged diagnostic issue to persistent forensic trace");
      setReportTitle("");
      setReportDesc("");
      setShowReportForm(false);
      void qc.invalidateQueries({ queryKey: ["studio", "diagnostics"] });
    },
    onError: (err: Error) => {
      pushToast(err.message || "Failed to log issue", "destructive");
    },
  });

  const handleDownloadReport = async () => {
    setExporting(true);
    try {
      await downloadFileFromApi(
        "/api/v1/studio/diagnostics/export",
        "ors-diagnostics-report.md"
      );
      pushToast("Downloaded forensic diagnostics report");
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : "Failed to download report",
        "destructive"
      );
    } finally {
      setExporting(false);
    }
  };

  const handleCopyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      pushToast("Copied diagnostics folder path");
    } catch {
      pushToast("Clipboard copy unavailable", "destructive");
    }
  };

  if (summaryQuery.isError) {
    return null;
  }

  const data = summaryQuery.data;
  const errCount =
    (data?.counts_by_severity.critical ?? 0) +
    (data?.counts_by_severity.error ?? 0);
  const warnCount = data?.counts_by_severity.warning ?? 0;
  const behavioralCount = data?.behavioral_flags ?? 0;
  const totalCount = data?.total_incidents ?? 0;
  const incidents = data?.recent_incidents ?? [];
  const groupedIncidents = (() => {
    const map = new Map<string, { first: (typeof incidents)[number]; count: number }>();
    for (const inc of incidents) {
      const key = `${inc.severity}|${inc.category}|${inc.title}|${inc.tool_name ?? ""}|${inc.project_slug ?? ""}`;
      const existing = map.get(key);
      if (existing) existing.count += 1;
      else map.set(key, { first: inc, count: 1 });
    }
    return Array.from(map.values());
  })();

  return (
    <Card data-testid="diagnostics-panel">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Bug className="h-4 w-4 text-primary" aria-hidden="true" />
              <CardTitle className="text-base">
                Studio Forensic Diagnostics &amp; Incidents
              </CardTitle>
              <InfoTooltip
                title="Automatic Failure & Behavior Logging"
                content="Studio automatically records redacted MCP errors, access denials, gate/policy blocks, failed auditors, slow calls (>=10s), and retry loops both globally and per project under logs/diagnostics.jsonl."
              />
            </div>
            {data?.diagnostics_dir && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span>Saved automatically at:</span>
                <code className="min-w-0 break-all rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
                  {data.diagnostics_dir}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyPath(data.diagnostics_dir)}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  title="Copy diagnostics directory path"
                >
                  <Copy className="h-3 w-3" />
                  Copy path
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {data?.debug_prompt && (
              <AgentPromptButton
                prompt={data.debug_prompt}
                label="Copy Debug Prompt"
                testId="copy-debug-prompt"
              />
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleDownloadReport()}
              disabled={exporting || !data}
            >
              <Download className="h-3.5 w-3.5" />
              {exporting ? "Exporting..." : "Forensic Report (.md)"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowReportForm((v) => !v)}
            >
              <Plus className="h-3.5 w-3.5" />
              Log Issue
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => void summaryQuery.refetch()}
              disabled={summaryQuery.isFetching}
              aria-label="Refresh diagnostics"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${summaryQuery.isFetching ? "animate-spin" : ""}`}
              />
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Counts & severity filter */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
            <Status tone={errCount > 0 ? "danger" : "neutral"}>{plural(errCount, "error")}</Status>
            <Status tone={warnCount > 0 ? "warning" : "neutral"}>{plural(warnCount, "warning")}</Status>
            <Status tone={behavioralCount > 0 ? "info" : "neutral"}>
              {plural(behavioralCount, "behavioral flag")}
            </Status>
            <span className="text-muted-foreground">{totalCount} in total</span>
          </div>

          <select
            aria-label="Filter incidents by severity"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="">All severities</option>
            <option value="critical">critical</option>
            <option value="error">error</option>
            <option value="warning">warning</option>
            <option value="info">info</option>
          </select>
        </div>

        {/* Manual Issue Form */}
        {showReportForm && (
          <form
            className="space-y-2.5 rounded-lg border border-border bg-muted/25 p-3.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (reportTitle.trim() && reportDesc.trim()) reportM.mutate();
            }}
          >
            <div className="flex flex-wrap gap-2">
              <Input
                value={reportTitle}
                onChange={(e) => setReportTitle(e.target.value)}
                placeholder="Short issue title (e.g., Agent retried Gate 2 twice)"
                className="min-w-[220px] flex-1 bg-background"
                required
              />
              <select
                aria-label="Issue category"
                value={reportCategory}
                onChange={(e) => setReportCategory(e.target.value)}
                className="h-9 rounded-md border border-input bg-background px-2.5 text-xs"
              >
                <option value="behavioral_issue">behavioral_issue</option>
                <option value="bug_report">bug_report</option>
                <option value="missing_feature">missing_feature</option>
                <option value="reproducibility_blocker">reproducibility_blocker</option>
              </select>
              <select
                aria-label="Issue severity"
                value={reportSeverity}
                onChange={(e) => setReportSeverity(e.target.value)}
                className="h-9 rounded-md border border-input bg-background px-2.5 text-xs"
              >
                <option value="info">info</option>
                <option value="warning">warning</option>
                <option value="error">error</option>
                <option value="critical">critical</option>
              </select>
            </div>
            <textarea
              value={reportDesc}
              onChange={(e) => setReportDesc(e.target.value)}
              placeholder="Describe what happened, what tool/page was involved, and what you expected..."
              rows={2}
              required
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-ring"
            />
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowReportForm(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={
                  reportM.isPending || !reportTitle.trim() || !reportDesc.trim()
                }
              >
                {reportM.isPending ? "Saving..." : "Save Incident"}
              </Button>
            </div>
          </form>
        )}

        {/* Incidents List */}
        {incidents.length === 0 ? (
          <div className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-border px-4 py-6 text-xs text-muted-foreground">
            <FileWarning className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              No diagnostic incidents recorded yet. Failures, gate blocks, slow calls, and behavioral loops will appear here automatically.
            </span>
          </div>
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border">
            {groupedIncidents.slice(0, 12).map(({ first: inc, count }) => {
              const isOpen = expandedId === inc.id;
              return (
                <div key={inc.id} className="text-xs">
                  <button
                    type="button"
                    onClick={() => setExpandedId(isOpen ? null : inc.id)}
                    className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors hover:bg-muted/35"
                  >
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      )}
                      <Status tone={severityVariant(inc.severity)} className="capitalize">
                        {inc.severity}
                      </Status>
                      <Tag className="font-mono">
                        {inc.category}
                      </Tag>
                      {inc.project_slug && (
                        <Tag className="font-mono">
                          {inc.project_slug}
                        </Tag>
                      )}
                      <span className="min-w-0 truncate font-medium text-foreground">
                        {inc.title}
                      </span>
                      {count > 1 && <Tag className="tabular-nums">{count} times</Tag>}
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 font-mono text-xs text-muted-foreground">
                      {inc.tool_name && <span className="min-w-0 break-all">{inc.tool_name}</span>}
                      <span className="whitespace-nowrap">{formatTimestamp(inc.ts)}</span>
                    </div>
                  </button>
                  {isOpen && (
                    <div className="space-y-1.5 border-t border-border/60 bg-muted/20 px-9 py-2.5 text-xs">
                      <p className="text-foreground">
                        <AutoLinkProjectFiles slug={inc.project_slug} text={inc.message} />
                      </p>
                      <div className="flex flex-wrap gap-3 font-mono text-muted-foreground">
                        {inc.error_code && <span>Code: {inc.error_code}</span>}
                        {inc.actor && <span>Actor: {inc.actor}</span>}
                        {typeof inc.duration_ms === "number" && (
                          <span>Duration: {inc.duration_ms} ms</span>
                        )}
                        {inc.source && <span>Source: {inc.source}</span>}
                      </div>
                      {inc.suggested_fix && (
                        <div className="flex items-start gap-1.5 text-warning">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            <AutoLinkProjectFiles
                              slug={inc.project_slug}
                              text={inc.suggested_fix}
                            />
                          </span>
                        </div>
                      )}
                      {inc.redacted_args && (
                        <pre className="max-h-28 overflow-auto rounded border border-border bg-background p-2 font-mono text-xs text-muted-foreground">
                          <AutoLinkProjectFiles
                            slug={inc.project_slug}
                            text={inc.redacted_args}
                          />
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

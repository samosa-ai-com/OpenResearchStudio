import { useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
} from "lucide-react";
import { api, ApiClientError } from "@/lib/api";
import { useSseEvent } from "@/lib/sse";
import { Status } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FullscreenModal } from "@/components/ui/FullscreenModal";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { AuditDetailDrawer } from "./AuditDetailDrawer";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { LiveTerminalPanel } from "./LiveTerminalPanel";
import {
  downloadFileFromApi,
  formatTimestamp,
  statusBadgeVariant,
  type AuditLogDTO,
  type AuditLogListResponse,
  type AuditStatus,
  type UpstreamServerListResponse,
} from "./utils";

const PAGE_SIZE = 25;

interface AuditFilters {
  q: string;
  server_slug: string;
  status: "" | AuditStatus;
  mcp_method: string;
  since: string;
  until: string;
}

const INITIAL_FILTERS: AuditFilters = {
  q: "",
  server_slug: "",
  status: "",
  mcp_method: "",
  since: "",
  until: "",
};

function toIsoStartOrNull(dateStr: string): string | undefined {
  if (!dateStr) return undefined;
  return dateStr.includes("T") ? dateStr : `${dateStr}T00:00:00Z`;
}

function toIsoEndOrNull(dateStr: string): string | undefined {
  if (!dateStr) return undefined;
  return dateStr.includes("T") ? dateStr : `${dateStr}T23:59:59Z`;
}

export default function LogsPage() {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<AuditFilters>(INITIAL_FILTERS);
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [rightTab, setRightTab] = useState<"diagnostics" | "stream">("diagnostics");
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selectedEntry, setSelectedEntry] = useState<AuditLogDTO | null>(null);
  const [exportingFormat, setExportingFormat] = useState<"jsonl" | "csv" | null>(
    null
  );
  const [auditFullscreen, setAuditFullscreen] = useState(false);

  const serversQuery = useQuery({
    queryKey: ["servers"],
    queryFn: () => api.get<UpstreamServerListResponse>("/api/v1/servers"),
    staleTime: 30_000,
  });

  const queryParams = useMemo(() => {
    return {
      q: filters.q.trim() || undefined,
      server_slug: filters.server_slug || undefined,
      status: filters.status || undefined,
      mcp_method: filters.mcp_method.trim() || undefined,
      since: toIsoStartOrNull(filters.since),
      until: toIsoEndOrNull(filters.until),
      limit: PAGE_SIZE,
      offset,
      sort_dir: "desc" as const,
    };
  }, [filters, offset]);

  const auditQuery = useQuery({
    queryKey: ["audit-logs", queryParams],
    placeholderData: keepPreviousData,
    queryFn: () =>
      api.get<AuditLogListResponse>("/api/v1/audit", {
        query: queryParams,
      }),
  });

  useSseEvent("audit.entry", () => {
    void queryClient.invalidateQueries({ queryKey: ["audit-logs"] });
  });

  const updateFilter = <K extends keyof AuditFilters>(
    key: K,
    value: AuditFilters[K]
  ) => {
    setOffset(0);
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  const resetFilters = () => {
    setOffset(0);
    setFilters(INITIAL_FILTERS);
  };

  const hasActiveFilters = Object.values(filters).some((v) => v !== "");

  const handleExport = async (format: "jsonl" | "csv") => {
    setExportingFormat(format);
    try {
      const params = new URLSearchParams();
      params.set("format", format);
      params.set("sort_dir", "desc");
      if (queryParams.q) params.set("q", queryParams.q);
      if (queryParams.server_slug) {
        params.set("server_slug", queryParams.server_slug);
      }
      if (queryParams.status) params.set("status", queryParams.status);
      if (queryParams.mcp_method) {
        params.set("mcp_method", queryParams.mcp_method);
      }
      if (queryParams.since) params.set("since", queryParams.since);
      if (queryParams.until) params.set("until", queryParams.until);

      await downloadFileFromApi(
        `/api/v1/audit/export?${params.toString()}`,
        `audit-logs.${format}`
      );
      pushToast(`Exported audit logs (${format.toUpperCase()})`);
    } catch (err) {
      const message =
        err instanceof ApiClientError
          ? err.message
          : "Failed to export audit logs";
      pushToast(message, "destructive");
    } finally {
      setExportingFormat(null);
    }
  };

  const servers = serversQuery.data?.items ?? [];
  const auditItems = auditQuery.data?.items ?? [];
  const total = auditQuery.data?.total ?? 0;
  const hasMore = auditQuery.data?.has_more ?? false;
  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = offset + auditItems.length;

  const renderAuditFilterBar = (compact: boolean) => {
    const labelPrefix = compact ? "" : "Fullscreen: ";
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <div className={cn("relative flex-1", compact ? "min-w-[160px]" : "min-w-[240px]")}>
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
          <input
            type="search"
            value={filters.q}
            onChange={(e) => updateFilter("q", e.target.value)}
            placeholder="Search tool, method, actor, error…"
            aria-label={`${labelPrefix}Search audit logs`}
            className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <select
          value={filters.server_slug}
          onChange={(e) => updateFilter("server_slug", e.target.value)}
          aria-label={`${labelPrefix}Filter by server`}
          className="h-8 min-w-[115px] rounded-md border border-border bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="">All servers</option>
          {servers.map((srv) => (
            <option key={srv.id} value={srv.slug}>
              {srv.display_name} ({srv.slug})
            </option>
          ))}
        </select>

        <select
          value={filters.status}
          onChange={(e) =>
            updateFilter("status", e.target.value as "" | AuditStatus)
          }
          aria-label={`${labelPrefix}Filter by status`}
          className="h-8 min-w-[105px] rounded-md border border-border bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="">All statuses</option>
          <option value="ok">Succeeded</option>
          <option value="denied">Blocked</option>
          <option value="error">Error</option>
          <option value="timeout">Timed Out</option>
        </select>

        {compact ? (
          <Button
            type="button"
            variant={moreFiltersOpen || filters.mcp_method || filters.since || filters.until ? "secondary" : "outline"}
            size="sm"
            className="h-8 text-xs"
            onClick={() => setMoreFiltersOpen((v) => !v)}
          >
            More Filters
            {(filters.mcp_method ? 1 : 0) + (filters.since ? 1 : 0) + (filters.until ? 1 : 0) > 0
              ? ` (${(filters.mcp_method ? 1 : 0) + (filters.since ? 1 : 0) + (filters.until ? 1 : 0)})`
              : ""}
          </Button>
        ) : null}

        {(!compact || moreFiltersOpen) && (
          <>
            <input
              type="text"
              value={filters.mcp_method}
              onChange={(e) => updateFilter("mcp_method", e.target.value)}
              placeholder="Method (tools/call)"
              aria-label={`${labelPrefix}Filter by MCP method`}
              className={cn(
                "h-8 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring",
                compact ? "w-[140px]" : "min-w-[185px]"
              )}
            />

            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={filters.since}
                onChange={(e) => updateFilter("since", e.target.value)}
                aria-label={`${labelPrefix}Filter since date`}
                title="Since date"
                className="h-8 w-[124px] rounded-md border border-border bg-background px-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <input
                type="date"
                value={filters.until}
                onChange={(e) => updateFilter("until", e.target.value)}
                aria-label={`${labelPrefix}Filter until date`}
                title="Until date"
                className="h-8 w-[124px] rounded-md border border-border bg-background px-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          </>
        )}
      </div>
    );
  };

  const renderAuditTable = () => {
    if (auditQuery.isLoading) {
      return (
        <div className="space-y-2" aria-label="Loading audit logs">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      );
    }
    if (auditQuery.isError) {
      return (
        <div className="flex items-center justify-between rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              {auditQuery.error instanceof ApiClientError
                ? auditQuery.error.message
                : "Failed to load audit logs."}
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void auditQuery.refetch()}
          >
            Retry
          </Button>
        </div>
      );
    }
    if (auditItems.length === 0) {
      return (
        <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
          {hasActiveFilters
            ? "No audit entries match the current filters."
            : "No audit entries recorded yet."}
        </div>
      );
    }
    return (
      <div className="ors-scroll min-h-0 flex-1 overflow-auto rounded-lg border border-border">
        <table className="w-full min-w-[600px] border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-muted/95 backdrop-blur-xs">
            <tr className="border-b border-border text-muted-foreground">
              <th className="px-2.5 py-2 font-medium">Timestamp</th>
              <th className="px-2.5 py-2 font-medium">Status</th>
              <th className="px-2.5 py-2 font-medium">Server</th>
              <th className="px-2.5 py-2 font-medium">Method / Tool</th>
              <th className="px-2.5 py-2 font-medium">Actor</th>
              <th className="px-2.5 py-2 text-right font-medium">Duration</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {auditItems.map((row) => (
              <tr
                key={row.id}
                onClick={() => setSelectedEntry(row)}
                className="cursor-pointer transition-colors hover:bg-muted/40"
              >
                <td
                  className="whitespace-nowrap px-2.5 py-2 font-mono text-muted-foreground"
                  title={row.ts}
                >
                  {formatTimestamp(row.ts)}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2">
                  <Status tone={statusBadgeVariant(row.status)} className="capitalize">
                    {row.status}
                  </Status>
                </td>
                <td className="whitespace-nowrap px-2.5 py-2 font-mono">
                  {row.server_slug ?? "—"}
                </td>
                <td className="px-2.5 py-2">
                  {/* The row is clickable for the mouse; this is the way in for the keyboard. */}
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedEntry(row);
                    }}
                    className="rounded-sm text-left font-mono font-medium text-foreground hover:underline"
                  >
                    {row.tool_name ?? row.mcp_method}
                  </button>
                  {row.tool_name && (
                    <div className="font-mono text-xs text-muted-foreground">
                      {row.mcp_method}
                    </div>
                  )}
                </td>
                <td className="px-2.5 py-2">
                  <div className="text-foreground">
                    {row.agent_display_name ??
                      row.machine_display_name ??
                      row.actor_type}
                  </div>
                  {row.token_prefix && (
                    <div className="font-mono text-xs text-muted-foreground">
                      {row.token_prefix}
                    </div>
                  )}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono text-muted-foreground tabular-nums">
                  {row.duration_ms.toFixed(1)} ms
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  const renderAuditPagination = () => (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <span className="font-mono tabular-nums">
        Showing {rangeStart}–{rangeEnd} of {total}
      </span>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={offset === 0 || auditQuery.isFetching}
          onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          Previous
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={!hasMore || auditQuery.isFetching}
          onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
        >
          Next
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );

  return (
    <div
      data-testid="logs-cockpit"
      className="flex min-h-0 flex-1 flex-col gap-3 lg:h-full lg:min-h-[520px]"
    >
      {/* Slim Cockpit Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-lg font-semibold tracking-tight">
            Live Logs &amp; Audit Trail
          </h1>
          <InfoTooltip
            title="Live Logs & Audit Trail"
            content="Inspect redacted MCP call history, export compliance logs, review forensic diagnostics, and tail live upstream stderr & lifecycle events in one cockpit. Use Full-Size on any pane for deep inspection."
          />
        </div>

        <div className="relative flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            aria-haspopup="menu"
            aria-expanded={exportMenuOpen}
            disabled={exportingFormat !== null}
            onClick={() => setExportMenuOpen((v) => !v)}
          >
            <Download className="h-3.5 w-3.5" />
            {exportingFormat ? `Exporting ${exportingFormat.toUpperCase()}…` : "Export ▾"}
          </Button>
          {exportMenuOpen && (
            <div
              role="menu"
              className="absolute right-0 top-9 z-30 w-40 rounded-lg border border-border bg-popover p-1 shadow-lg"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setExportMenuOpen(false);
                  void handleExport("jsonl");
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-popover-foreground hover:bg-accent"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export JSONL</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setExportMenuOpen(false);
                  void handleExport("csv");
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-popover-foreground hover:bg-accent"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export CSV</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 12-Column Single-Viewport Desktop Cockpit */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12 lg:overflow-hidden">
        {/* Left (7 cols): Audit Log */}
        <div className="flex min-h-[380px] flex-col lg:col-span-7 lg:min-h-0">
          <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <CardHeader className="shrink-0 px-3.5 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CardTitle className="text-sm font-semibold">Audit Log</CardTitle>
                  <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground tabular-nums">
                    {total}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  {hasActiveFilters && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1 px-2 text-xs"
                      onClick={resetFilters}
                    >
                      <RotateCcw className="h-3 w-3" />
                      Reset
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1 px-2 text-xs"
                    onClick={() => void auditQuery.refetch()}
                    disabled={auditQuery.isFetching}
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${auditQuery.isFetching ? "animate-spin" : ""}`}
                    />
                    Refresh
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1 px-2 text-xs"
                    data-testid="expand-audit-log-btn"
                    onClick={() => setAuditFullscreen(true)}
                    aria-label="Expand audit log fullscreen"
                    title="Full-Size audit log"
                  >
                    <Maximize2 className="h-3 w-3" />
                    <span className="hidden xl:inline">Full-Size</span>
                  </Button>
                </div>
              </div>
            </CardHeader>

            <CardContent className="flex min-h-0 flex-1 flex-col gap-2.5 px-3.5 pb-3 pt-0">
              {renderAuditFilterBar(true)}
              {renderAuditTable()}
              {renderAuditPagination()}
            </CardContent>
          </Card>
        </div>

        {/* Right (5 cols): Single Tabbed Inspector — Diagnostics & Issues | Live Activity Stream */}
        <div className="flex min-h-[320px] flex-col gap-2 lg:col-span-5 lg:min-h-0">
          <div
            role="tablist"
            aria-label="Diagnostics and live stream"
            className="inline-flex shrink-0 self-start rounded-md border border-border bg-muted/40 p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === "diagnostics"}
              onClick={() => setRightTab("diagnostics")}
              className={cn(
                "rounded px-2.5 py-1 font-medium transition-colors",
                rightTab === "diagnostics"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              Diagnostics &amp; Issues
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === "stream"}
              onClick={() => setRightTab("stream")}
              className={cn(
                "rounded px-2.5 py-1 font-medium transition-colors",
                rightTab === "stream"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              Live Activity Stream
            </button>
          </div>
          {rightTab === "diagnostics" ? (
            <DiagnosticsPanel className="min-h-[260px] flex-1 lg:min-h-0" />
          ) : (
            <LiveTerminalPanel servers={servers} className="min-h-[260px] flex-1 lg:min-h-0" />
          )}
        </div>
      </div>

      {/* Full-Size Audit Log Modal */}
      <FullscreenModal
        open={auditFullscreen}
        title="Audit Log — Full View"
        onClose={() => setAuditFullscreen(false)}
        headerExtra={
          <>
            {hasActiveFilters && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                onClick={resetFilters}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => void handleExport("jsonl")}
              disabled={exportingFormat !== null}
            >
              <Download className="h-3.5 w-3.5" />
              JSONL
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => void handleExport("csv")}
              disabled={exportingFormat !== null}
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => void auditQuery.refetch()}
              disabled={auditQuery.isFetching}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${auditQuery.isFetching ? "animate-spin" : ""}`}
              />
              Refresh
            </Button>
          </>
        }
        bodyClassName="gap-3 p-4"
      >
        {renderAuditFilterBar(false)}
        {renderAuditTable()}
        {renderAuditPagination()}
      </FullscreenModal>

      <AuditDetailDrawer
        entry={selectedEntry}
        onClose={() => setSelectedEntry(null)}
      />
    </div>
  );
}

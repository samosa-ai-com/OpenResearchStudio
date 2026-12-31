import { useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { Button } from "@/components/ui/button";
import { LoadError, SearchBox, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { Status, Tag, factLinkClass } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { selectClass } from "@/features/studio/pipeline/Field";
import { ApiClientError, api } from "@/lib/api";
import { useSseEvent } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { CallDialog } from "./CallDialog";
import { CallFilters } from "./CallFilters";
import {
  callActorLabel,
  callProblem,
  downloadFileFromApi,
  formatDuration,
  formatTimestamp,
  fullLocalTime,
  serverLabel,
  shortToolName,
  toIsoEndOrNull,
  toIsoStartOrNull,
  INITIAL_FILTERS,
  type AuditFilters,
  type AuditLogDTO,
  type AuditLogListResponse,
  type AuditStatus,
  type UpstreamServerDTO,
} from "./utils";

const PAGE_SIZE = 25;

export function Calls({ servers }: { servers: UpstreamServerDTO[] }) {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<AuditFilters>(INITIAL_FILTERS);
  const [offset, setOffset] = useState(0);
  const [selectedEntry, setSelectedEntry] = useState<AuditLogDTO | null>(null);
  const [exporting, setExporting] = useState(false);

  const queryParams = useMemo(
    () => ({
      q: filters.q.trim() || undefined,
      server_slug: filters.server_slug || undefined,
      status: filters.status || undefined,
      mcp_method: filters.mcp_method.trim() || undefined,
      since: toIsoStartOrNull(filters.since),
      until: toIsoEndOrNull(filters.until),
      limit: PAGE_SIZE,
      offset,
      sort_dir: "desc" as const,
    }),
    [filters, offset]
  );

  const auditQuery = useQuery({
    queryKey: ["audit-logs", queryParams],
    queryFn: () =>
      api.get<AuditLogListResponse>("/api/v1/audit", {
        query: queryParams,
      }),
    // The old rows stay until the new ones are here, so that typing does not make the page jump.
    placeholderData: keepPreviousData,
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

  const hasActiveFilters = Object.values(filters).some((value) => value !== "");
  const auditItems = auditQuery.data?.items ?? [];
  const total = auditQuery.data?.total ?? 0;
  const hasMore = auditQuery.data?.has_more ?? false;
  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = offset + auditItems.length;

  const handleExport = async (format: "jsonl" | "csv") => {
    if (exporting) return;
    setExporting(true);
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
      pushToast("Saved");
    } catch (err) {
      pushToast(
        err instanceof ApiClientError
          ? err.message
          : "Could not save the calls",
        "destructive"
      );
    } finally {
      setExporting(false);
    }
  };

  const failed = auditQuery.isError && (
    <LoadError
      what="the calls"
      error={auditQuery.error}
      onRetry={() => void auditQuery.refetch()}
    />
  );
  const firstLoad = auditQuery.isLoading && !hasActiveFilters;
  const noCalls =
    auditQuery.isSuccess &&
    !auditQuery.isPlaceholderData &&
    total === 0 &&
    !hasActiveFilters;

  return (
    <section aria-label="Calls" className="space-y-3">
      <h2 className="text-base font-semibold">Calls</h2>

      {failed && !hasActiveFilters ? (
        failed
      ) : firstLoad ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading calls">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
        </div>
      ) : noCalls ? (
        <p className="text-sm text-muted-foreground">No calls yet.</p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <SearchBox
              value={filters.q}
              onChange={(value) => updateFilter("q", value)}
              label="Search calls"
            />
            <select
              aria-label="Result"
              value={filters.status}
              onChange={(event) =>
                updateFilter("status", event.target.value as "" | AuditStatus)
              }
              className={cn(selectClass, "w-auto")}
            >
              <option value="">All results</option>
              <option value="ok">Worked</option>
              <option value="denied">Refused</option>
              <option value="error">Failed</option>
              <option value="timeout">Took too long</option>
            </select>
            {hasActiveFilters && (
              <TextButton onClick={resetFilters}>Clear filters</TextButton>
            )}
            <div className="ml-auto">
              <ActionsMenu
                label="Save the calls to a file"
                text="Save to a file"
                actions={[
                  {
                    label: "As a table (CSV)",
                    Icon: Download,
                    disabled: exporting,
                    onSelect: () => void handleExport("csv"),
                  },
                  {
                    label: "As JSON lines (JSONL)",
                    Icon: Download,
                    disabled: exporting,
                    onSelect: () => void handleExport("jsonl"),
                  },
                ]}
              />
            </div>
          </div>

          <CallFilters
            filters={filters}
            servers={servers}
            onChange={updateFilter}
          />

          {failed ? (
            failed
          ) : auditQuery.isLoading ? (
            <div
              className="space-y-2"
              aria-busy="true"
              aria-label="Loading calls"
            >
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-full" />
            </div>
          ) : auditItems.length === 0 ? (
            <p className="text-sm text-muted-foreground">No calls match.</p>
          ) : (
            <div className="overflow-x-auto">
              <table
                aria-label="Calls"
                className="w-full border-collapse text-left text-sm"
              >
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th scope="col" className="py-2 pr-4 font-medium">
                      When
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      What
                    </th>
                    <th
                      scope="col"
                      className="hidden py-2 pr-4 font-medium sm:table-cell"
                    >
                      Who
                    </th>
                    <th
                      scope="col"
                      className="hidden py-2 text-right font-medium sm:table-cell"
                    >
                      Took
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {auditItems.map((row) => {
                    const tool =
                      row.tool_name !== null && row.tool_name !== undefined
                        ? shortToolName(row.tool_name) || row.mcp_method
                        : row.mcp_method;
                    const problem = callProblem(row.status);
                    const serverName = serverLabel(servers, row.server_slug);
                    return (
                      <tr
                        key={row.id}
                        onClick={() => setSelectedEntry(row)}
                        className="cursor-pointer transition-colors hover:bg-muted/40"
                      >
                        <td
                          className="whitespace-nowrap py-3 pr-4 text-muted-foreground"
                          title={fullLocalTime(row.ts)}
                        >
                          {formatTimestamp(row.ts)}
                        </td>
                        <td className="py-3 pr-4">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <button
                              type="button"
                              aria-haspopup="dialog"
                              onClick={() => setSelectedEntry(row)}
                              className={cn(
                                factLinkClass,
                                "break-all text-left font-mono text-sm text-foreground"
                              )}
                            >
                              {tool}
                            </button>
                            {problem && (
                              <Status tone={problem.tone}>
                                {problem.label}
                              </Status>
                            )}
                          </div>
                          {serverName && (
                            <div className="mt-1">
                              <Tag>{serverName}</Tag>
                            </div>
                          )}
                        </td>
                        <td className="hidden py-3 pr-4 text-foreground sm:table-cell">
                          {callActorLabel(row)}
                        </td>
                        <td className="hidden whitespace-nowrap py-3 text-right text-muted-foreground sm:table-cell">
                          {formatDuration(row.duration_ms)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {total > PAGE_SIZE && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm text-muted-foreground">
                {rangeStart} to {rangeEnd} of {total}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={offset === 0 || auditQuery.isFetching}
                  onClick={() =>
                    setOffset((prev) => Math.max(0, prev - PAGE_SIZE))
                  }
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!hasMore || auditQuery.isFetching}
                  onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      <CallDialog
        entry={selectedEntry}
        servers={servers}
        onClose={() => setSelectedEntry(null)}
      />
    </section>
  );
}

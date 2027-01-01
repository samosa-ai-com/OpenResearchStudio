import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  createColumnHelper,
  flexRender,
  type Cell,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  type SortingState,
  useReactTable,
} from "@tanstack/react-table";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Pencil,
  RefreshCw,
  RotateCw,
  Terminal,
  Trash2,
} from "lucide-react";
import { askToConfirm } from "@/components/ui/ask";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  formatLatencyMs,
  formatSessionModeLabel,
  formatTransportLabel,
  getHealthVisualMeta,
  type UpstreamServerDTO,
} from "./utils";

interface ServersTableProps {
  servers: UpstreamServerDTO[];
  togglingIds: Record<string, boolean>;
  restartingIds: Record<string, boolean>;
  deletingIds: Record<string, boolean>;
  syncingIds?: Record<string, boolean>;
  onToggleEnabled: (server: UpstreamServerDTO) => void;
  onRestart: (server: UpstreamServerDTO) => void;
  onSync?: (server: UpstreamServerDTO) => void;
  onOpenStderr: (server: UpstreamServerDTO) => void;
  onOpenTest: (server: UpstreamServerDTO) => void;
  onEdit: (server: UpstreamServerDTO) => void;
  onDelete: (server: UpstreamServerDTO) => void;
  onInspectTools?: (server: UpstreamServerDTO) => void;
}

const columnHelper = createColumnHelper<UpstreamServerDTO>();

/**
 * Called as a function on purpose. flexRender would treat each new cell function as a new component
 * and rebuild every button on every update, which drops the keyboard focus.
 */
function renderCell(cell: Cell<UpstreamServerDTO, unknown>): ReactNode {
  const template = cell.column.columnDef.cell;
  return typeof template === "function" ? template(cell.getContext()) : template;
}

export function ServersTable({
  servers,
  togglingIds,
  restartingIds,
  deletingIds,
  syncingIds = {},
  onToggleEnabled,
  onRestart,
  onSync,
  onOpenStderr,
  onOpenTest,
  onEdit,
  onDelete,
  onInspectTools,
}: ServersTableProps) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 10 });

  const columns = useMemo(
    () => [
      columnHelper.accessor("display_name", {
        header: "Server & Namespace",
        cell: (info) => {
          const srv = info.row.original;
          const nsPrefix = srv.namespace_prefix || `${srv.slug}__`;
          return (
            <div className="min-w-[180px]">
              <div className="flex items-center gap-2">
                <span className="font-medium text-foreground">
                  {srv.display_name}
                </span>
                {srv.transport === "sse" && (
                  <Status tone="warning">
                    Legacy SSE
                  </Status>
                )}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
                <span>{srv.slug}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {nsPrefix}
                </span>
              </div>
            </div>
          );
        },
      }),
      columnHelper.accessor((row) => row.runtime?.health_state ?? "unknown", {
        id: "health",
        header: "Health",
        cell: (info) => {
          const srv = info.row.original;
          const state = srv.runtime?.health_state ?? "unknown";
          const meta = getHealthVisualMeta(state);
          return (
            <div className="min-w-[110px]">
              <div className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-2.5 w-2.5 shrink-0 rounded-full",
                    meta.dotClass,
                    meta.pulse && "animate-pulse"
                  )}
                />
                <span className={cn("text-xs font-medium", meta.textClass)}>
                  {meta.label}
                </span>
              </div>
              {srv.runtime?.breaker_state &&
                srv.runtime.breaker_state !== "closed" && (
                  <span className="mt-0.5 inline-block font-mono text-xs text-status-failed">
                    breaker: {srv.runtime.breaker_state}
                  </span>
                )}
            </div>
          );
        },
      }),
      columnHelper.accessor("transport", {
        header: "Transport / Session",
        cell: (info) => {
          const srv = info.row.original;
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <Tag className="whitespace-nowrap font-mono">
                {formatTransportLabel(srv.transport)}
              </Tag>
              <Tag className="whitespace-nowrap">
                {formatSessionModeLabel(srv.session_mode)}
              </Tag>
            </div>
          );
        },
      }),
      columnHelper.accessor((row) => row.runtime?.tool_count ?? 0, {
        id: "tools",
        header: "Tools",
        cell: (info) => {
          const srv = info.row.original;
          const count = srv.runtime?.tool_count;
          if (typeof count === "number" && onInspectTools) {
            return (
              <button
                type="button"
                onClick={() => onInspectTools(srv)}
                title={`Inspect ${count} tool(s) for ${srv.display_name}`}
                className="rounded px-1.5 py-0.5 font-mono text-xs text-primary underline-offset-2 hover:bg-primary/10 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {count}
              </button>
            );
          }
          return (
            <span className="font-mono text-xs">
              {typeof count === "number" ? count : "—"}
            </span>
          );
        },
      }),
      columnHelper.accessor((row) => row.runtime?.active_sessions ?? -1, {
        id: "sessions",
        header: "Sessions",
        cell: (info) => {
          const count = info.row.original.runtime?.active_sessions;
          return (
            <span className="font-mono text-xs text-muted-foreground">
              {typeof count === "number" ? count : "—"}
            </span>
          );
        },
      }),
      columnHelper.accessor((row) => row.runtime?.p95_latency_ms ?? -1, {
        id: "latency",
        header: "p95 Latency",
        cell: (info) => (
          <span className="font-mono text-xs text-muted-foreground">
            {formatLatencyMs(info.row.original.runtime?.p95_latency_ms)}
          </span>
        ),
      }),
      columnHelper.accessor("enabled", {
        header: "Enabled",
        cell: (info) => {
          const srv = info.row.original;
          const busy = Boolean(togglingIds[srv.id]);
          return (
            <button
              type="button"
              role="switch"
              aria-checked={srv.enabled}
              aria-label={`Enable ${srv.display_name}`}
              aria-disabled={busy}
              onClick={() => {
                if (!busy) onToggleEnabled(srv);
              }}
              className={cn(
                "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
                srv.enabled ? "bg-success-fill" : "bg-input"
              )}
            >
              <span
                className={cn(
                  "pointer-events-none block h-4 w-4 rounded-full bg-card shadow-xs transition-transform",
                  srv.enabled ? "translate-x-4" : "translate-x-0"
                )}
              />
            </button>
          );
        },
      }),
      columnHelper.display({
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        cell: (info) => {
          const srv = info.row.original;
          const restarting = Boolean(restartingIds[srv.id]);
          const syncing = Boolean(syncingIds[srv.id]);
          const deleting = Boolean(deletingIds[srv.id]);

          return (
            <div className="flex items-center justify-end gap-1">
              {onSync && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={syncing || !srv.enabled}
                  onClick={() => onSync(srv)}
                  aria-label={`Sync ${srv.display_name}`}
                  title="Discover & Sync Tool Catalog"
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <RefreshCw
                    className={cn("h-3.5 w-3.5", syncing && "animate-spin")}
                  />
                  <span className="hidden xl:inline">Sync</span>
                </Button>
              )}

              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onOpenTest(srv)}
                aria-label={`Test ${srv.display_name}`}
                title="Run 4-Stage Live Test"
                className="h-7 gap-1 px-2 text-xs"
              >
                <Activity className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">Test</span>
              </Button>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onOpenStderr(srv)}
                aria-label={`Stderr ${srv.display_name}`}
                title="View Stderr Tail"
                className="h-7 gap-1 px-2 text-xs"
              >
                <Terminal className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">Stderr</span>
              </Button>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={restarting || !srv.enabled}
                onClick={() => onRestart(srv)}
                aria-label={`Restart ${srv.display_name}`}
                title="Restart Server"
                className="h-7 gap-1 px-2 text-xs"
              >
                <RotateCw
                  className={cn("h-3.5 w-3.5", restarting && "animate-spin")}
                />
                <span className="hidden xl:inline">Restart</span>
              </Button>

              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => onEdit(srv)}
                aria-label={`Edit ${srv.display_name}`}
                title="Edit Server"
                className="h-7 w-7"
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>

              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={deleting}
                onClick={() => {
                  void askToConfirm({
                    title: `Delete server "${srv.display_name}"?`,
                    body: "Its tools are no longer available to your agents.",
                    confirmLabel: "Delete",
                    danger: true,
                  }).then((confirmed) => {
                    if (confirmed) onDelete(srv);
                  });
                }}
                aria-label={`Delete ${srv.display_name}`}
                title="Delete Server"
                className="h-7 w-7 text-muted-foreground hover:text-status-failed"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          );
        },
      }),
    ],
    [
      deletingIds,
      onDelete,
      onEdit,
      onInspectTools,
      onOpenStderr,
      onOpenTest,
      onRestart,
      onSync,
      onToggleEnabled,
      restartingIds,
      syncingIds,
      togglingIds,
    ]
  );

  const table = useReactTable({
    data: servers,
    columns,
    state: { sorting, pagination },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    autoResetPageIndex: false,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  const pageCount = Math.max(1, table.getPageCount());
  const { pageIndex, pageSize } = table.getState().pagination;

  useEffect(() => {
    if (pageIndex >= pageCount) {
      setPagination((prev) => ({ ...prev, pageIndex: Math.max(0, pageCount - 1) }));
    }
  }, [pageIndex, pageCount]);
  const startRow = servers.length === 0 ? 0 : pageIndex * pageSize + 1;
  const endRow = Math.min((pageIndex + 1) * pageSize, servers.length);

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="relative overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr
                key={headerGroup.id}
                className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground"
              >
                {headerGroup.headers.map((header) => {
                  const canSort = header.column.getCanSort();
                  const sortDir = header.column.getIsSorted();
                  const ariaSort = !canSort
                    ? undefined
                    : sortDir === "asc"
                      ? "ascending"
                      : sortDir === "desc"
                        ? "descending"
                        : "none";
                  return (
                    <th key={header.id} aria-sort={ariaSort} className="px-4 py-3">
                      {header.isPlaceholder ? null : canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          {flexRender(
                            header.column.columnDef.header,
                            header.getContext()
                          )}
                          {sortDir === "asc" ? (
                            <ArrowUp className="h-3 w-3 text-foreground" aria-hidden="true" />
                          ) : sortDir === "desc" ? (
                            <ArrowDown className="h-3 w-3 text-foreground" aria-hidden="true" />
                          ) : (
                            <ArrowUpDown className="h-3 w-3 opacity-60" aria-hidden="true" />
                          )}
                        </button>
                      ) : (
                        flexRender(
                          header.column.columnDef.header,
                          header.getContext()
                        )
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-border">
            {table.getRowModel().rows.map((row) => (
              <tr
                key={row.id}
                className="transition-colors hover:bg-muted/30"
              >
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id} className="px-4 py-3 align-middle">
                    {renderCell(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {servers.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <span className="tabular-nums">
              Showing {startRow}–{endRow} of {servers.length}
            </span>
            <select
              aria-label="Servers per page"
              value={pageSize}
              onChange={(e) => {
                const nextSize = Number(e.target.value);
                setPagination({ pageIndex: 0, pageSize: nextSize });
              }}
              className="h-7 rounded-md border border-input bg-background px-1.5 text-xs text-foreground"
            >
              {[10, 25, 50].map((sz) => (
                <option key={sz} value={sz}>
                  {sz} / page
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2 text-xs"
              disabled={!table.getCanPreviousPage()}
              onClick={() => table.previousPage()}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </Button>
            <span className="px-1 font-mono tabular-nums">
              {pageIndex + 1}/{pageCount}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2 text-xs"
              disabled={!table.getCanNextPage()}
              onClick={() => table.nextPage()}
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

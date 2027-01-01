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
  MoreHorizontal,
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
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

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
                {count} {count === 1 ? "tool" : "tools"} ↗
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
        id: "runtime",
        header: "Runtime",
        cell: (info) => {
          const rt = info.row.original.runtime;
          const sessions = rt?.active_sessions;
          const latency = rt?.p95_latency_ms;
          const hasSessions = typeof sessions === "number" && sessions > 0;
          const hasLatency = typeof latency === "number" && latency >= 0;
          if (!hasSessions && !hasLatency) {
            return <span className="text-xs text-muted-foreground">Idle</span>;
          }
          return (
            <span className="whitespace-nowrap font-mono text-xs text-muted-foreground">
              {hasSessions ? `${sessions} sess` : "0 sess"}
              {hasLatency ? ` · ${formatLatencyMs(latency)}` : ""}
            </span>
          );
        },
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

          const menuOpen = openMenuId === srv.id;

          return (
            <div className="relative flex items-center justify-end gap-1">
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
                <span className="hidden lg:inline">Test</span>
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
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={`More actions for ${srv.display_name}`}
                onClick={() => setOpenMenuId(menuOpen ? null : srv.id)}
                className="h-7 w-7"
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>

              {menuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-8 z-30 w-44 rounded-lg border border-border bg-popover p-1 shadow-lg"
                >
                  {onSync && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={syncing || !srv.enabled}
                      onClick={() => {
                        setOpenMenuId(null);
                        onSync(srv);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-popover-foreground hover:bg-accent disabled:opacity-50"
                    >
                      <RefreshCw className={cn("h-3.5 w-3.5", syncing && "animate-spin")} />
                      <span>Sync Tools</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenuId(null);
                      onOpenStderr(srv);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-popover-foreground hover:bg-accent"
                  >
                    <Terminal className="h-3.5 w-3.5" />
                    <span>View Logs (Stderr)</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={restarting || !srv.enabled}
                    onClick={() => {
                      setOpenMenuId(null);
                      onRestart(srv);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-popover-foreground hover:bg-accent disabled:opacity-50"
                  >
                    <RotateCw className={cn("h-3.5 w-3.5", restarting && "animate-spin")} />
                    <span>Restart Server</span>
                  </button>
                  <div className="my-1 border-t border-border" />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={deleting}
                    onClick={() => {
                      setOpenMenuId(null);
                      void askToConfirm({
                        title: `Delete server "${srv.display_name}"?`,
                        body: "Its tools are no longer available to your agents.",
                        confirmLabel: "Delete",
                        danger: true,
                      }).then((confirmed) => {
                        if (confirmed) onDelete(srv);
                      });
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Delete Server</span>
                  </button>
                </div>
              )}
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
      openMenuId,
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

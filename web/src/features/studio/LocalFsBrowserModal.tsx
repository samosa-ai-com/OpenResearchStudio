import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowUp,
  ChevronRight,
  Database,
  File,
  Folder,
  HardDrive,
  Home,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { moveFocus } from "@/lib/moveFocus";
import { useDialog } from "@/lib/useDialog";
import { cn } from "@/lib/utils";
import { formatBytes, studioApi } from "./studioApi";

export interface LocalFsEntry {
  path: string;
  name: string;
  is_dir: boolean;
  size_bytes?: number;
  modified_at?: string;
}

export interface LocalFsBrowserModalProps {
  open: boolean;
  onClose: () => void;
  onSelect: (entry: { path: string; name: string; is_dir: boolean }) => void;
  initialPath?: string;
  title?: string;
}

interface RawRootShortcut {
  label?: string;
  name?: string;
  path?: string;
}

interface RawFsEntry {
  path?: string;
  name?: string;
  is_dir?: boolean;
  type?: string;
  size_bytes?: number;
  size?: number;
  modified_at?: string;
  mtime?: string;
}

interface RawBrowseResponse {
  current_path?: string;
  path?: string;
  parent_path?: string | null;
  parent?: string | null;
  roots?: Array<RawRootShortcut | string>;
  quick_roots?: Array<RawRootShortcut | string>;
  shortcuts?: Array<RawRootShortcut | string>;
  entries?: RawFsEntry[];
  items?: RawFsEntry[];
  truncated?: boolean;
}

interface NormalizedRoot {
  label: string;
  path: string;
}

interface NormalizedBrowseData {
  currentPath: string;
  parentPath: string | null;
  roots: NormalizedRoot[];
  entries: LocalFsEntry[];
  truncated: boolean;
}

function normalizeResponse(raw: RawBrowseResponse): NormalizedBrowseData {
  const currentPath = raw.current_path ?? raw.path ?? "/";
  const parentPath =
    raw.parent_path !== undefined
      ? raw.parent_path
      : raw.parent !== undefined
        ? raw.parent
        : currentPath !== "/"
          ? currentPath.replace(/\/+$/, "").split("/").slice(0, -1).join("/") || "/"
          : null;

  const rawRoots = raw.quick_roots ?? raw.roots ?? raw.shortcuts ?? [];
  const roots: NormalizedRoot[] = rawRoots
    .map((item) => {
      if (typeof item === "string") {
        const parts = item.split("/").filter(Boolean);
        return { label: parts[parts.length - 1] ?? "/", path: item };
      }
      if (item && typeof item.path === "string") {
        return {
          label: item.label ?? item.name ?? item.path,
          path: item.path,
        };
      }
      return null;
    })
    .filter((v): v is NormalizedRoot => v !== null);

  const rawEntries = raw.entries ?? raw.items ?? [];
  const entries: LocalFsEntry[] = rawEntries
    .filter((e): e is RawFsEntry & { path: string; name: string } => Boolean(e.path && e.name))
    .map((e) => ({
      path: e.path,
      name: e.name,
      is_dir: typeof e.is_dir === "boolean" ? e.is_dir : e.type === "dir",
      size_bytes: typeof e.size_bytes === "number" ? e.size_bytes : e.size,
      modified_at: e.modified_at ?? e.mtime,
    }))
    .sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });

  return {
    currentPath,
    parentPath,
    roots,
    entries,
    truncated: Boolean(raw.truncated),
  };
}

function splitBreadcrumbs(fullPath: string): Array<{ label: string; path: string }> {
  const cleaned = fullPath.replace(/\/+$/, "") || "/";
  if (cleaned === "/") return [{ label: "/", path: "/" }];
  const parts = cleaned.split("/").filter(Boolean);
  const crumbs: Array<{ label: string; path: string }> = [{ label: "/", path: "/" }];
  let acc = "";
  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

function pickRootIcon(label: string, path: string) {
  const lower = `${label} ${path}`.toLowerCase();
  if (lower.includes("home")) return Home;
  if (lower.includes("studio") || lower.includes("data")) return Database;
  return HardDrive;
}

export function LocalFsBrowserModal({
  open,
  onClose,
  onSelect,
  initialPath,
  title = "Browse Local Files & Folders",
}: LocalFsBrowserModalProps) {
  const [currentPath, setCurrentPath] = useState<string>(initialPath ?? "");
  const [showHidden, setShowHidden] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [selectedEntry, setSelectedEntry] = useState<LocalFsEntry | null>(null);

  useEffect(() => {
    if (open) {
      setCurrentPath(initialPath ?? "");
      setFilterText("");
      setSelectedEntry(null);
    }
  }, [open, initialPath]);

  const dialogRef = useDialog({ open, onClose });
  const listRef = useRef<HTMLTableSectionElement | null>(null);
  const refocusRef = useRef(false);
  const [rowStop, setRowStop] = useState<string | null>(null);

  const browseQuery = useQuery({
    queryKey: ["studio", "fs-browse", currentPath, showHidden],
    queryFn: async () => {
      const qs = new URLSearchParams();
      if (currentPath) qs.set("path", currentPath);
      if (showHidden) qs.set("show_hidden", "true");
      const raw = await studioApi.get<RawBrowseResponse>(`/fs/browse?${qs.toString()}`);
      return normalizeResponse(raw);
    },
    enabled: open,
    retry: 0,
    staleTime: 10_000,
  });

  const data = browseQuery.data;

  // Opening a folder removes the row that had the focus, so carry on from the first row of the new one.
  useEffect(() => {
    if (browseQuery.isPending || !refocusRef.current) return;
    refocusRef.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    const firstRow = listRef.current?.querySelector<HTMLElement>("tr");
    (firstRow ?? dialogRef.current)?.focus();
  }, [currentPath, browseQuery.isPending, dialogRef]);

  const filteredEntries = useMemo(() => {
    const entries = data?.entries ?? [];
    const q = filterText.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) => entry.name.toLowerCase().includes(q));
  }, [data?.entries, filterText]);

  const navigateTo = useCallback((nextPath: string) => {
    refocusRef.current = true;
    setSelectedEntry(null);
    setFilterText("");
    setCurrentPath(nextPath);
  }, []);

  const handleSelectCurrentFolder = useCallback(() => {
    if (!data) return;
    const parts = data.currentPath.replace(/\/+$/, "").split("/").filter(Boolean);
    const name = parts[parts.length - 1] ?? "/";
    onSelect({ path: data.currentPath, name, is_dir: true });
    onClose();
  }, [data, onSelect, onClose]);

  const handleUseSelected = useCallback(() => {
    if (!selectedEntry) return;
    onSelect({
      path: selectedEntry.path,
      name: selectedEntry.name,
      is_dir: selectedEntry.is_dir,
    });
    onClose();
  }, [selectedEntry, onSelect, onClose]);

  if (!open || typeof document === "undefined") return null;

  const breadcrumbs = splitBreadcrumbs(data?.currentPath ?? (currentPath || "/"));
  const roots = data?.roots ?? [];
  // One Tab stop for the whole list; the arrow keys move between rows.
  const tabStop = filteredEntries.some((entry) => entry.path === rowStop)
    ? rowStop
    : filteredEntries[0]?.path;

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="focus:outline-none fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[min(86vh,42rem)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/30 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-foreground">
              <Folder className="h-4 w-4 text-primary" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold">{title}</h2>
              <p className="truncate text-xs text-muted-foreground">
                Click to select, double-click a folder to open — no manual path typing required.
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close file browser"
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1">
          {/* Quick-access sidebar */}
          <aside className="hidden w-48 shrink-0 flex-col border-r border-border bg-muted/20 p-3 sm:flex">
            <div className="mb-2 px-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Quick Access
            </div>
            <div className="space-y-1">
              {browseQuery.isPending && roots.length === 0 ? (
                <>
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </>
              ) : roots.length > 0 ? (
                roots.map((root) => {
                  const Icon = pickRootIcon(root.label, root.path);
                  const isActive = data?.currentPath === root.path;
                  return (
                    <button
                      key={root.path}
                      type="button"
                      title={root.path}
                      onClick={() => navigateTo(root.path)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isActive
                          ? "bg-accent text-accent-foreground"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground"
                      )}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{root.label}</span>
                    </button>
                  );
                })
              ) : (
                <p className="px-2 text-xs text-muted-foreground">
                  No shortcuts returned
                </p>
              )}
            </div>
          </aside>

          {/* Main pane */}
          <div className="flex min-w-0 flex-1 flex-col">
            {/* Toolbar: Up + Breadcrumb + Refresh */}
            <div className="flex items-center gap-2 border-b border-border px-3 py-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Go to parent directory"
                disabled={!data?.parentPath || browseQuery.isFetching}
                onClick={() => data?.parentPath && navigateTo(data.parentPath)}
                className="h-8 w-8 shrink-0 p-0"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </Button>

              <nav
                aria-label="Directory path"
                className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto rounded-md border border-border bg-background px-2 py-1 text-xs"
              >
                {breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  return (
                    <span key={crumb.path} className="flex shrink-0 items-center gap-0.5">
                      {idx > 1 && (
                        <ChevronRight
                          className="h-3 w-3 text-muted-foreground"
                          aria-hidden="true"
                        />
                      )}
                      <button
                        type="button"
                        disabled={isLast}
                        onClick={() => navigateTo(crumb.path)}
                        className={cn(
                          "rounded px-1 py-0.5 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          isLast
                            ? "font-medium text-foreground"
                            : "text-muted-foreground hover:bg-muted hover:text-foreground"
                        )}
                      >
                        {crumb.label}
                      </button>
                    </span>
                  );
                })}
              </nav>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Refresh directory"
                onClick={() => void browseQuery.refetch()}
                className="h-8 w-8 shrink-0 p-0"
              >
                <RefreshCw
                  className={cn(
                    "h-3.5 w-3.5",
                    browseQuery.isFetching && "animate-spin"
                  )}
                />
              </Button>
            </div>

            {/* Filter + Hidden toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/15 px-3 py-2">
              <div className="relative min-w-[180px] flex-1 max-w-xs">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter current folder..."
                  aria-label="Filter files and folders"
                  className="h-8 pl-8 text-xs"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
                <input
                  type="checkbox"
                  checked={showHidden}
                  onChange={(e) => setShowHidden(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-border accent-primary"
                />
                <span>Show hidden</span>
              </label>
            </div>

            {/* Mobile shortcut strip */}
            {roots.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto border-b border-border px-3 py-1.5 sm:hidden">
                {roots.map((root) => (
                  <button
                    key={root.path}
                    type="button"
                    onClick={() => navigateTo(root.path)}
                    className={cn(
                      "shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors",
                      data?.currentPath === root.path
                        ? "border-primary/40 bg-accent text-accent-foreground"
                        : "border-border bg-background text-muted-foreground"
                    )}
                  >
                    {root.label}
                  </button>
                ))}
              </div>
            )}

            {/* File list */}
            <div className="min-h-0 flex-1 overflow-y-auto">
              {browseQuery.isPending ? (
                <div className="space-y-2 p-4" aria-busy="true">
                  {Array.from({ length: 7 }).map((_, idx) => (
                    <Skeleton key={idx} className="h-8 w-full" />
                  ))}
                </div>
              ) : browseQuery.isError ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                  <AlertCircle className="h-7 w-7 text-destructive" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium">Unable to open this directory</p>
                    <p className="max-w-sm text-xs text-muted-foreground">
                      {browseQuery.error instanceof Error
                        ? browseQuery.error.message
                        : "Check directory permissions or choose another quick-access folder."}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void browseQuery.refetch()}
                    >
                      Retry
                    </Button>
                    {data?.parentPath && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => navigateTo(data.parentPath!)}
                      >
                        Go Up
                      </Button>
                    )}
                  </div>
                </div>
              ) : filteredEntries.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-1.5 p-6 text-center">
                  <Folder className="h-7 w-7 text-muted-foreground" aria-hidden="true" />
                  <p className="text-sm font-medium">
                    {filterText.trim()
                      ? "No items match your filter"
                      : "This folder is empty"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {filterText.trim()
                      ? "Clear the filter or navigate to another directory."
                      : "You can still choose this folder using Select Current Folder below."}
                  </p>
                </div>
              ) : (
                <table
                  role="grid"
                  aria-label="Files and folders"
                  className="w-full table-fixed border-collapse text-left text-xs"
                >
                  <thead className="sticky top-0 z-10 border-b border-border bg-card/95 backdrop-blur-xs">
                    <tr className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      <th className="py-2 pl-4 pr-2">Name</th>
                      <th className="w-24 px-2 py-2 text-right">Size</th>
                      <th className="hidden w-40 py-2 pl-2 pr-4 text-right md:table-cell">
                        Modified
                      </th>
                    </tr>
                  </thead>
                  <tbody ref={listRef} className="divide-y divide-border/60">
                    {filteredEntries.map((entry) => {
                      const isSelected = selectedEntry?.path === entry.path;
                      return (
                        <tr
                          key={entry.path}
                          tabIndex={entry.path === tabStop ? 0 : -1}
                          onFocus={() => setRowStop(entry.path)}
                          aria-selected={isSelected}
                          onClick={() => setSelectedEntry(entry)}
                          onDoubleClick={() => {
                            if (entry.is_dir) {
                              navigateTo(entry.path);
                            } else {
                              onSelect({
                                path: entry.path,
                                name: entry.name,
                                is_dir: false,
                              });
                              onClose();
                            }
                          }}
                          onKeyDown={(e) => {
                            if (moveFocus(e, e.currentTarget.parentElement, "tr")) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              if (entry.is_dir) {
                                navigateTo(entry.path);
                              } else {
                                onSelect({
                                  path: entry.path,
                                  name: entry.name,
                                  is_dir: false,
                                });
                                onClose();
                              }
                            } else if (e.key === " ") {
                              e.preventDefault();
                              setSelectedEntry(entry);
                            }
                          }}
                          className={cn(
                            "cursor-pointer select-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            isSelected
                              ? "bg-accent text-accent-foreground"
                              : "hover:bg-muted/60"
                          )}
                        >
                          <td className="py-2 pl-4 pr-2">
                            <div className="flex min-w-0 items-center gap-2">
                              {entry.is_dir ? (
                                <Folder
                                  className={cn(
                                    "h-4 w-4 shrink-0",
                                    isSelected ? "text-primary" : "text-info"
                                  )}
                                  aria-hidden="true"
                                />
                              ) : (
                                <File
                                  className="h-4 w-4 shrink-0 text-muted-foreground"
                                  aria-hidden="true"
                                />
                              )}
                              <span className="truncate font-medium">
                                {entry.name}
                              </span>
                            </div>
                          </td>
                          <td className="px-2 py-2 text-right font-mono text-xs text-muted-foreground tabular-nums">
                            {entry.is_dir
                              ? "—"
                              : typeof entry.size_bytes === "number"
                                ? formatBytes(entry.size_bytes)
                                : "—"}
                          </td>
                          <td className="hidden py-2 pl-2 pr-4 text-right font-mono text-xs text-muted-foreground tabular-nums md:table-cell">
                            {entry.modified_at
                              ? entry.modified_at.slice(0, 16).replace("T", " ")
                              : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}

              {data?.truncated && (
                <div className="border-t border-border bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
                  Showing first entries only — use the filter box or enter a subdirectory to narrow results.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-muted/25 px-5 py-3">
          <div className="min-w-0 flex-1 text-xs">
            <span className="text-muted-foreground">
              {selectedEntry ? "Selected: " : "Current folder: "}
            </span>
            <code className="block truncate rounded bg-background px-1.5 py-0.5 font-mono text-xs text-foreground border border-border">
              {selectedEntry?.path ?? data?.currentPath ?? (currentPath || "—")}
            </code>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!data}
              onClick={handleSelectCurrentFolder}
            >
              Select Current Folder
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!selectedEntry}
              onClick={handleUseSelected}
            >
              Use Selected Item
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

export default LocalFsBrowserModal;

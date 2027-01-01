import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Archive,
  Bot,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Globe,
  LayoutGrid,
  List,
  Network,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  User,
  X,
} from "lucide-react";
import { askToConfirm } from "@/components/ui/ask";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { MemoryDetailDrawer, type MemoryDrawerEntry } from "./MemoryDetailDrawer";
import { SecondBrainGraph } from "./SecondBrainGraph";
import { studioApi } from "./studioApi";

export type MemoryViewMode = "cards" | "table" | "graph";
export type MemoryScope = "all" | "lab" | "project";
export type MemoryStatusFilter = "all" | "active" | "proposed" | "archived";
export type MemoryAuthorFilter = "all" | "agent" | "human";
export type MemorySort = "newest" | "oldest" | "title_asc";

export interface MemoryProjectCount {
  project_id: string;
  project_slug: string;
  project_name: string;
  total: number;
  active: number;
  proposed: number;
}

export interface MemoryCounts {
  total: number;
  active: number;
  proposed: number;
  archived: number;
  agent_authored: number;
  human_authored: number;
  lab_count?: number;
  project_count?: number;
  by_project?: MemoryProjectCount[];
  scoped_total?: number;
  scoped_project_total?: number;
  scoped_project_active?: number;
  scoped_project_proposed?: number;
  scoped_lab_active?: number;
}

export interface MemoryResponse {
  entries: MemoryDrawerEntry[];
  total?: number;
  limit?: number;
  offset?: number;
  counts: MemoryCounts;
}

export interface MemoryProjectRef {
  id: string;
  slug: string;
  name: string;
}

export interface MemoryWorkspaceProps {
  /** When provided, locks the workspace to this project's memory view (with optional General/Lab toggle). */
  project?: MemoryProjectRef;
  /** Optional callback to report live global counts back to a parent tab badge. */
  onCountsChange?: (counts: MemoryCounts) => void;
}

const MEMORY_CARDS_PAGE_SIZE = 8;
const MEMORY_TABLE_PAGE_SIZE = 12;
const MEMORY_VIEW_STORAGE_KEY = "ors:hub:memoryView";

const SELECT_CLS =
  "h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

const TEXTAREA_CLS =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-xs text-foreground shadow-xs transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

const MEMORY_CATEGORIES = [
  { value: "lessons_learned", label: "Lessons Learned" },
  { value: "lab_context", label: "Lab Context" },
  { value: "preferences", label: "Preferences" },
  { value: "study_summaries", label: "Study Summaries" },
] as const;

function readStoredMemoryView(): MemoryViewMode {
  try {
    const val = window.localStorage.getItem(MEMORY_VIEW_STORAGE_KEY);
    if (val === "table" || val === "graph") return val;
    return "cards";
  } catch {
    return "cards";
  }
}

function writeStoredMemoryView(mode: MemoryViewMode): void {
  try {
    window.localStorage.setItem(MEMORY_VIEW_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function formatCategoryLabel(value: string): string {
  const match = MEMORY_CATEGORIES.find((c) => c.value === value);
  if (match) return match.label;
  return value.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatTimestamp(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatFullTimestamp(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

function shortenProjectName(name: string, maxLen = 28): string {
  const clean = name.split(":", 1)[0].trim() || name;
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function MemoryStatusBadge({ status }: { status: string }) {
  if (status === "active") return <Status tone="success">Active</Status>;
  if (status === "proposed") return <Status tone="warning">Proposed</Status>;
  return <Status>Archived</Status>;
}

function MemoryPaginationBar({
  ariaLabel,
  rangeStart,
  rangeEnd,
  totalItems,
  page,
  totalPages,
  isFetching,
  onPrev,
  onNext,
  compact = false,
}: {
  ariaLabel: string;
  rangeStart: number;
  rangeEnd: number;
  totalItems: number;
  page: number;
  totalPages: number;
  isFetching: boolean;
  onPrev: () => void;
  onNext: () => void;
  compact?: boolean;
}) {
  if (totalPages <= 1) return null;
  return (
    <nav
      aria-label={ariaLabel}
      className={cn(
        "flex flex-wrap items-center gap-2 text-xs text-muted-foreground",
        compact ? "justify-end" : "justify-between border-t border-border pt-3"
      )}
    >
      <span className="tabular-nums">
        {compact
          ? `${rangeStart}–${rangeEnd} of ${totalItems}`
          : `Showing ${rangeStart}–${rangeEnd} of ${totalItems} memories`}
      </span>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={page === 0 || isFetching}
          onClick={onPrev}
          className={cn("gap-1 px-2 text-xs", compact ? "h-7" : "h-8 px-2.5")}
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{compact ? "Prev" : "Previous"}</span>
        </Button>
        <span className="px-1 font-medium tabular-nums text-foreground">
          Page {page + 1} of {totalPages}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={page + 1 >= totalPages || isFetching}
          onClick={onNext}
          className={cn("gap-1 px-2 text-xs", compact ? "h-7" : "h-8 px-2.5")}
        >
          <span>Next</span>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
    </nav>
  );
}

export function MemoryWorkspace({ project, onCountsChange }: MemoryWorkspaceProps) {
  const qc = useQueryClient();
  const isProjectMode = Boolean(project);

  const [memoryView, setMemoryView] = useState<MemoryViewMode>(() => readStoredMemoryView());
  const [showAddMemory, setShowAddMemory] = useState(false);
  const [memQuery, setMemQuery] = useState("");
  const [debouncedMemQuery, setDebouncedMemQuery] = useState("");
  const [memScope, setMemScope] = useState<MemoryScope>(isProjectMode ? "project" : "all");
  const [memProjectFilter, setMemProjectFilter] = useState<string>("all");
  const [memCategoryFilter, setMemCategoryFilter] = useState("all");
  const [memStatusFilter, setMemStatusFilter] = useState<MemoryStatusFilter>("all");
  const [memAuthorFilter, setMemAuthorFilter] = useState<MemoryAuthorFilter>("all");
  const [memSort, setMemSort] = useState<MemorySort>("newest");
  const [memPage, setMemPage] = useState(0);
  const [drawerMemory, setDrawerMemory] = useState<MemoryDrawerEntry | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);

  const [memFormCategory, setMemFormCategory] = useState("lessons_learned");
  const [memFormScope, setMemFormScope] = useState<"lab" | "project">(
    isProjectMode ? "project" : "lab"
  );
  const [memFormProjectId, setMemFormProjectId] = useState(project?.id ?? "");
  const [memFormTitle, setMemFormTitle] = useState("");
  const [memFormLesson, setMemFormLesson] = useState("");
  const [memFormAppliesWhen, setMemFormAppliesWhen] = useState("");
  const [memFormTags, setMemFormTags] = useState("");
  const [memFormError, setMemFormError] = useState<string | null>(null);

  const memPageSize = memoryView === "table" ? MEMORY_TABLE_PAGE_SIZE : MEMORY_CARDS_PAGE_SIZE;

  // Keep form project ID in sync if route switches to a different project.
  const projectId = project?.id ?? "";
  useEffect(() => {
    if (projectId) {
      setMemFormScope("project");
      setMemFormProjectId(projectId);
      setMemScope("project");
      setMemPage(0);
    }
    setDrawerMemory(null);
    setMoveError(null);
    setMemFormError(null);
  }, [projectId]);

  const debouncedMemQueryRef = useRef(debouncedMemQuery);
  debouncedMemQueryRef.current = debouncedMemQuery;
  useEffect(() => {
    const id = window.setTimeout(() => {
      if (debouncedMemQueryRef.current === memQuery) return;
      debouncedMemQueryRef.current = memQuery;
      setDebouncedMemQuery(memQuery);
      setMemPage(0);
    }, 150);
    return () => window.clearTimeout(id);
  }, [memQuery]);

  const projectsListQ = useQuery({
    queryKey: ["studio", "projects", "picker"],
    queryFn: () => studioApi.get<{ projects: MemoryProjectRef[] }>("/projects?status=all"),
  });

  const allProjects = useMemo(
    () => projectsListQ.data?.projects ?? [],
    [projectsListQ.data?.projects]
  );

  const projectById = useMemo(() => {
    const map = new Map<string, MemoryProjectRef>();
    for (const p of allProjects) {
      map.set(p.id, p);
    }
    if (project) map.set(project.id, project);
    return map;
  }, [allProjects, project]);

  const memorySearchParams = useMemo(() => {
    const params = new URLSearchParams();
    if (debouncedMemQuery.trim()) params.set("query", debouncedMemQuery.trim());
    params.set("scope", memScope);
    if (project) {
      if (memScope !== "lab") {
        params.set("project_id", project.id);
      }
    } else if (memProjectFilter !== "all") {
      params.set("project_id", memProjectFilter);
    }
    if (memCategoryFilter !== "all") params.set("category", memCategoryFilter);
    params.set("status", memStatusFilter);
    params.set("author", memAuthorFilter);
    params.set("sort", memSort);
    params.set("include_proposed", "true");
    params.set("limit", String(memPageSize));
    params.set("offset", String(memPage * memPageSize));
    return params.toString();
  }, [
    debouncedMemQuery,
    memScope,
    project,
    memProjectFilter,
    memCategoryFilter,
    memStatusFilter,
    memAuthorFilter,
    memSort,
    memPageSize,
    memPage,
  ]);

  const memQ = useQuery({
    queryKey: ["studio", "memory", project?.id ?? "global", memPageSize, memorySearchParams],
    queryFn: () => studioApi.get<MemoryResponse>(`/memory?${memorySearchParams}`),
    placeholderData: (prev, prevQuery) => {
      const prevScope = prevQuery?.queryKey?.[2];
      const prevSize = prevQuery?.queryKey?.[3];
      return prevScope === (project?.id ?? "global") && prevSize === memPageSize ? prev : undefined;
    },
  });

  const graphSearchParams = useMemo(() => {
    const params = new URLSearchParams(memorySearchParams);
    params.set("limit", "150");
    params.set("offset", "0");
    return params.toString();
  }, [memorySearchParams]);

  const graphMemQ = useQuery({
    queryKey: ["studio", "memory", project?.id ?? "global", "graph", graphSearchParams],
    enabled: memoryView === "graph",
    queryFn: () => studioApi.get<MemoryResponse>(`/memory?${graphSearchParams}`),
  });

  const memEntries = memQ.data?.entries ?? [];
  const totalMemories = memQ.data?.total ?? memEntries.length;
  const memCounts: MemoryCounts = memQ.data?.counts ?? {
    total: 0,
    active: 0,
    proposed: 0,
    archived: 0,
    agent_authored: 0,
    human_authored: 0,
    lab_count: 0,
    project_count: 0,
    by_project: [],
  };

  useEffect(() => {
    if (onCountsChange && memQ.data?.counts) {
      onCountsChange(memQ.data.counts);
    }
  }, [onCountsChange, memQ.data?.counts]);

  useEffect(() => {
    if (memQ.isFetching || memQ.isError) return;
    if (memPage > 0 && memPage * memPageSize >= totalMemories) {
      setMemPage(Math.max(0, Math.ceil(totalMemories / memPageSize) - 1));
    }
  }, [memPage, totalMemories, memPageSize, memQ.isFetching, memQ.isError]);

  const handleMemScopeChange = (next: MemoryScope) => {
    setMemScope(next);
    if (next === "lab" && !isProjectMode) {
      setMemProjectFilter("all");
    }
    setMemPage(0);
  };
  const handleMemProjectChange = (next: string) => {
    setMemProjectFilter(next);
    if (next !== "all") {
      setMemScope("project");
    }
    setMemPage(0);
  };
  const handleMemCategoryChange = (next: string) => {
    setMemCategoryFilter(next);
    setMemPage(0);
  };
  const handleMemStatusChange = (next: MemoryStatusFilter) => {
    setMemStatusFilter(next);
    setMemPage(0);
  };
  const handleMemAuthorChange = (next: MemoryAuthorFilter) => {
    setMemAuthorFilter(next);
    setMemPage(0);
  };
  const handleMemSortChange = (next: MemorySort) => {
    setMemSort(next);
    setMemPage(0);
  };
  const handleMemoryViewChange = (next: MemoryViewMode) => {
    setMemoryView(next);
    writeStoredMemoryView(next);
    setMemPage(0);
  };

  const defaultScope: MemoryScope = isProjectMode ? "project" : "all";
  const hasMemoryFilters =
    Boolean(debouncedMemQuery.trim()) ||
    memScope !== defaultScope ||
    (!isProjectMode && memProjectFilter !== "all") ||
    memCategoryFilter !== "all" ||
    memStatusFilter !== "all" ||
    memAuthorFilter !== "all" ||
    memSort !== "newest";

  const resetMemoryFilters = () => {
    setMemQuery("");
    setDebouncedMemQuery("");
    setMemScope(defaultScope);
    setMemProjectFilter("all");
    setMemCategoryFilter("all");
    setMemStatusFilter("all");
    setMemAuthorFilter("all");
    setMemSort("newest");
    setMemPage(0);
  };

  const memTotalPages = Math.max(1, Math.ceil(totalMemories / memPageSize));
  const memRangeStart = totalMemories === 0 ? 0 : memPage * memPageSize + 1;
  const memRangeEnd = Math.min(totalMemories, (memPage + 1) * memPageSize);

  const addMemM = useMutation({
    mutationFn: () => {
      const tags = memFormTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const targetProjectId =
        memFormScope === "project" ? project?.id || memFormProjectId || null : null;
      return studioApi.post<{ entry: MemoryDrawerEntry }>("/memory", {
        category: memFormCategory,
        scope: memFormScope,
        project_id: targetProjectId,
        title: memFormTitle.trim(),
        lesson: memFormLesson.trim(),
        applies_when: memFormAppliesWhen.trim(),
        tags,
      });
    },
    onSuccess: () => {
      pushToast(
        memFormScope === "project"
          ? "Saved project memory"
          : "Saved general lab-wide memory"
      );
      setMemFormTitle("");
      setMemFormLesson("");
      setMemFormAppliesWhen("");
      setMemFormTags("");
      setMemFormError(null);
      setShowAddMemory(false);
      void qc.invalidateQueries({ queryKey: ["studio", "memory"] });
    },
    onError: (e: Error) => {
      setMemFormError(e.message);
      pushToast(e.message, "destructive");
    },
  });

  const patchMemM = useMutation({
    mutationFn: ({
      id,
      status,
      scope,
      project_id,
    }: {
      id: string;
      status?: "active" | "archived";
      scope?: "lab" | "project";
      project_id?: string | null;
    }) => {
      const payload: Record<string, unknown> = {};
      if (status !== undefined) payload.status = status;
      if (scope !== undefined) payload.scope = scope;
      if (project_id !== undefined) payload.project_id = project_id;
      return studioApi.patch<{
        entry?: MemoryDrawerEntry;
        id: string;
        status: string;
        updated_at?: string;
      }>(`/memory/${encodeURIComponent(id)}`, payload);
    },
    onSuccess: (res, vars) => {
      setMoveError(null);
      setDrawerMemory((prev) => {
        if (!prev || prev.id !== vars.id) return prev;
        if (res?.entry) return res.entry;
        return {
          ...prev,
          status: vars.status ?? prev.status,
          updated_at: res?.updated_at ?? prev.updated_at,
        };
      });
      void qc.invalidateQueries({ queryKey: ["studio", "memory"] });
      if (vars.scope !== undefined || vars.project_id !== undefined) {
        pushToast(
          vars.scope === "lab"
            ? "Moved to General · Lab-wide memory"
            : "Updated memory project assignment"
        );
      } else {
        pushToast(vars.status === "active" ? "Memory approved & active" : "Memory archived");
      }
    },
    onError: (e: Error, vars) => {
      if (vars.scope !== undefined || vars.project_id !== undefined) {
        setMoveError(e.message);
      }
      pushToast(e.message, "destructive");
    },
  });

  const delMemM = useMutation({
    mutationFn: (id: string) => studioApi.del(`/memory/${encodeURIComponent(id)}`),
    onSuccess: (_data, deletedId) => {
      setDrawerMemory((prev) => (prev && prev.id === deletedId ? null : prev));
      void qc.invalidateQueries({ queryKey: ["studio", "memory"] });
      pushToast("Memory deleted");
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const resolveProjectBadge = (m: MemoryDrawerEntry): MemoryProjectRef | null => {
    if (m.scope === "lab") return null;
    if (m.project_id && m.project_slug) {
      return {
        id: m.project_id,
        slug: m.project_slug,
        name: m.project_name || m.project_slug,
      };
    }
    if (m.project_id) {
      return projectById.get(m.project_id) ?? null;
    }
    return null;
  };

  const byProject = memCounts.by_project ?? [];
  const labCount = memCounts.lab_count ?? 0;

  return (
    <div className="space-y-3">
      {/* Compact 1-Line Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-card px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
          <InfoTooltip
            title={
              isProjectMode
                ? "How Project Memory works"
                : "How Second-Brain Memory works"
            }
            content={
              isProjectMode
                ? "Project memories live strictly under this project (`memory/projects/<slug>/`) so studies stay cleanly separated. Switch the view toggle to include General (Lab-wide) rules that apply across all projects."
                : "Memories are stored individually per project (`memory/projects/<slug>/`) or as General lab-wide rules (`memory/general/`). General entries pass an automatic PHI firewall; agent proposals wait for your approval."
            }
          />
          {isProjectMode ? (
            <>
              <div
                role="group"
                aria-label="Project memory scope"
                className="inline-flex h-7 items-center rounded-md border border-input bg-background p-0.5"
              >
                <button
                  type="button"
                  data-testid="project-memory-scope-project"
                  aria-pressed={memScope === "project"}
                  onClick={() => handleMemScopeChange("project")}
                  className={cn(
                    "inline-flex h-full items-center gap-1 rounded px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    memScope === "project"
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  This Project ({memCounts.scoped_project_total ?? 0})
                </button>
                <button
                  type="button"
                  data-testid="project-memory-scope-all"
                  aria-pressed={memScope === "all"}
                  onClick={() => handleMemScopeChange("all")}
                  className={cn(
                    "inline-flex h-full items-center gap-1 rounded px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    memScope === "all"
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  + General ({memCounts.scoped_total ?? 0})
                </button>
                <button
                  type="button"
                  data-testid="project-memory-scope-lab"
                  aria-pressed={memScope === "lab"}
                  onClick={() => handleMemScopeChange("lab")}
                  className={cn(
                    "inline-flex h-full items-center gap-1 rounded px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    memScope === "lab"
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  General Only ({memCounts.scoped_lab_active ?? labCount})
                </button>
              </div>
              {(memCounts.scoped_project_proposed ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setMemStatusFilter((cur) => (cur === "proposed" ? "all" : "proposed"));
                    setMemPage(0);
                  }}
                  title="Filter to proposed memories"
                  className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Status tone="warning">
                    {memCounts.scoped_project_proposed} proposed
                  </Status>
                </button>
              )}
            </>
          ) : (
            <>
              <Tag>{memCounts.active} active</Tag>
              <button
                type="button"
                onClick={() => {
                  setMemStatusFilter((cur) => (cur === "proposed" ? "all" : "proposed"));
                  setMemPage(0);
                }}
                title="Filter to proposed memories"
                className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Tag className={cn(memStatusFilter === "proposed" && "border-warning-fill/60 bg-warning-fill/15 text-warning")}>
                  {memCounts.proposed} proposed
                </Tag>
              </button>
              <Tag>{labCount} general</Tag>
              <Tag>{memCounts.project_count ?? 0} project</Tag>
              <Tag>{memCounts.agent_authored} agents</Tag>
              <Tag>{memCounts.human_authored} you</Tag>
            </>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.recordMemory(project?.slug)}
            label="Ask Agent to Record"
            size="xs"
          />
          <Button
            type="button"
            size="sm"
            className="h-7 gap-1 px-2.5 text-xs"
            onClick={() => {
              setMemFormError(null);
              if (project) {
                setMemFormScope("project");
                setMemFormProjectId(project.id);
              }
              setShowAddMemory((v) => !v);
            }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add Memory</span>
          </Button>
        </div>
      </div>

      {/* Global Mode: Project / General Quick-Filter Strip */}
      {!isProjectMode && (labCount > 0 || byProject.length > 0) && (
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Filter memories by scope or project"
        >
          <button
            type="button"
            onClick={() => {
              setMemScope("all");
              setMemProjectFilter("all");
              setMemPage(0);
            }}
            className={cn(
              "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              memScope === "all" && memProjectFilter === "all"
                ? "border-primary/40 bg-primary/15 text-primary"
                : "border-border bg-card text-muted-foreground hover:text-foreground"
            )}
          >
            All ({memCounts.total})
          </button>
          <button
            type="button"
            onClick={() => {
              setMemScope("lab");
              setMemProjectFilter("all");
              setMemPage(0);
            }}
            className={cn(
              "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              memScope === "lab"
                ? "border-primary/40 bg-primary/15 text-primary"
                : "border-border bg-card text-muted-foreground hover:text-foreground"
            )}
          >
            <Globe className="h-3 w-3" aria-hidden="true" />
            General · Lab-wide ({labCount})
          </button>
          {byProject.slice(0, 6).map((bp) => {
            const active = memScope === "project" && memProjectFilter === bp.project_id;
            return (
              <button
                key={bp.project_id}
                type="button"
                title={bp.project_name}
                onClick={() => {
                  setMemScope("project");
                  setMemProjectFilter(bp.project_id);
                  setMemPage(0);
                }}
                className={cn(
                  "inline-flex h-7 max-w-[220px] items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "border-primary/40 bg-primary/15 text-primary"
                    : "border-border bg-card text-muted-foreground hover:text-foreground"
                )}
              >
                <FolderOpen className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{shortenProjectName(bp.project_name, 24)}</span>
                <span className="tabular-nums opacity-75">({bp.total})</span>
              </button>
            );
          })}
          {byProject.length > 6 && (
            <span className="px-1 text-xs text-muted-foreground">
              +{byProject.length - 6} more in Project dropdown
            </span>
          )}
        </div>
      )}

      {/* Collapsible Add Memory Form */}
      {showAddMemory && (
        <Card className="border-primary/35">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
            <CardTitle className="text-sm font-semibold">
              {project ? `Add Memory · ${shortenProjectName(project.name, 40)}` : "Add Memory Entry"}
            </CardTitle>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => {
                setShowAddMemory(false);
                setMemFormError(null);
              }}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Close</span>
            </Button>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!memFormTitle.trim() || !memFormLesson.trim()) return;
                setMemFormError(null);
                addMemM.mutate();
              }}
            >
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="mem-category" className="block text-xs font-medium text-foreground">
                    Category
                  </label>
                  <select
                    id="mem-category"
                    value={memFormCategory}
                    onChange={(e) => setMemFormCategory(e.target.value)}
                    className={cn(SELECT_CLS, "w-full")}
                  >
                    {MEMORY_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor="mem-scope" className="block text-xs font-medium text-foreground">
                    Scope
                  </label>
                  <select
                    id="mem-scope"
                    value={memFormScope}
                    onChange={(e) => setMemFormScope(e.target.value as "lab" | "project")}
                    className={cn(SELECT_CLS, "w-full")}
                  >
                    {isProjectMode ? (
                      <>
                        <option value="project">This project only ({shortenProjectName(project?.name ?? "", 28)})</option>
                        <option value="lab">General · Lab-wide (PHI firewall enforced)</option>
                      </>
                    ) : (
                      <>
                        <option value="lab">General · Lab-wide (PHI firewall enforced)</option>
                        <option value="project">Project-scoped</option>
                      </>
                    )}
                  </select>
                </div>
              </div>

              {!isProjectMode && memFormScope === "project" && (
                <div className="space-y-1">
                  <label htmlFor="mem-project" className="block text-xs font-medium text-foreground">
                    Target Project *
                  </label>
                  <select
                    id="mem-project"
                    value={memFormProjectId}
                    onChange={(e) => setMemFormProjectId(e.target.value)}
                    className={cn(SELECT_CLS, "w-full")}
                  >
                    <option value="">Select a project…</option>
                    {allProjects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.slug})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-1">
                <label htmlFor="mem-title" className="block text-xs font-medium text-foreground">
                  Title
                </label>
                <Input
                  id="mem-title"
                  value={memFormTitle}
                  onChange={(e) => setMemFormTitle(e.target.value)}
                  placeholder="Concise summary of the lesson or convention"
                  className="text-xs"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="mem-lesson" className="block text-xs font-medium text-foreground">
                  Lesson / Guidance
                </label>
                <textarea
                  id="mem-lesson"
                  value={memFormLesson}
                  onChange={(e) => setMemFormLesson(e.target.value)}
                  placeholder="Actionable rule or context. Do not include PHI or credentials."
                  rows={4}
                  className={TEXTAREA_CLS}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="mem-applies" className="block text-xs font-medium text-foreground">
                    Applies When <span className="font-normal text-muted-foreground">(optional)</span>
                  </label>
                  <Input
                    id="mem-applies"
                    value={memFormAppliesWhen}
                    onChange={(e) => setMemFormAppliesWhen(e.target.value)}
                    placeholder="e.g., Preprocessing EEG cohorts with missing channels"
                    className="text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="mem-tags" className="block text-xs font-medium text-foreground">
                    Tags <span className="font-normal text-muted-foreground">(comma-separated)</span>
                  </label>
                  <Input
                    id="mem-tags"
                    value={memFormTags}
                    onChange={(e) => setMemFormTags(e.target.value)}
                    placeholder="e.g., eeg, qc, stats"
                    className="text-xs"
                  />
                </div>
              </div>

              {memFormError && (
                <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{memFormError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setShowAddMemory(false);
                    setMemFormError(null);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    addMemM.isPending ||
                    !memFormTitle.trim() ||
                    !memFormLesson.trim() ||
                    (memFormScope === "project" && !isProjectMode && !memFormProjectId)
                  }
                >
                  {addMemM.isPending ? "Saving…" : "Save Memory"}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Memory Filter, Sort & View Bar */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="relative min-w-[180px] flex-1">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={memQuery}
            onChange={(e) => setMemQuery(e.target.value)}
            placeholder={
              isProjectMode ? "Search this project's memories..." : "Search memories..."
            }
            className="h-8 pl-7 pr-7 text-xs"
            data-testid="memory-search-input"
            aria-label="Search memory entries"
          />
          {memQuery && (
            <button
              type="button"
              aria-label="Clear memory search"
              onClick={() => {
                setMemQuery("");
                setDebouncedMemQuery("");
                setMemPage(0);
              }}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {!isProjectMode && (
          <>
            <select
              value={memScope}
              onChange={(e) => handleMemScopeChange(e.target.value as MemoryScope)}
              aria-label="Filter memory by scope"
              className={cn(SELECT_CLS, "h-8 px-2")}
            >
              <option value="all">All Scopes</option>
              <option value="lab">General · Lab-wide</option>
              <option value="project">Project</option>
            </select>

            <select
              value={memProjectFilter}
              onChange={(e) => handleMemProjectChange(e.target.value)}
              aria-label="Filter memory by project"
              className={cn(SELECT_CLS, "h-8 max-w-[200px] px-2")}
            >
              <option value="all">All Projects</option>
              {allProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {shortenProjectName(p.name, 34)}
                </option>
              ))}
            </select>
          </>
        )}

        <select
          value={memCategoryFilter}
          onChange={(e) => handleMemCategoryChange(e.target.value)}
          aria-label="Filter memory by category"
          className={cn(SELECT_CLS, "h-8 px-2")}
        >
          <option value="all">All Categories</option>
          {MEMORY_CATEGORIES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>

        <select
          value={memStatusFilter}
          onChange={(e) => handleMemStatusChange(e.target.value as MemoryStatusFilter)}
          aria-label="Filter memory by status"
          className={cn(SELECT_CLS, "h-8 px-2")}
        >
          <option value="all">All Statuses</option>
          <option value="active">Active</option>
          <option value="proposed">Proposed</option>
          <option value="archived">Archived</option>
        </select>

        <select
          value={memAuthorFilter}
          onChange={(e) => handleMemAuthorChange(e.target.value as MemoryAuthorFilter)}
          aria-label="Filter memory by author"
          className={cn(SELECT_CLS, "h-8 px-2")}
        >
          <option value="all">All Authors</option>
          <option value="agent">AI Agents</option>
          <option value="human">You</option>
        </select>

        <select
          value={memSort}
          onChange={(e) => handleMemSortChange(e.target.value as MemorySort)}
          aria-label="Sort memory entries"
          className={cn(SELECT_CLS, "h-8 px-2")}
        >
          <option value="newest">Newest</option>
          <option value="oldest">Oldest</option>
          <option value="title_asc">Title A → Z</option>
        </select>

        <div
          role="group"
          aria-label="Memory view mode"
          className="inline-flex h-8 shrink-0 items-center rounded-md border border-input bg-background p-0.5"
        >
          <button
            type="button"
            data-testid="memory-view-cards"
            aria-pressed={memoryView === "cards"}
            aria-label="Cards view (8 per page)"
            title="Cards view (8 per page)"
            onClick={() => handleMemoryViewChange("cards")}
            className={cn(
              "inline-flex h-full items-center gap-1 rounded px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              memoryView === "cards"
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Cards</span>
          </button>
          <button
            type="button"
            data-testid="memory-view-table"
            aria-pressed={memoryView === "table"}
            aria-label="Compact table view (12 per page)"
            title="Compact table view (12 per page)"
            onClick={() => handleMemoryViewChange("table")}
            className={cn(
              "inline-flex h-full items-center gap-1 rounded px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              memoryView === "table"
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <List className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Table</span>
          </button>
          <button
            type="button"
            data-testid="memory-view-graph"
            aria-pressed={memoryView === "graph"}
            aria-label="Second-brain knowledge graph view"
            title="Interactive knowledge graph view"
            onClick={() => handleMemoryViewChange("graph")}
            className={cn(
              "inline-flex h-full items-center gap-1 rounded px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              memoryView === "graph"
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Network className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Graph</span>
          </button>
        </div>

        {hasMemoryFilters && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={resetMemoryFilters}
            className="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Reset
          </Button>
        )}
      </div>

      {/* Top Pagination Row (hidden when all results fit on one page or in Graph view) */}
      {memoryView !== "graph" && !memQ.isPending && !memQ.isError && totalMemories > 0 && memTotalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
          <span>
            {memQ.isFetching ? "Refreshing…" : "Click any memory to read full lesson or change project/scope"}
          </span>
          <MemoryPaginationBar
            ariaLabel="Memory pagination"
            compact
            rangeStart={memRangeStart}
            rangeEnd={memRangeEnd}
            totalItems={totalMemories}
            page={memPage}
            totalPages={memTotalPages}
            isFetching={memQ.isFetching}
            onPrev={() => setMemPage((p) => Math.max(0, p - 1))}
            onNext={() => setMemPage((p) => p + 1)}
          />
        </div>
      )}

      {/* Memory Cards or Compact Table */}
      {memQ.isPending ? (
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2" aria-busy="true">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div key={idx} className="space-y-2.5 rounded-xl border border-border bg-card p-3.5">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-4/5" />
            </div>
          ))}
        </div>
      ) : memQ.isError ? (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-5 text-sm text-destructive">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="font-medium">Failed to load memory entries</p>
              <p className="text-xs text-destructive/90">
                {memQ.error instanceof Error ? memQ.error.message : "Unexpected API error."}
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => void memQ.refetch()}>
              Retry
            </Button>
          </div>
        </div>
      ) : memEntries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card px-6 py-12 text-center">
          <Brain className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <h2 className="mt-3 text-sm font-semibold text-foreground">
            {hasMemoryFilters
              ? "No memory entries match your filters"
              : isProjectMode
                ? "No memories saved for this project yet"
                : "No memories recorded yet"}
          </h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
            {hasMemoryFilters
              ? "Broaden your search or reset filters to see other saved lab and project lessons."
              : isProjectMode
                ? "Record project-specific pitfalls, cohort rules, or decisions manually — or ask your connected AI agent to save one to this project."
                : "Record reusable methodological pitfalls, cohort conventions, or writing preferences manually — or ask your connected AI agent to save one over MCP."}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            {hasMemoryFilters ? (
              <Button type="button" variant="outline" size="sm" onClick={resetMemoryFilters}>
                Reset Filters
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setMemFormError(null);
                    setShowAddMemory(true);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Add Memory</span>
                </Button>
                <AgentPromptButton
                  prompt={agentPrompts.recordMemory(project?.slug)}
                  label="Ask Agent to Record"
                />
              </>
            )}
          </div>
        </div>
      ) : memoryView === "graph" ? (
        <SecondBrainGraph
          entries={graphMemQ.data?.entries ?? memEntries}
          isProjectMode={isProjectMode}
          onSelectMemory={(entry) => {
            setMoveError(null);
            setDrawerMemory(entry);
          }}
        />
      ) : memoryView === "table" ? (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Title</th>
                <th className="w-48 px-2 py-2">Scope / Project</th>
                <th className="w-28 px-2 py-2">Category</th>
                <th className="w-28 px-2 py-2">Author</th>
                <th className="w-20 px-2 py-2">Status</th>
                <th className="w-24 px-2 py-2">Updated</th>
                <th className="w-24 px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {memEntries.map((m) => {
                const isAgent = m.created_by !== "human";
                const timestamp = m.updated_at || m.created_at;
                const projRef = resolveProjectBadge(m);
                return (
                  <tr
                    key={m.id}
                    onClick={() => {
                      setMoveError(null);
                      setDrawerMemory(m);
                    }}
                    className={cn(
                      "cursor-pointer transition-colors hover:bg-accent/25",
                      m.status === "archived" && "bg-muted/25"
                    )}
                  >
                    <td className="max-w-[320px] px-3 py-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMoveError(null);
                          setDrawerMemory(m);
                        }}
                        className="block w-full truncate text-left font-semibold text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {m.title}
                      </button>
                    </td>
                    <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                      {m.scope === "lab" ? (
                        <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                          <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
                          General · Lab-wide
                        </span>
                      ) : isProjectMode && memScope === "project" ? (
                        <span className="text-muted-foreground">This project</span>
                      ) : projRef ? (
                        <Link
                          to={`/projects/${encodeURIComponent(projRef.slug)}/memory`}
                          title={projRef.name}
                          className="inline-flex max-w-[180px] items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/20"
                        >
                          <FolderOpen className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{shortenProjectName(projRef.name, 22)}</span>
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">Project</span>
                      )}
                    </td>
                    <td className="px-2 py-2 text-muted-foreground">
                      {formatCategoryLabel(m.category)}
                    </td>
                    <td className="px-2 py-2 text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        {isAgent ? (
                          <Bot className="h-3 w-3 shrink-0" aria-hidden="true" />
                        ) : (
                          <User className="h-3 w-3 shrink-0" aria-hidden="true" />
                        )}
                        <span className="truncate">{isAgent ? m.created_by : "You"}</span>
                      </span>
                    </td>
                    <td className="px-2 py-2">
                      <MemoryStatusBadge status={m.status} />
                    </td>
                    <td className="px-2 py-2 tabular-nums text-muted-foreground">
                      <time dateTime={timestamp} title={formatFullTimestamp(timestamp)}>
                        {formatTimestamp(timestamp)}
                      </time>
                    </td>
                    <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        {m.status === "proposed" && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={patchMemM.isPending}
                            aria-label={`Approve memory ${m.title}`}
                            title="Approve"
                            onClick={() => patchMemM.mutate({ id: m.id, status: "active" })}
                            className="h-7 w-7 p-0 text-success hover:bg-success-fill/10"
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        )}
                        {m.status === "active" && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={patchMemM.isPending}
                            aria-label={`Archive memory ${m.title}`}
                            title="Archive"
                            onClick={() => patchMemM.mutate({ id: m.id, status: "archived" })}
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                          >
                            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        )}
                        {m.status === "archived" && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={patchMemM.isPending}
                            aria-label={`Restore memory ${m.title}`}
                            title="Restore"
                            onClick={() => patchMemM.mutate({ id: m.id, status: "active" })}
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={delMemM.isPending}
                          aria-label={`Delete memory ${m.title}`}
                          title="Delete"
                          onClick={async () => {
                            const ok = await askToConfirm({
                              title: `Delete memory "${m.title}"?`,
                              body: "This removes the memory entry permanently.",
                              confirmLabel: "Delete",
                              danger: true,
                            });
                            if (ok) delMemM.mutate(m.id);
                          }}
                          className="h-7 w-7 p-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {memEntries.map((m) => {
            const isAgent = m.created_by !== "human";
            const timestamp = m.updated_at || m.created_at;
            const projRef = resolveProjectBadge(m);

            return (
              <article
                key={m.id}
                onClick={() => {
                  setMoveError(null);
                  setDrawerMemory(m);
                }}
                className={cn(
                  "group flex h-full cursor-pointer flex-col justify-between gap-2 rounded-xl border bg-card p-3 transition-colors hover:border-primary/40 hover:bg-accent/15",
                  m.status === "proposed"
                    ? "border-warning-fill/40"
                    : m.status === "archived"
                      ? "border-border/80 bg-muted/25"
                      : "border-border"
                )}
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMoveError(null);
                        setDrawerMemory(m);
                      }}
                      className="min-w-0 flex-1 truncate text-left text-sm font-semibold text-foreground group-hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {m.title}
                    </button>
                    <MemoryStatusBadge status={m.status} />
                  </div>
                  <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {m.lesson}
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2 text-xs text-muted-foreground">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    {m.scope === "lab" ? (
                      <>
                        <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                          <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
                          General · Lab-wide
                        </span>
                        <span>·</span>
                      </>
                    ) : !(isProjectMode && memScope === "project") && projRef ? (
                      <>
                        <Link
                          to={`/projects/${encodeURIComponent(projRef.slug)}/memory`}
                          title={projRef.name}
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex max-w-[180px] items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/20"
                        >
                          <FolderOpen className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{shortenProjectName(projRef.name, 22)}</span>
                        </Link>
                        <span>·</span>
                      </>
                    ) : null}
                    <span>{formatCategoryLabel(m.category)}</span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      {isAgent ? (
                        <Bot className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <User className="h-3 w-3" aria-hidden="true" />
                      )}
                      {isAgent ? m.created_by : "You"}
                    </span>
                    <span>·</span>
                    <time
                      dateTime={timestamp}
                      title={formatFullTimestamp(timestamp)}
                      className="tabular-nums"
                    >
                      {formatTimestamp(timestamp)}
                    </time>
                  </div>

                  <div
                    className="flex shrink-0 items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {m.status === "proposed" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={patchMemM.isPending}
                        title="Approve and activate this memory entry"
                        onClick={() => patchMemM.mutate({ id: m.id, status: "active" })}
                        className="h-6 gap-1 border-success-fill/40 px-1.5 text-[11px] text-success hover:bg-success-fill/10 hover:text-success"
                      >
                        <Check className="h-3 w-3" aria-hidden="true" />
                        Approve
                      </Button>
                    )}
                    {m.status === "active" && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={patchMemM.isPending}
                        aria-label={`Archive memory ${m.title}`}
                        title="Archive"
                        onClick={() => patchMemM.mutate({ id: m.id, status: "archived" })}
                        className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                      >
                        <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    )}
                    {m.status === "archived" && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={patchMemM.isPending}
                        aria-label={`Restore memory ${m.title}`}
                        title="Restore"
                        onClick={() => patchMemM.mutate({ id: m.id, status: "active" })}
                        className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={delMemM.isPending}
                      aria-label={`Delete memory ${m.title}`}
                      title="Delete"
                      onClick={async () => {
                        const ok = await askToConfirm({
                          title: `Delete memory "${m.title}"?`,
                          body: "This removes the memory entry permanently.",
                          confirmLabel: "Delete",
                          danger: true,
                        });
                        if (ok) delMemM.mutate(m.id);
                      }}
                      className="h-6 w-6 p-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Bottom Pagination Footer */}
      {memoryView !== "graph" && !memQ.isPending && !memQ.isError && totalMemories > 0 && (
        <MemoryPaginationBar
          ariaLabel="Memory pagination"
          rangeStart={memRangeStart}
          rangeEnd={memRangeEnd}
          totalItems={totalMemories}
          page={memPage}
          totalPages={memTotalPages}
          isFetching={memQ.isFetching}
          onPrev={() => setMemPage((p) => Math.max(0, p - 1))}
          onNext={() => setMemPage((p) => p + 1)}
        />
      )}

      <MemoryDetailDrawer
        entry={drawerMemory}
        open={Boolean(drawerMemory)}
        onClose={() => {
          setDrawerMemory(null);
          setMoveError(null);
        }}
        formatCategory={formatCategoryLabel}
        formatFullDate={formatFullTimestamp}
        projects={allProjects}
        onMoveScope={(id, next) => {
          setMoveError(null);
          patchMemM.mutate({ id, scope: next.scope, project_id: next.project_id });
        }}
        moveError={moveError}
        onSetStatus={(id, status) => patchMemM.mutate({ id, status })}
        onDelete={(id) => delMemM.mutate(id)}
        isBusy={patchMemM.isPending || delMemM.isPending}
      />
    </div>
  );
}

export default MemoryWorkspace;

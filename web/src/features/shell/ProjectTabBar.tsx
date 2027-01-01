import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, Pin, Plus, Search, X } from "lucide-react";
import type { ProjectSummary } from "@/features/studio/studioApi";
import { humanizeStage } from "@/lib/labels";
import { useDialog } from "@/lib/useDialog";
import { cn } from "@/lib/utils";
import { getProjectLastSectionLabels, resolveProjectRoute } from "./projectRouteMemory";

const OPEN_TABS_KEY = "ors.header.open_tabs";
const MAX_VISIBLE_TABS = 5;

function readSavedTabSlugs(): string[] {
  try {
    const raw = window.localStorage.getItem(OPEN_TABS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    return [];
  }
}

function getActionBadgeCount(p: ProjectSummary): number {
  return (
    (p.pending_gate ? 1 : 0) +
    (p.pending_pivots_count ?? 0) +
    (p.pending_human_tasks ?? 0) +
    (p.open_comments_count ?? 0)
  );
}

function getPhaseDotClass(p: ProjectSummary): string {
  if (p.workflow_status === "archived") return "bg-muted-foreground/50";
  if (p.pending_gate) return "bg-warning-fill";
  if (p.current_phase === "submission_bundle") return "bg-success-fill";
  return "bg-primary";
}

export interface ProjectTabBarProps {
  projects: ProjectSummary[];
  loaded?: boolean;
  activeProjectSlug: string | null;
  currentSubTab?: string;
}

export function ProjectTabBar({
  projects,
  loaded = false,
  activeProjectSlug,
}: ProjectTabBarProps) {
  const navigate = useNavigate();
  const [openSlugs, setOpenSlugs] = useState<string[]>(readSavedTabSlugs);
  const [menuOpen, setMenuOpen] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const menuDialogRef = useDialog({
    open: menuOpen,
    onClose: () => setMenuOpen(false),
    modal: false,
  });

  // Close switcher popover on outside pointerdown
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) {
      setSearch("");
      return;
    }
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 10);
    return () => window.clearTimeout(timer);
  }, [menuOpen]);

  // Persist open tab slugs whenever they change
  useEffect(() => {
    try {
      window.localStorage.setItem(OPEN_TABS_KEY, JSON.stringify(openSlugs));
    } catch {
      /* ignore */
    }
  }, [openSlugs]);

  const bySlug = useMemo(() => {
    const map = new Map<string, ProjectSummary>();
    for (const p of projects) map.set(p.slug, p);
    return map;
  }, [projects]);

  // Automatically track active project in open tabs and prune deleted slugs
  useEffect(() => {
    if (!loaded) return;
    setOpenSlugs((prev) => {
      let next = prev.filter((slug) => bySlug.has(slug));
      if (activeProjectSlug && bySlug.has(activeProjectSlug) && !next.includes(activeProjectSlug)) {
        next = [...next, activeProjectSlug];
      }
      if (next.length === prev.length && next.every((v, i) => v === prev[i])) {
        return prev;
      }
      return next;
    });
  }, [loaded, activeProjectSlug, bySlug]);

  const sectionLabels = useMemo(() => {
    // Re-read route labels whenever the active project changes or the switcher opens
    void activeProjectSlug;
    void menuOpen;
    return getProjectLastSectionLabels();
  }, [activeProjectSlug, menuOpen]);

  const tabProjects = useMemo(() => {
    const pinned = projects
      .filter((p) => p.pinned)
      .sort((a, b) => (b.pinned_at ?? "").localeCompare(a.pinned_at ?? ""));
    const pinnedSet = new Set(pinned.map((p) => p.slug));

    const openNonPinned: ProjectSummary[] = [];
    for (const slug of openSlugs) {
      if (pinnedSet.has(slug)) continue;
      const found = bySlug.get(slug);
      if (found) openNonPinned.push(found);
    }

    // If user hasn't opened/pinned any tabs yet, seed display with most recent active projects
    const combined =
      pinned.length + openNonPinned.length > 0
        ? [...pinned, ...openNonPinned]
        : projects.filter((p) => p.workflow_status !== "archived").slice(0, 3);

    // Ensure the active project is always visible even beyond MAX_VISIBLE_TABS
    if (activeProjectSlug) {
      const activeIdx = combined.findIndex((p) => p.slug === activeProjectSlug);
      if (activeIdx >= MAX_VISIBLE_TABS) {
        const active = combined[activeIdx];
        return [...combined.slice(0, MAX_VISIBLE_TABS - 1), active];
      }
    }
    return combined.slice(0, MAX_VISIBLE_TABS);
  }, [projects, openSlugs, bySlug, activeProjectSlug]);

  const visibleSlugs = useMemo(() => new Set(tabProjects.map((p) => p.slug)), [tabProjects]);
  const overflowCount = Math.max(0, projects.length - tabProjects.length);

  const switcherGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q
      ? projects.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.slug.toLowerCase().includes(q) ||
            (p.domain_pack ?? "").toLowerCase().includes(q)
        )
      : projects;
    return {
      pinned: filtered.filter((p) => p.pinned),
      active: filtered.filter((p) => !p.pinned && p.workflow_status !== "archived"),
      archived: filtered.filter((p) => !p.pinned && p.workflow_status === "archived"),
      total: filtered.length,
    };
  }, [projects, search]);

  if (projects.length === 0) return null;

  const goToProject = (slug: string) => {
    setOpenSlugs((prev) => (prev.includes(slug) ? prev : [...prev, slug]));
    setMenuOpen(false);
    if (slug === activeProjectSlug) return;
    navigate(resolveProjectRoute(slug, "pipeline"));
  };

  const closeTab = (slug: string) => {
    setOpenSlugs((prev) => prev.filter((s) => s !== slug));
    if (slug === activeProjectSlug) {
      const remaining = tabProjects.filter((p) => p.slug !== slug);
      if (remaining.length > 0) {
        navigate(resolveProjectRoute(remaining[0].slug, "pipeline"));
      } else {
        navigate("/");
      }
    }
  };

  return (
    <div
      ref={containerRef}
      data-testid="header-project-tab-bar"
      className="relative hidden min-w-0 flex-1 items-center justify-center gap-1 px-2 lg:flex"
    >
      <div className="flex min-w-0 max-w-full items-center gap-1 overflow-x-auto py-0.5 [scrollbar-width:none]">
        {tabProjects.map((p) => {
          const isActive = p.slug === activeProjectSlug;
          const badge = getActionBadgeCount(p);
          const canClose = !p.pinned && openSlugs.includes(p.slug);
          return (
            <div
              key={p.id}
              data-testid={`header-project-tab-${p.slug}`}
              className={cn(
                "group flex h-7 max-w-[175px] shrink-0 items-center gap-1 rounded-md border px-2 text-xs transition-colors",
                isActive
                  ? "border-primary/45 bg-accent font-medium text-accent-foreground shadow-2xs"
                  : "border-border/70 bg-background/70 text-muted-foreground hover:border-border hover:bg-muted hover:text-foreground"
              )}
            >
              <button
                type="button"
                onClick={() => goToProject(p.slug)}
                title={(() => {
                  const section = sectionLabels.get(p.slug);
                  return section
                    ? `${p.name} · ${section} (${humanizeStage(p.current_phase)})`
                    : `${p.name} (${humanizeStage(p.current_phase)})`;
                })()}
                className="flex min-w-0 items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {p.pinned ? (
                  <Pin className="h-3 w-3 shrink-0 fill-primary/25 text-primary" aria-hidden="true" />
                ) : (
                  <span
                    className={cn("h-1.5 w-1.5 shrink-0 rounded-full", getPhaseDotClass(p))}
                    aria-hidden="true"
                  />
                )}
                <span className="truncate">{p.name}</span>
              </button>
              {badge > 0 && (
                <span
                  title={`${badge} pending action${badge === 1 ? "" : "s"}`}
                  className="shrink-0 rounded-full bg-warning-fill/20 px-1 text-[10px] font-semibold leading-[15px] text-warning tabular-nums"
                >
                  {badge > 99 ? "99+" : badge}
                </span>
              )}
              {canClose && (
                <button
                  type="button"
                  aria-label={`Close ${p.name} tab`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(p.slug);
                  }}
                  className="ml-0.5 shrink-0 rounded p-0.5 opacity-55 transition-opacity hover:bg-background/80 hover:opacity-100"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}

        {overflowCount > 0 && (
          <button
            type="button"
            data-testid="header-projects-overflow-btn"
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
            aria-label={`Switch project (${overflowCount} more)`}
            onClick={() => setMenuOpen((o) => !o)}
            className={cn(
              "inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md border px-2 text-xs font-medium transition-colors tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              menuOpen
                ? "border-primary/45 bg-accent text-accent-foreground"
                : "border-border/70 bg-background/70 text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <span>+{overflowCount}</span>
            <ChevronDown className="h-3 w-3" aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          data-testid="header-new-project-btn"
          title="New Research Project"
          aria-label="New Research Project"
          onClick={() => navigate("/?create=1")}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-dashed border-border text-muted-foreground transition-colors hover:border-primary/50 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {menuOpen && (
        <div
          ref={menuDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-label="Switch project"
          data-testid="header-projects-switcher-popover"
          className="absolute top-full left-1/2 z-50 mt-1.5 w-80 -translate-x-1/2 rounded-lg border border-border bg-card shadow-xl focus:outline-none"
        >
          <div className="border-b border-border p-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Jump to project..."
                className="h-8 w-full rounded-md border border-input bg-background pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto p-1.5 text-xs">
            {switcherGroups.total === 0 ? (
              <div className="px-3 py-6 text-center text-muted-foreground">
                No matching projects
              </div>
            ) : (
              <>
                {([
                  ["Pinned", switcherGroups.pinned],
                  ["Active", switcherGroups.active],
                  ["Archived", switcherGroups.archived],
                ] as const).map(([heading, list]) =>
                  list.length > 0 ? (
                    <div key={heading} className="mb-1.5 last:mb-0">
                      <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        {heading}
                      </div>
                      {list.map((p) => {
                        const badge = getActionBadgeCount(p);
                        const active = p.slug === activeProjectSlug;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => goToProject(p.slug)}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors",
                              active
                                ? "bg-accent text-accent-foreground font-medium"
                                : "text-foreground hover:bg-muted"
                            )}
                          >
                            {p.pinned ? (
                              <Pin className="h-3 w-3 shrink-0 fill-primary/25 text-primary" aria-hidden="true" />
                            ) : (
                              <span
                                className={cn("h-1.5 w-1.5 shrink-0 rounded-full", getPhaseDotClass(p))}
                                aria-hidden="true"
                              />
                            )}
                            <span className="min-w-0 flex-1 truncate">{p.name}</span>
                            {sectionLabels.has(p.slug) && (
                              <span className="hidden shrink-0 text-[10px] text-muted-foreground sm:inline">
                                {sectionLabels.get(p.slug)}
                              </span>
                            )}
                            {visibleSlugs.has(p.slug) && (
                              <span className="shrink-0 text-[10px] text-muted-foreground">open</span>
                            )}
                            {badge > 0 && (
                              <span className="shrink-0 rounded-full bg-warning-fill/20 px-1.5 text-[10px] font-semibold text-warning tabular-nums">
                                {badge}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : null
                )}
              </>
            )}
          </div>
          <div className="flex items-center justify-between border-t border-border px-2.5 py-1.5 text-[11px] text-muted-foreground">
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                navigate("/");
              }}
              className="font-medium text-primary hover:underline"
            >
              View all projects →
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                navigate("/?create=1");
              }}
              className="font-medium text-foreground hover:text-primary hover:underline"
            >
              + New Project
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

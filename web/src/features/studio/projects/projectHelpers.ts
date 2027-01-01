import { BookOpen, Brain, Database, FileText, GitBranch, Send } from "lucide-react";
import type { ProjectSummary } from "../studioApi";

export const QUICK_ACTIONS = [
  { key: "data", label: "Data", title: "Data Organizer", Icon: Database },
  { key: "files", label: "Files", title: "Files & Comments", Icon: FileText },
  { key: "pipeline", label: "Pipeline", title: "Pipeline & Gates", Icon: GitBranch },
  { key: "literature", label: "Lit", title: "Literature & PDF Library", Icon: BookOpen },
  { key: "memory", label: "Memory", title: "Project Memory (Second Brain)", Icon: Brain },
  { key: "submission", label: "Submit", title: "Journal & Submission", Icon: Send },
] as const;

export const TIER_DESCRIPTIONS: Record<string, string> = {
  public:
    "Cloud and local models may read metadata and approved rows. Safe for open-access or synthetic data.",
  deidentified:
    "Leak-scanned de-identified data. Safe for Zero Data Retention (ZDR) cloud endpoints and local models.",
  "restricted-phi":
    "Hard MCP egress block enforced. Only local models or BAA-covered environments may touch this data.",
};

export type ProjectsLayout = "cards" | "table" | "split" | "board" | "grid";

export type ProjectSortKey =
  | "updated_desc"
  | "created_desc"
  | "name_asc"
  | "actions_desc"
  | "phase_desc";

export const VALID_PROJECTS_LAYOUTS: readonly ProjectsLayout[] = [
  "cards",
  "table",
  "split",
  "board",
  "grid",
] as const;

export type HomeWidgetsPlacement = "top" | "slim" | "rail" | "hidden";

export const VALID_WIDGETS_PLACEMENTS: readonly HomeWidgetsPlacement[] = [
  "top",
  "slim",
  "rail",
  "hidden",
] as const;

export interface HomeDashboardConfig {
  widgets_placement: HomeWidgetsPlacement;
  show_waiting: boolean;
  show_activity: boolean;
  show_host_budget: boolean;
  compact_header: boolean;
  custom_override: boolean;
}

export const HOME_DASHBOARD_PRESETS: Record<
  ProjectsLayout,
  Omit<HomeDashboardConfig, "custom_override">
> = {
  cards: {
    widgets_placement: "rail",
    show_waiting: true,
    show_activity: true,
    show_host_budget: true,
    compact_header: false,
  },
  table: {
    widgets_placement: "slim",
    show_waiting: true,
    show_activity: true,
    show_host_budget: true,
    compact_header: true,
  },
  split: {
    widgets_placement: "slim",
    show_waiting: true,
    show_activity: true,
    show_host_budget: true,
    compact_header: true,
  },
  board: {
    widgets_placement: "slim",
    show_waiting: true,
    show_activity: false,
    show_host_budget: false,
    compact_header: true,
  },
  grid: {
    widgets_placement: "rail",
    show_waiting: true,
    show_activity: true,
    show_host_budget: true,
    compact_header: true,
  },
};

export function normalizeHomeDashboardConfig(
  raw: unknown,
  fallbackLayout: ProjectsLayout = "cards"
): HomeDashboardConfig {
  const base = HOME_DASHBOARD_PRESETS[fallbackLayout] ?? HOME_DASHBOARD_PRESETS.cards;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...base, custom_override: false };
  }
  const obj = raw as Record<string, unknown>;
  const rawPlacement =
    typeof obj.widgets_placement === "string" ? obj.widgets_placement.trim().toLowerCase() : "";
  const placement =
    rawPlacement && (VALID_WIDGETS_PLACEMENTS as readonly string[]).includes(rawPlacement)
      ? (rawPlacement as HomeWidgetsPlacement)
      : base.widgets_placement;
  return {
    widgets_placement: placement,
    show_waiting: typeof obj.show_waiting === "boolean" ? obj.show_waiting : base.show_waiting,
    show_activity: typeof obj.show_activity === "boolean" ? obj.show_activity : base.show_activity,
    show_host_budget:
      typeof obj.show_host_budget === "boolean" ? obj.show_host_budget : base.show_host_budget,
    compact_header:
      typeof obj.compact_header === "boolean" ? obj.compact_header : base.compact_header,
    custom_override: typeof obj.custom_override === "boolean" ? obj.custom_override : false,
  };
}

export function resolveEffectiveHomeDashboard(
  layout: ProjectsLayout,
  config: HomeDashboardConfig
): HomeDashboardConfig {
  if (config.custom_override) return config;
  return { ...HOME_DASHBOARD_PRESETS[layout], custom_override: false };
}

export const LIFECYCLE_BUCKETS = [
  { label: "Init", phases: ["init"] },
  { label: "Lit", phases: ["lit_review", "gap_hypothesis"] },
  {
    label: "Protocol",
    phases: ["study_and_protocol_design", "data_discovery", "live_data_collection"],
  },
  { label: "Analysis", phases: ["full_analysis"] },
  { label: "Journal", phases: ["journal_match"] },
  { label: "Draft", phases: ["drafting"] },
  { label: "Review", phases: ["peer_review"] },
  { label: "Bundle", phases: ["submission_bundle"] },
] as const;

export const MACRO_BOARD_COLUMNS = [
  { id: "init", label: "Initiation", phases: ["init"] },
  { id: "lit", label: "Lit & Direction", phases: ["lit_review", "gap_hypothesis"] },
  {
    id: "protocol",
    label: "Protocol & Data",
    phases: ["study_and_protocol_design", "data_discovery", "live_data_collection"],
  },
  { id: "analysis", label: "Analysis & Journal", phases: ["full_analysis", "journal_match"] },
  {
    id: "submission",
    label: "Drafting & Submission",
    phases: ["drafting", "peer_review", "submission_bundle"],
  },
] as const;

export const PHASE_FILTER_OPTIONS = [
  { value: "", label: "All phases" },
  { value: "init", label: "Init" },
  { value: "lit_review", label: "Lit review" },
  { value: "gap_hypothesis", label: "Gap / hypothesis" },
  { value: "study_and_protocol_design", label: "Protocol design" },
  { value: "data_discovery", label: "Data discovery" },
  { value: "live_data_collection", label: "Data collection" },
  { value: "full_analysis", label: "Full analysis" },
  { value: "journal_match", label: "Journal match" },
  { value: "drafting", label: "Drafting" },
  { value: "peer_review", label: "Peer review" },
  { value: "submission_bundle", label: "Submission bundle" },
] as const;

export const SORT_OPTIONS: ReadonlyArray<{ value: ProjectSortKey; label: string }> = [
  { value: "updated_desc", label: "Last Modified" },
  { value: "created_desc", label: "Recently Created" },
  { value: "name_asc", label: "Name (A–Z)" },
  { value: "actions_desc", label: "Open Actions" },
  { value: "phase_desc", label: "Current Phase" },
];

export const PAGE_SIZE_OPTIONS = [12, 24, 48] as const;

export function getLifecycleIndex(phase: string): number {
  const idx = LIFECYCLE_BUCKETS.findIndex((b) =>
    (b.phases as readonly string[]).includes(phase)
  );
  return idx >= 0 ? idx : 0;
}

export function getOpenActionsCount(p: ProjectSummary): number {
  return (
    (p.pending_gate ? 1 : 0) +
    (p.pending_pivots_count ?? 0) +
    (p.pending_human_tasks ?? 0) +
    (p.open_comments_count ?? 0)
  );
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diffSec < 45) return "just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export interface ProjectFilterOptions {
  searchQuery: string;
  phaseFilter: string;
  domainFilter: string;
  pinnedOnly: boolean;
  showArchived: boolean;
  sortKey: ProjectSortKey;
}

export function filterAndSortProjects(
  projects: ProjectSummary[],
  opts: ProjectFilterOptions
): ProjectSummary[] {
  const q = opts.searchQuery.trim().toLowerCase();
  const filtered = projects.filter((p) => {
    if (!opts.showArchived && p.workflow_status === "archived") return false;
    if (opts.pinnedOnly && !p.pinned) return false;
    if (opts.phaseFilter && p.current_phase !== opts.phaseFilter) return false;
    if (opts.domainFilter) {
      const matchesPrimary = p.domain_pack === opts.domainFilter;
      const matchesSecondary = (p.secondary_domain_packs ?? []).includes(opts.domainFilter);
      if (!matchesPrimary && !matchesSecondary) return false;
    }
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.slug.toLowerCase().includes(q) ||
      (p.description ?? "").toLowerCase().includes(q) ||
      (p.domain_pack ?? "").toLowerCase().includes(q)
    );
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    // Always keep pinned projects first
    const aPin = a.pinned ? 1 : 0;
    const bPin = b.pinned ? 1 : 0;
    if (aPin !== bPin) return bPin - aPin;
    if (aPin === 1 && bPin === 1) {
      const pinCmp = (b.pinned_at ?? "").localeCompare(a.pinned_at ?? "");
      if (pinCmp !== 0) return pinCmp;
    }

    switch (opts.sortKey) {
      case "created_desc": {
        const cmp = (b.created_at ?? b.updated_at ?? "").localeCompare(
          a.created_at ?? a.updated_at ?? ""
        );
        return cmp !== 0 ? cmp : a.name.localeCompare(b.name);
      }
      case "name_asc":
        return a.name.localeCompare(b.name);
      case "actions_desc": {
        const diff = getOpenActionsCount(b) - getOpenActionsCount(a);
        return diff !== 0 ? diff : (b.updated_at ?? "").localeCompare(a.updated_at ?? "");
      }
      case "phase_desc": {
        const diff = getLifecycleIndex(b.current_phase) - getLifecycleIndex(a.current_phase);
        return diff !== 0 ? diff : (b.updated_at ?? "").localeCompare(a.updated_at ?? "");
      }
      case "updated_desc":
      default: {
        const cmp = (b.updated_at ?? "").localeCompare(a.updated_at ?? "");
        return cmp !== 0 ? cmp : a.name.localeCompare(b.name);
      }
    }
  });
  return sorted;
}

export function paginateItems<T>(
  items: T[],
  page: number,
  pageSize: number
): { pageItems: T[]; totalPages: number; safePage: number; startIdx: number; endIdx: number } {
  const safeSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(items.length / safeSize));
  const safePage = Math.max(1, Math.min(totalPages, page));
  const startIdx = (safePage - 1) * safeSize;
  const endIdx = Math.min(items.length, startIdx + safeSize);
  return {
    pageItems: items.slice(startIdx, endIdx),
    totalPages,
    safePage,
    startIdx,
    endIdx,
  };
}

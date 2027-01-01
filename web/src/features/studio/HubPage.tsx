import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Archive,
  Bot,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  Languages,
  LayoutGrid,
  List,
  Lock,
  PenTool,
  Plug,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  User,
  X,
} from "lucide-react";
import { askToConfirm } from "@/components/ui/ask";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { AuthorVoicePanel } from "./AuthorVoicePanel";
import { DEFAULT_ENABLED_FIELD_IDS, DomainPacksPicker } from "./DomainPacksPicker";
import { MemoryDetailDrawer } from "./MemoryDetailDrawer";
import { SkillDetailDrawer, type SkillDetailMeta } from "./SkillDetailDrawer";
import { studioApi, type DomainPackInfo } from "./studioApi";

type HubTab = "skills" | "memory" | "custom" | "voice";
type SkillsViewMode = "grid" | "table";
type MemoryViewMode = "cards" | "table";
type LanguageFilter = "en" | "all" | "non_en" | "zh";
type EnabledFilter = "all" | "enabled" | "disabled";
type SkillSort = "precedence" | "name_asc" | "name_desc" | "domain" | "enabled";
type MemoryScope = "all" | "lab" | "project";
type MemoryStatus = "all" | "active" | "proposed" | "archived";
type MemoryAuthor = "all" | "agent" | "human";
type MemorySort = "newest" | "oldest" | "title_asc";

interface SkillRow {
  id: string;
  name: string;
  description: string;
  domain: string;
  phase: string;
  category: string;
  rigidity: string;
  origin: string;
  source_repo: string;
  license: string;
  audit_status: string;
  audit_notes?: string;
  precedence: number;
  enabled: boolean;
  is_core?: boolean;
  language: string;
}

interface SkillFacetItem {
  value: string;
  count: number;
}

interface SkillCounts {
  total: number;
  verified: number;
  patched: number;
  quarantined: number;
  enabled: number;
  disabled: number;
  non_english: number;
  core_protected?: number;
  overrides?: number;
}

interface SkillsResponse {
  skills: SkillRow[];
  total: number;
  counts: SkillCounts;
  facets: {
    domains: SkillFacetItem[];
    categories: SkillFacetItem[];
    source_repos: SkillFacetItem[];
    languages: SkillFacetItem[];
  };
}

interface BulkToggleResponse {
  updated_count: number;
  enabled: boolean;
  preset: string | null;
  skipped_core_count?: number;
  cleared_overrides?: number;
  counts: SkillCounts;
}

interface ResetOverridesResponse {
  cleared_overrides: number;
  updated_count: number;
  enabled_domain_packs: string[];
  include_non_english_skills: boolean;
  counts: SkillCounts;
}

interface MemoryRow {
  id: string;
  scope: "lab" | "project" | string;
  project_id: string | null;
  category: string;
  title: string;
  lesson: string;
  applies_when: string;
  tags: string[];
  status: "active" | "proposed" | "archived" | string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface MemoryCounts {
  total: number;
  active: number;
  proposed: number;
  archived: number;
  agent_authored: number;
  human_authored: number;
}

interface MemoryResponse {
  entries: MemoryRow[];
  total?: number;
  limit?: number;
  offset?: number;
  counts: MemoryCounts;
}

interface CustomSkillCreateResponse {
  ok: boolean;
  skill_id: string;
  path: string;
}

const GRID_PAGE_SIZE = 12;
const TABLE_PAGE_SIZE = 15;
const MEMORY_CARDS_PAGE_SIZE = 8;
const MEMORY_TABLE_PAGE_SIZE = 12;
const SKILLS_VIEW_STORAGE_KEY = "ors:hub:skillsView";
const MEMORY_VIEW_STORAGE_KEY = "ors:hub:memoryView";

function readStoredSkillsView(): SkillsViewMode {
  try {
    const val = window.localStorage.getItem(SKILLS_VIEW_STORAGE_KEY);
    return val === "table" ? "table" : "grid";
  } catch {
    return "grid";
  }
}

function writeStoredSkillsView(mode: SkillsViewMode): void {
  try {
    window.localStorage.setItem(SKILLS_VIEW_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function readStoredMemoryView(): MemoryViewMode {
  try {
    const val = window.localStorage.getItem(MEMORY_VIEW_STORAGE_KEY);
    return val === "table" ? "table" : "cards";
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

const CORE_SKILL_TOOLTIP =
  "Built-in OpenResearchStudio methodology skill — always stays active across all projects and cannot be ignored.";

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

const SKILL_PHASES = [
  "any",
  "ideation",
  "literature",
  "design",
  "data",
  "analysis",
  "writing",
  "review",
  "submission",
] as const;

const DOMAIN_SUGGESTIONS = [
  "lab",
  "general",
  "biomedical-engineering",
  "biology-and-life-sciences",
  "neuroscience-and-psychology",
  "physics-and-engineering",
  "chemistry-and-materials",
  "earth-climate-and-environment",
  "mathematics",
  "computer-science-ai",
  "statistics-and-data-science",
  "economics-and-finance",
  "social-sciences-and-policy",
  "humanities-law-and-interdisciplinary",
] as const;

const QUICK_CURATE_PRESETS = [
  {
    preset: "disable_personas",
    label: "Hide Generic Personas",
    confirmTitle: "Hide generic persona skills?",
    confirmBody:
      "This ignores role-play persona skills across the catalog while leaving your active research fields and built-in Core skills untouched.",
    confirmLabel: "Hide Personas",
  },
  {
    preset: "disable_non_english",
    label: "Hide Non-English",
    confirmTitle: "Hide optional non-English skills?",
    confirmBody:
      "This ignores optional non-English skills without enabling inactive research fields or generic personas. Built-in Core skills remain active.",
    confirmLabel: "Hide Non-English",
  },
] as const;

function formatCategoryLabel(value: string): string {
  const match = MEMORY_CATEGORIES.find((c) => c.value === value);
  if (match) return match.label;
  return value.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatLanguagePill(lang?: string): { label: string; isNonEnglish: boolean } {
  const code = (lang ?? "en").trim().toLowerCase();
  if (!code || code === "en") return { label: "EN", isNonEnglish: false };
  return { label: `${code.toUpperCase()} (Optional)`, isNonEnglish: true };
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

function toSkillMeta(skill: SkillRow): SkillDetailMeta {
  return {
    name: skill.name,
    description: skill.description,
    domain: skill.domain,
    category: skill.category,
    language: skill.language,
    license: skill.license,
    source_repo: skill.source_repo,
    audit_status: skill.audit_status,
    precedence: skill.precedence,
    enabled: skill.enabled,
    is_core: Boolean(skill.is_core),
    rigidity: skill.rigidity,
    origin: skill.origin,
  };
}

interface CatalogPaginationBarProps {
  ariaLabel: string;
  itemLabel: string;
  rangeStart: number;
  rangeEnd: number;
  totalItems: number;
  page: number;
  totalPages: number;
  isFetching: boolean;
  onPrev: () => void;
  onNext: () => void;
  compact?: boolean;
}

function CatalogPaginationBar({
  ariaLabel,
  itemLabel,
  rangeStart,
  rangeEnd,
  totalItems,
  page,
  totalPages,
  isFetching,
  onPrev,
  onNext,
  compact = false,
}: CatalogPaginationBarProps) {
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
          : `Showing ${rangeStart}–${rangeEnd} of ${totalItems} ${itemLabel}`}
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

/** Nearly every skill passes its audit, so only the exceptions are marked. The skill panel shows the full result. */
function AuditStatus({ status, notes }: { status: string; notes?: string }) {
  if (status === "verified") return null;
  if (status === "patched") {
    return (
      <Status tone="warning" className="shrink-0" title={notes || "Audited with warning / patch"}>
        Audit warning
      </Status>
    );
  }
  if (status === "quarantined") {
    return (
      <Status tone="danger" className="shrink-0" title={notes || "Quarantined — blocked from loading"}>
        Quarantined
      </Status>
    );
  }
  return <Status className="shrink-0 capitalize">{status}</Status>;
}

function MemoryStatus({ status }: { status: string }) {
  if (status === "active") return <Status tone="success">Active</Status>;
  if (status === "proposed") return <Status tone="warning">Proposed</Status>;
  return <Status>Archived</Status>;
}

export default function HubPage() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const initialTab: HubTab =
    tabParam === "memory" || tabParam === "custom" || tabParam === "voice"
      ? tabParam
      : "skills";
  const [activeTab, setActiveTabState] = useState<HubTab>(initialTab);
  const setActiveTab = (next: HubTab) => {
    setActiveTabState(next);
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      if (next === "skills") p.delete("tab");
      else p.set("tab", next);
      return p;
    }, { replace: true });
  };
  useEffect(() => {
    if (tabParam === "memory" || tabParam === "custom" || tabParam === "voice") {
      setActiveTabState(tabParam);
    }
  }, [tabParam]);

  // --- Skill Catalog state ---
  const [skillsView, setSkillsView] = useState<SkillsViewMode>(() => readStoredSkillsView());
  const [skillQuery, setSkillQuery] = useState("");
  const [debouncedSkillQuery, setDebouncedSkillQuery] = useState("");
  const [skillDomain, setSkillDomain] = useState("all");
  const [skillCategory, setSkillCategory] = useState("all");
  const [skillLanguage, setSkillLanguage] = useState<LanguageFilter>("en");
  const [skillEnabledFilter, setSkillEnabledFilter] = useState<EnabledFilter>("enabled");
  const [skillSort, setSkillSort] = useState<SkillSort>("precedence");
  const [skillPage, setSkillPage] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [togglingSkillId, setTogglingSkillId] = useState<string | null>(null);
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const [showFieldsEditor, setShowFieldsEditor] = useState(false);
  const [draftEnabledPacks, setDraftEnabledPacks] = useState<string[]>([
    ...DEFAULT_ENABLED_FIELD_IDS,
  ]);
  const selectPageRef = useRef<HTMLInputElement | null>(null);

  const pageSize = skillsView === "table" ? TABLE_PAGE_SIZE : GRID_PAGE_SIZE;

  // Debounce search text while resetting page & selection synchronously with the query commit
  // so we never issue a wasted stale-offset request or call setters inside a React state updater.
  const debouncedSkillQueryRef = useRef(debouncedSkillQuery);
  debouncedSkillQueryRef.current = debouncedSkillQuery;
  useEffect(() => {
    const id = window.setTimeout(() => {
      if (debouncedSkillQueryRef.current === skillQuery) return;
      debouncedSkillQueryRef.current = skillQuery;
      setDebouncedSkillQuery(skillQuery);
      setSkillPage(0);
      setSelectedIds(new Set());
    }, 150);
    return () => window.clearTimeout(id);
  }, [skillQuery]);

  const handleDomainChange = (next: string) => {
    setSkillDomain(next);
    setSkillPage(0);
    setSelectedIds(new Set());
  };

  const handleCategoryChange = (next: string) => {
    setSkillCategory(next);
    setSkillPage(0);
    setSelectedIds(new Set());
  };

  const handleLanguageChange = (next: LanguageFilter) => {
    setSkillLanguage(next);
    setSkillPage(0);
    setSelectedIds(new Set());
  };

  const handleEnabledFilterChange = (next: EnabledFilter) => {
    setSkillEnabledFilter(next);
    setSkillPage(0);
    setSelectedIds(new Set());
  };

  const handleSortChange = (next: SkillSort) => {
    setSkillSort(next);
    setSkillPage(0);
    setSelectedIds(new Set());
  };

  const handleViewChange = (next: SkillsViewMode) => {
    setSkillsView(next);
    writeStoredSkillsView(next);
    setSkillPage(0);
    setSelectedIds(new Set());
  };

  const handlePageChange = (next: number) => {
    setSkillPage(Math.max(0, next));
    setSelectedIds(new Set());
  };

  // Drawer state
  const [drawerSkillId, setDrawerSkillId] = useState<string | null>(null);
  const [drawerMeta, setDrawerMeta] = useState<SkillDetailMeta | undefined>(undefined);

  // --- Memory state ---
  const [memoryView, setMemoryView] = useState<MemoryViewMode>(() => readStoredMemoryView());
  const [showAddMemory, setShowAddMemory] = useState(false);
  const [memQuery, setMemQuery] = useState("");
  const [debouncedMemQuery, setDebouncedMemQuery] = useState("");
  const [memScope, setMemScope] = useState<MemoryScope>("all");
  const [memCategoryFilter, setMemCategoryFilter] = useState("all");
  const [memStatusFilter, setMemStatusFilter] = useState<MemoryStatus>("all");
  const [memAuthorFilter, setMemAuthorFilter] = useState<MemoryAuthor>("all");
  const [memSort, setMemSort] = useState<MemorySort>("newest");
  const [memPage, setMemPage] = useState(0);
  const [drawerMemory, setDrawerMemory] = useState<MemoryRow | null>(null);

  const memPageSize = memoryView === "table" ? MEMORY_TABLE_PAGE_SIZE : MEMORY_CARDS_PAGE_SIZE;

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

  const handleMemScopeChange = (next: MemoryScope) => {
    setMemScope(next);
    setMemPage(0);
  };
  const handleMemCategoryChange = (next: string) => {
    setMemCategoryFilter(next);
    setMemPage(0);
  };
  const handleMemStatusChange = (next: MemoryStatus) => {
    setMemStatusFilter(next);
    setMemPage(0);
  };
  const handleMemAuthorChange = (next: MemoryAuthor) => {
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

  // Add memory form
  const [memFormCategory, setMemFormCategory] = useState("lessons_learned");
  const [memFormScope, setMemFormScope] = useState<"lab" | "project">("lab");
  const [memFormTitle, setMemFormTitle] = useState("");
  const [memFormLesson, setMemFormLesson] = useState("");
  const [memFormAppliesWhen, setMemFormAppliesWhen] = useState("");
  const [memFormTags, setMemFormTags] = useState("");
  const [memFormError, setMemFormError] = useState<string | null>(null);

  // --- Custom Lab Skill form ---
  const [csName, setCsName] = useState("");
  const [csDesc, setCsDesc] = useState("");
  const [csDomain, setCsDomain] = useState("lab");
  const [csPhase, setCsPhase] = useState("any");
  const [csBody, setCsBody] = useState("");

  const skillsSearchParams = useMemo(() => {
    const params = new URLSearchParams();
    if (debouncedSkillQuery.trim()) params.set("query", debouncedSkillQuery.trim());
    if (skillDomain !== "all") params.set("domain", skillDomain);
    if (skillCategory !== "all") params.set("category", skillCategory);
    params.set("language", skillLanguage);
    params.set("enabled_filter", skillEnabledFilter);
    params.set("sort", skillSort);
    params.set("limit", String(pageSize));
    params.set("offset", String(skillPage * pageSize));
    return params.toString();
  }, [debouncedSkillQuery, skillDomain, skillCategory, skillLanguage, skillEnabledFilter, skillSort, skillPage, pageSize]);

  const skillsQ = useQuery({
    queryKey: ["studio", "skills", pageSize, skillsSearchParams],
    queryFn: () => studioApi.get<SkillsResponse>(`/skills?${skillsSearchParams}`),
    placeholderData: (prev, prevQuery) => {
      const prevPageSize = prevQuery?.queryKey?.[2];
      return prevPageSize === pageSize ? prev : undefined;
    },
  });

  const customSkillsQ = useQuery({
    queryKey: ["studio", "custom-skills"],
    queryFn: () => studioApi.get<SkillsResponse>("/skills?limit=100&enabled_filter=all"),
  });

  const domainPacksQ = useQuery({
    queryKey: ["studio", "domain-packs"],
    queryFn: () =>
      studioApi.get<{ domain_packs: DomainPackInfo[]; enabled_domain_packs?: string[] }>(
        "/domain-packs"
      ),
  });

  const prefsQ = useQuery({
    queryKey: ["studio", "preferences"],
    queryFn: () =>
      studioApi.get<{ preferences: { enabled_domain_packs?: string[]; default_domain_pack?: string } }>(
        "/preferences"
      ),
  });

  const allDomainPacks = useMemo(
    () => domainPacksQ.data?.domain_packs ?? [],
    [domainPacksQ.data?.domain_packs]
  );
  const enabledDomainPacks = useMemo(() => {
    const fromPrefs = prefsQ.data?.preferences?.enabled_domain_packs;
    if (Array.isArray(fromPrefs)) return fromPrefs;
    const fromPacks = domainPacksQ.data?.enabled_domain_packs;
    if (Array.isArray(fromPacks)) return fromPacks;
    return [...DEFAULT_ENABLED_FIELD_IDS];
  }, [prefsQ.data?.preferences?.enabled_domain_packs, domainPacksQ.data?.enabled_domain_packs]);
  const enabledDomainPackSet = useMemo(() => new Set(enabledDomainPacks), [enabledDomainPacks]);
  const domainLabelById = useMemo(() => {
    const map = new Map<string, string>();
    map.set("general", "General");
    map.set("lab", "Lab Overlay");
    map.set("project", "Project Overlay");
    for (const dp of allDomainPacks) {
      map.set(dp.id, dp.short_label || dp.label);
    }
    return map;
  }, [allDomainPacks]);

  const prefsLoaded = Boolean(prefsQ.data?.preferences) && !prefsQ.isError;
  const saveFieldsM = useMutation({
    mutationFn: (nextPacks: string[]) =>
      studioApi.put<{ preferences: { enabled_domain_packs?: string[]; default_domain_pack?: string } }>(
        "/preferences",
        {
          enabled_domain_packs: nextPacks,
          fields_onboarding_completed: true,
        }
      ),
    onSuccess: (res) => {
      qc.setQueryData(["studio", "preferences"], res);
      setShowFieldsEditor(false);
      setSkillPage(0);
      setSelectedIds(new Set());
      void qc.invalidateQueries({ queryKey: ["studio", "preferences"] });
      void qc.invalidateQueries({ queryKey: ["studio", "domain-packs"] });
      void qc.invalidateQueries({ queryKey: ["studio", "skills"] });
      void qc.invalidateQueries({ queryKey: ["studio", "journals"] });
      pushToast("Active research fields updated");
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const memorySearchParams = useMemo(() => {
    const params = new URLSearchParams();
    if (debouncedMemQuery.trim()) params.set("query", debouncedMemQuery.trim());
    params.set("scope", memScope);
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
    memCategoryFilter,
    memStatusFilter,
    memAuthorFilter,
    memSort,
    memPageSize,
    memPage,
  ]);

  const memQ = useQuery({
    queryKey: ["studio", "memory", memPageSize, memorySearchParams],
    queryFn: () => studioApi.get<MemoryResponse>(`/memory?${memorySearchParams}`),
    placeholderData: (prev, prevQuery) => {
      const prevSize = prevQuery?.queryKey?.[2];
      return prevSize === memPageSize ? prev : undefined;
    },
  });

  const skills = useMemo(() => skillsQ.data?.skills ?? [], [skillsQ.data?.skills]);
  const totalSkills = skillsQ.data?.total ?? 0;
  const counts: SkillCounts = skillsQ.data?.counts ?? {
    total: 0,
    verified: 0,
    patched: 0,
    quarantined: 0,
    enabled: 0,
    disabled: 0,
    non_english: 0,
  };
  const facets = skillsQ.data?.facets ?? {
    domains: [],
    categories: [],
    source_repos: [],
    languages: [],
  };

  const customSkills = useMemo(
    () =>
      (customSkillsQ.data?.skills ?? []).filter(
        (s) => s.origin === "lab_overlay" || s.domain === "lab" || s.source_repo === "custom_skills"
      ),
    [customSkillsQ.data?.skills]
  );

  const memEntries = memQ.data?.entries ?? [];
  const totalMemories = memQ.data?.total ?? memEntries.length;
  const memCounts: MemoryCounts = memQ.data?.counts ?? {
    total: 0,
    active: 0,
    proposed: 0,
    archived: 0,
    agent_authored: 0,
    human_authored: 0,
  };

  useEffect(() => {
    if (memQ.isFetching || memQ.isError) return;
    if (memPage > 0 && memPage * memPageSize >= totalMemories) {
      setMemPage(Math.max(0, Math.ceil(totalMemories / memPageSize) - 1));
    }
  }, [memPage, totalMemories, memPageSize, memQ.isFetching, memQ.isError]);

  // Clamp page if total shrunk after filtering/bulk-toggling
  useEffect(() => {
    if (skillsQ.isFetching || skillsQ.isError) return;
    if (skillPage > 0 && skillPage * pageSize >= totalSkills) {
      setSkillPage(Math.max(0, Math.ceil(totalSkills / pageSize) - 1));
    }
  }, [skillPage, totalSkills, pageSize, skillsQ.isFetching, skillsQ.isError]);

  // Indeterminate state for Select Page checkbox (excludes protected core skills)
  const hasSelection = selectedIds.size > 0;
  const selectablePageIds = useMemo(
    () => skills.filter((s) => !s.is_core).map((s) => s.id),
    [skills]
  );
  const selectedOnPageCount = selectablePageIds.filter((id) => selectedIds.has(id)).length;
  const allPageSelected =
    selectablePageIds.length > 0 && selectedOnPageCount === selectablePageIds.length;
  const somePageSelected = selectedOnPageCount > 0 && !allPageSelected;

  useEffect(() => {
    if (selectPageRef.current) {
      selectPageRef.current.indeterminate = somePageSelected;
    }
  }, [somePageSelected, hasSelection]);

  const invalidateSkillQueries = () => {
    void qc.invalidateQueries({ queryKey: ["studio", "skills"] });
    void qc.invalidateQueries({ queryKey: ["studio", "custom-skills"] });
  };

  const toggleSkillM = useMutation({
    mutationFn: async ({ skillId, enabled }: { skillId: string; enabled: boolean }) => {
      setTogglingSkillId(skillId);
      return studioApi.patch<{ id: string; enabled: boolean }>(
        `/skills/${encodeURIComponent(skillId)}`,
        { enabled }
      );
    },
    onSuccess: (res) => {
      setDrawerMeta((prev) => (prev && drawerSkillId === res.id ? { ...prev, enabled: res.enabled } : prev));
      void qc.invalidateQueries({ queryKey: ["studio", "skill-detail", res.id] });
      invalidateSkillQueries();
      pushToast(res.enabled ? "Skill enabled in catalog" : "Skill ignored in catalog");
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
    onSettled: () => setTogglingSkillId(null),
  });

  const bulkToggleM = useMutation({
    mutationFn: async (payload: {
      enabled?: boolean;
      skill_ids?: string[];
      preset?: string;
      label: string;
    }) => {
      if (payload.preset) setActivePreset(payload.preset);
      const body: Record<string, unknown> = {};
      if (payload.preset) {
        body.preset = payload.preset;
      } else {
        body.skill_ids = payload.skill_ids;
        body.enabled = payload.enabled;
      }
      const res = await studioApi.post<BulkToggleResponse>("/skills/bulk-toggle", body);
      return { res, label: payload.label };
    },
    onSuccess: ({ res, label }) => {
      setSelectedIds(new Set());
      invalidateSkillQueries();
      if (drawerSkillId) {
        void qc.invalidateQueries({ queryKey: ["studio", "skill-detail", drawerSkillId] });
      }
      const skipped = res.skipped_core_count ?? 0;
      const suffix = skipped > 0 ? ` (${skipped} core kept active)` : "";
      pushToast(
        `${label}: updated ${res.updated_count} skill${res.updated_count === 1 ? "" : "s"}${suffix}`
      );
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
    onSettled: () => setActivePreset(null),
  });

  const resetOverridesM = useMutation({
    mutationFn: () => studioApi.post<ResetOverridesResponse>("/skills/reset-overrides", {}),
    onSuccess: (res) => {
      setSelectedIds(new Set());
      invalidateSkillQueries();
      if (drawerSkillId) {
        void qc.invalidateQueries({ queryKey: ["studio", "skill-detail", drawerSkillId] });
      }
      pushToast(
        `Reset ${res.cleared_overrides} manual override${res.cleared_overrides === 1 ? "" : "s"} — now following active fields`
      );
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const [memFormProjectId, setMemFormProjectId] = useState("");
  const projectsListQ = useQuery({
    queryKey: ["studio", "projects"],
    queryFn: () => studioApi.get<{ projects: Array<{ id: string; slug: string; name: string }> }>("/projects"),
  });

  const delSkillM = useMutation({
    mutationFn: (skillId: string) => studioApi.del(`/skills/custom/${encodeURIComponent(skillId)}`),
    onSuccess: () => {
      pushToast("Deleted custom lab skill");
      invalidateSkillQueries();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const addMemM = useMutation({
    mutationFn: () => {
      const tags = memFormTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      return studioApi.post<{ entry: MemoryRow }>("/memory", {
        category: memFormCategory,
        scope: memFormScope,
        project_id: memFormScope === "project" ? memFormProjectId || null : null,
        title: memFormTitle.trim(),
        lesson: memFormLesson.trim(),
        applies_when: memFormAppliesWhen.trim(),
        tags,
      });
    },
    onSuccess: () => {
      pushToast("Saved entry to Second-Brain Memory");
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
    mutationFn: ({ id, status }: { id: string; status: "active" | "archived" }) =>
      studioApi.patch<{ id: string; status: string; updated_at?: string }>(
        `/memory/${encodeURIComponent(id)}`,
        { status }
      ),
    onSuccess: (res, vars) => {
      setDrawerMemory((prev) =>
        prev && prev.id === vars.id
          ? {
              ...prev,
              status: vars.status,
              updated_at: res?.updated_at ?? prev.updated_at,
            }
          : prev
      );
      void qc.invalidateQueries({ queryKey: ["studio", "memory"] });
      pushToast(vars.status === "active" ? "Memory approved & active" : "Memory archived");
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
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

  const addSkillM = useMutation({
    mutationFn: () =>
      studioApi.post<CustomSkillCreateResponse>("/skills/custom", {
        name: csName.trim(),
        description: csDesc.trim(),
        domain: csDomain.trim() || "lab",
        phase: csPhase,
        body: csBody.trim(),
      }),
    onSuccess: (res) => {
      pushToast(`Created lab skill ${res.skill_id}`);
      setCsName("");
      setCsDesc("");
      setCsDomain("lab");
      setCsPhase("any");
      setCsBody("");
      invalidateSkillQueries();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const hasSkillFilters =
    skillQuery.trim() !== "" ||
    skillDomain !== "all" ||
    skillCategory !== "all" ||
    skillLanguage !== "en" ||
    skillEnabledFilter !== "enabled" ||
    skillSort !== "precedence";

  const hasMemoryFilters =
    memQuery.trim() !== "" ||
    memScope !== "all" ||
    memCategoryFilter !== "all" ||
    memStatusFilter !== "all" ||
    memAuthorFilter !== "all" ||
    memSort !== "newest";

  const resetSkillFilters = () => {
    setSkillQuery("");
    setDebouncedSkillQuery("");
    setSkillDomain("all");
    setSkillCategory("all");
    setSkillLanguage("en");
    setSkillEnabledFilter("enabled");
    setSkillSort("precedence");
    setSkillPage(0);
    setSelectedIds(new Set());
  };

  const resetMemoryFilters = () => {
    setMemQuery("");
    setDebouncedMemQuery("");
    setMemScope("all");
    setMemCategoryFilter("all");
    setMemStatusFilter("all");
    setMemAuthorFilter("all");
    setMemSort("newest");
    setMemPage(0);
  };

  const toggleSelectOne = (skillId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(skillId)) next.delete(skillId);
      else next.add(skillId);
      return next;
    });
  };

  const toggleSelectPage = () => {
    if (allPageSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(selectablePageIds));
    }
  };

  const openSkillDrawer = (skill: SkillRow) => {
    setDrawerSkillId(skill.id);
    setDrawerMeta(toSkillMeta(skill));
  };

  const rangeStart = totalSkills === 0 ? 0 : skillPage * pageSize + 1;
  const rangeEnd = totalSkills === 0 ? 0 : Math.min(totalSkills, skillPage * pageSize + skills.length);
  const totalPages = Math.max(1, Math.ceil(totalSkills / pageSize));
  const memRangeStart = totalMemories === 0 ? 0 : memPage * memPageSize + 1;
  const memRangeEnd =
    totalMemories === 0 ? 0 : Math.min(totalMemories, memPage * memPageSize + memEntries.length);
  const memTotalPages = Math.max(1, Math.ceil(totalMemories / memPageSize));
  const overridesCount = counts.overrides ?? 0;
  const coreCount = counts.core_protected ?? 7;

  const activeDomainFacets = useMemo(
    () =>
      facets.domains.filter(
        (f) => f.value === "general" || f.value === "lab" || f.value === "project" || enabledDomainPackSet.has(f.value)
      ),
    [facets.domains, enabledDomainPackSet]
  );
  const inactiveDomainFacets = useMemo(
    () =>
      facets.domains.filter(
        (f) => f.value !== "general" && f.value !== "lab" && f.value !== "project" && !enabledDomainPackSet.has(f.value)
      ),
    [facets.domains, enabledDomainPackSet]
  );

  const openFieldsEditor = () => {
    setDraftEnabledPacks([...enabledDomainPacks]);
    setShowFieldsEditor((v) => !v);
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              Skills &amp; Memory Hub
            </h1>
            <InfoTooltip
              side="bottom"
              title="How Skills & Memory work"
              content="The Skill Librarian indexes your canonical and custom lab skills, but only active (checked) skills are recommended and loaded on demand by AI agents. Second-Brain Memory stores durable lessons contributed by both you and agents over MCP; lab-wide entries pass an automatic PHI firewall."
            />
          </div>
          <p className="max-w-[70ch] text-sm text-muted-foreground">
            Curate active workflow skills, review cross-project memory entries, and author high-precedence lab overlays.
          </p>
        </div>

        <Link
          to="/servers"
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-sm font-medium text-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plug className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>Upstream Tools</span>
        </Link>
      </div>

      {/* Desktop Tabs */}
      <div
        role="tablist" onKeyDown={moveAndSelect}
        aria-label="Skills and Memory Hub sections"
        className="flex items-center gap-1 overflow-x-auto border-b border-border"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "skills"}
          tabIndex={activeTab === "skills" ? 0 : -1}
          onClick={() => setActiveTab("skills")}
          className={cn(
            "relative -mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            activeTab === "skills"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
          )}
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          <span>Skills Catalog</span>
          <span
            className="text-xs font-normal tabular-nums text-muted-foreground"
          >
            {counts.enabled} active
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "memory"}
          tabIndex={activeTab === "memory" ? 0 : -1}
          onClick={() => setActiveTab("memory")}
          className={cn(
            "relative -mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            activeTab === "memory"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
          )}
        >
          <Brain className="h-4 w-4" aria-hidden="true" />
          <span>Second-Brain Memory</span>
          <span
            className="text-xs font-normal tabular-nums text-muted-foreground"
          >
            {memCounts.total}
          </span>
          {memCounts.proposed > 0 && (
            <Status tone="warning" className="tabular-nums">
              {memCounts.proposed} to approve
            </Status>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "custom"}
          tabIndex={activeTab === "custom" ? 0 : -1}
          onClick={() => setActiveTab("custom")}
          className={cn(
            "relative -mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            activeTab === "custom"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
          )}
        >
          <FilePlus2 className="h-4 w-4" aria-hidden="true" />
          <span>Custom Lab Skills</span>
          <span
            className="text-xs font-normal tabular-nums text-muted-foreground"
          >
            {customSkills.length}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "voice"}
          tabIndex={activeTab === "voice" ? 0 : -1}
          onClick={() => setActiveTab("voice")}
          className={cn(
            "relative -mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            activeTab === "voice"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
          )}
        >
          <PenTool className="h-4 w-4" aria-hidden="true" />
          <span>Author Voice</span>
        </button>
      </div>

      {/* TAB 1: SKILLS CATALOG */}
      {activeTab === "skills" && (
        <div role="tabpanel" aria-label="Skills Catalog" className="space-y-3">
          {/* Active Research Fields Bar (single source of truth synced with Settings) */}
          <div className="space-y-2 rounded-lg border border-border bg-muted/25 px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 font-medium text-foreground">
                  Active fields:
                  <InfoTooltip
                    title="Synced With Settings → Studio Defaults"
                    content={`These fields automatically control which skills are active across your projects. The ${coreCount} built-in Core skills always stay on. Changes here update Settings → Studio Defaults directly.`}
                  />
                </span>
                <Tag className="gap-1">
                  <Lock className="h-3 w-3 text-primary" aria-hidden="true" />
                  General
                </Tag>
                {enabledDomainPacks.map((id) => (
                  <Tag key={id} data-testid={`hub-active-field-${id}`}>
                    {domainLabelById.get(id) ?? id}
                  </Tag>
                ))}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="hub-edit-fields-btn"
                  disabled={!prefsLoaded}
                  onClick={openFieldsEditor}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                  <span>{showFieldsEditor ? "Close" : "Edit Fields"}</span>
                </Button>
                <Link
                  to="/settings?tab=defaults"
                  className="text-xs font-medium text-muted-foreground hover:text-primary hover:underline"
                >
                  Settings →
                </Link>
              </div>
            </div>

            {showFieldsEditor && allDomainPacks.length > 0 && (
              <div className="space-y-2.5 border-t border-border pt-2.5">
                <DomainPacksPicker
                  packs={allDomainPacks}
                  selected={draftEnabledPacks}
                  onChange={setDraftEnabledPacks}
                  disabled={saveFieldsM.isPending}
                />
                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={saveFieldsM.isPending}
                    onClick={() => setShowFieldsEditor(false)}
                    className="h-7 px-2.5 text-xs"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    data-testid="hub-save-fields-btn"
                    disabled={!prefsLoaded || saveFieldsM.isPending}
                    onClick={() => saveFieldsM.mutate(draftEnabledPacks)}
                    className="h-7 px-3 text-xs"
                  >
                    {saveFieldsM.isPending ? "Saving…" : "Save Fields"}
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Quick Curate & Counts Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-0.5 text-xs font-medium text-muted-foreground">
                Curate:
              </span>
              {QUICK_CURATE_PRESETS.map(({ preset, label, confirmTitle, confirmBody, confirmLabel }) => {
                const isRunning = bulkToggleM.isPending && activePreset === preset;
                return (
                  <Button
                    key={preset}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={bulkToggleM.isPending || resetOverridesM.isPending}
                    className="h-7 px-2 text-xs"
                    onClick={async () => {
                      const ok = await askToConfirm({
                        title: confirmTitle,
                        body: confirmBody,
                        confirmLabel,
                      });
                      if (ok) bulkToggleM.mutate({ preset, label });
                    }}
                  >
                    {isRunning ? "Applying…" : label}
                  </Button>
                );
              })}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={bulkToggleM.isPending || resetOverridesM.isPending}
                className="h-7 gap-1 px-2 text-xs"
                onClick={async () => {
                  const ok = await askToConfirm({
                    title: "Reset manual overrides to active fields?",
                    body:
                      overridesCount > 0
                        ? `This clears ${overridesCount} manual per-skill override${overridesCount === 1 ? "" : "s"} so the catalog follows your active fields plus the ${coreCount} Core skills.`
                        : `Re-applies your active fields plus the ${coreCount} Core skills.`,
                    confirmLabel: "Reset Overrides",
                  });
                  if (ok) resetOverridesM.mutate();
                }}
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>
                  {resetOverridesM.isPending
                    ? "Resetting…"
                    : overridesCount > 0
                      ? `Reset Overrides (${overridesCount})`
                      : "Reset Overrides"}
                </span>
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
              <Tag>{counts.enabled} active</Tag>
              <Tag>{counts.disabled} ignored</Tag>
              <Tag>
                <Lock className="h-3 w-3 text-primary" aria-hidden="true" />
                {coreCount} core
              </Tag>
              {counts.patched > 0 && (
                <Tag>
                  {counts.patched} warnings
                  <InfoTooltip
                    title="Skill audit warnings"
                    content="Every skill is audited before shipping. Open a marked skill to read its audit note."
                  />
                </Tag>
              )}
              <AgentPromptButton
                prompt={agentPrompts.curateSkills()}
                label="Curate via Agent"
                size="xs"
              />
            </div>
          </div>

          {/* Filter, Sort & View Bar (single horizontal row on desktop 1440px) */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="relative min-w-[160px] flex-1">
              <Search
                className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={skillQuery}
                onChange={(e) => setSkillQuery(e.target.value)}
                placeholder="Search skills..."
                className="h-8 pl-7 pr-7 text-xs"
                data-testid="skills-search-input"
                aria-label="Search skills"
              />
              {skillQuery && (
                <button
                  type="button"
                  aria-label="Clear skill search"
                  onClick={() => {
                    setSkillQuery("");
                    setDebouncedSkillQuery("");
                    setSkillPage(0);
                    setSelectedIds(new Set());
                  }}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <select
              value={skillDomain}
              onChange={(e) => handleDomainChange(e.target.value)}
              aria-label="Filter by domain"
              className={cn(SELECT_CLS, "h-8 max-w-[185px] px-2")}
            >
              <option value="all">All Fields</option>
              {activeDomainFacets.length > 0 && (
                <optgroup label="Active Fields">
                  {activeDomainFacets.map((f) => (
                    <option key={f.value} value={f.value}>
                      {domainLabelById.get(f.value) ?? f.value} ({f.count})
                    </option>
                  ))}
                </optgroup>
              )}
              {inactiveDomainFacets.length > 0 && (
                <optgroup label="Inactive Fields">
                  {inactiveDomainFacets.map((f) => (
                    <option key={f.value} value={f.value}>
                      {domainLabelById.get(f.value) ?? f.value} ({f.count})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            <select
              value={skillCategory}
              onChange={(e) => handleCategoryChange(e.target.value)}
              aria-label="Filter by category"
              className={cn(SELECT_CLS, "h-8 px-2")}
            >
              <option value="all">All Categories</option>
              {facets.categories.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.value} ({f.count})
                </option>
              ))}
            </select>

            <select
              value={skillLanguage}
              onChange={(e) => handleLanguageChange(e.target.value as LanguageFilter)}
              aria-label="Filter by language"
              className={cn(SELECT_CLS, "h-8 px-2")}
            >
              <option value="en">English Only</option>
              <option value="all">All Languages</option>
              <option value="non_en">Non-English</option>
              <option value="zh">Chinese</option>
            </select>

            <select
              value={skillEnabledFilter}
              onChange={(e) => handleEnabledFilterChange(e.target.value as EnabledFilter)}
              aria-label="Filter by catalog status"
              className={cn(SELECT_CLS, "h-8 px-2")}
            >
              <option value="enabled">Active Only</option>
              <option value="all">Active &amp; Ignored</option>
              <option value="disabled">Ignored Only</option>
            </select>

            <select
              value={skillSort}
              onChange={(e) => handleSortChange(e.target.value as SkillSort)}
              aria-label="Sort skills"
              className={cn(SELECT_CLS, "h-8 px-2")}
            >
              <option value="precedence">Recommended</option>
              <option value="name_asc">Name A → Z</option>
              <option value="name_desc">Name Z → A</option>
              <option value="domain">Field</option>
              <option value="enabled">Active First</option>
            </select>

            <div
              role="group"
              aria-label="Skills view mode"
              className="inline-flex h-8 shrink-0 items-center rounded-md border border-input bg-background p-0.5"
            >
              <button
                type="button"
                data-testid="skills-view-grid"
                aria-pressed={skillsView === "grid"}
                aria-label="Grid view (12 per page)"
                title="Grid view (12 per page)"
                onClick={() => handleViewChange("grid")}
                className={cn(
                  "inline-flex h-full items-center gap-1 rounded px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  skillsView === "grid"
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Grid</span>
              </button>
              <button
                type="button"
                data-testid="skills-view-table"
                aria-pressed={skillsView === "table"}
                aria-label="Compact table view (15 per page)"
                title="Compact table view (15 per page)"
                onClick={() => handleViewChange("table")}
                className={cn(
                  "inline-flex h-full items-center gap-1 rounded px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  skillsView === "table"
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <List className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Table</span>
              </button>
            </div>

            {hasSkillFilters && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={resetSkillFilters}
                className="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Reset
              </Button>
            )}
          </div>

          {/* Bulk Action Bar or Top Select + Pagination Row */}
          {selectedIds.size > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/35 bg-primary/8 px-3.5 py-2 text-xs">
              <div className="flex items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-foreground">
                  <input
                    ref={selectPageRef}
                    type="checkbox"
                    checked={allPageSelected}
                    disabled={selectablePageIds.length === 0}
                    onChange={toggleSelectPage}
                    className="h-4 w-4 rounded border-input accent-primary"
                  />
                  <span className="tabular-nums">{selectedIds.size} selected</span>
                </label>
                <span className="text-muted-foreground">
                  Apply bulk catalog visibility change:
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  disabled={bulkToggleM.isPending}
                  onClick={() =>
                    bulkToggleM.mutate({
                      skill_ids: Array.from(selectedIds),
                      enabled: true,
                      label: "Enable Selected",
                    })
                  }
                >
                  Enable Selected
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  disabled={bulkToggleM.isPending}
                  onClick={() =>
                    bulkToggleM.mutate({
                      skill_ids: Array.from(selectedIds),
                      enabled: false,
                      label: "Ignore Selected",
                    })
                  }
                >
                  Ignore Selected
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => setSelectedIds(new Set())}
                >
                  Clear
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
              <div className="flex items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 hover:text-foreground">
                  <input
                    ref={selectPageRef}
                    type="checkbox"
                    checked={allPageSelected}
                    disabled={selectablePageIds.length === 0}
                    onChange={toggleSelectPage}
                    className="h-4 w-4 rounded border-input accent-primary"
                  />
                  <span>Select Page</span>
                </label>
                {skillsQ.isFetching && !skillsQ.isPending && (
                  <span className="text-xs text-primary">Refreshing…</span>
                )}
              </div>
              {!skillsQ.isPending && !skillsQ.isError && totalSkills > 0 && (
                <CatalogPaginationBar
                  ariaLabel="Skills catalog pagination"
                  itemLabel="skills"
                  compact
                  rangeStart={rangeStart}
                  rangeEnd={rangeEnd}
                  totalItems={totalSkills}
                  page={skillPage}
                  totalPages={totalPages}
                  isFetching={skillsQ.isFetching}
                  onPrev={() => handlePageChange(skillPage - 1)}
                  onNext={() => handlePageChange(skillPage + 1)}
                />
              )}
            </div>
          )}

          {/* Skills Grid or Compact Table (name-only items; click to open full details) */}
          {skillsQ.isPending ? (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3" aria-busy="true">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="flex h-20 flex-col justify-between rounded-xl border border-border bg-card p-2.5"
                >
                  <div className="flex items-center justify-between">
                    <Skeleton className="h-4 w-16 rounded-full" />
                    <Skeleton className="h-4 w-12" />
                  </div>
                  <Skeleton className="h-4 w-2/3" />
                </div>
              ))}
            </div>
          ) : skillsQ.isError ? (
            <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-5 text-sm text-destructive">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <p className="font-medium">Failed to load skills catalog</p>
                  <p className="text-xs text-destructive/90">
                    {skillsQ.error instanceof Error ? skillsQ.error.message : "Unexpected API error."}
                  </p>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={() => void skillsQ.refetch()}>
                  Retry
                </Button>
              </div>
            </div>
          ) : skills.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-card px-6 py-12 text-center">
              <Sparkles className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
              <h2 className="mt-3 text-sm font-semibold text-foreground">
                No skills match your current filters
              </h2>
              <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
                {skillEnabledFilter === "enabled"
                  ? "Switch the status filter to Active & Ignored to browse inactive fields or manually ignored skills."
                  : "Adjust your search terms or reset filters to browse the catalog."}
              </p>
              <div className="mt-4 flex items-center justify-center gap-2">
                {hasSkillFilters && (
                  <Button type="button" variant="outline" size="sm" onClick={resetSkillFilters}>
                    Reset Filters
                  </Button>
                )}
                {skillEnabledFilter === "enabled" && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => handleEnabledFilterChange("all")}
                  >
                    Show Active &amp; Ignored
                  </Button>
                )}
              </div>
            </div>
          ) : skillsView === "table" ? (
            <div className="overflow-x-auto rounded-lg border border-border bg-card">
              <table className="w-full min-w-[680px] text-left text-xs">
                <thead className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground">
                  <tr>
                    <th className="w-9 px-3 py-2">
                      <span className="sr-only">Select</span>
                    </th>
                    <th className="w-36 px-2 py-2">Status</th>
                    <th className="px-2 py-2">Skill Name</th>
                    <th className="w-56 px-2 py-2">Field · Phase</th>
                    <th className="w-36 px-3 py-2">Category</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {skills.map((skill) => {
                    const langInfo = formatLanguagePill(skill.language);
                    const isSelected = selectedIds.has(skill.id);
                    const isToggling = togglingSkillId === skill.id;
                    const isCore = Boolean(skill.is_core);
                    const domainLabel = domainLabelById.get(skill.domain) ?? skill.domain;
                    return (
                      <tr
                        key={skill.id}
                        onClick={() => openSkillDrawer(skill)}
                        className={cn(
                          "cursor-pointer transition-colors",
                          skill.enabled ? "hover:bg-accent/25" : "bg-muted/30 hover:bg-muted/50",
                          isSelected && "bg-primary/8"
                        )}
                      >
                        <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={isCore}
                            title={
                              isCore
                                ? "Core skills stay active and cannot be bulk-ignored"
                                : "Select for bulk Enable / Ignore actions"
                            }
                            aria-label={`Select ${skill.name} for bulk action`}
                            onChange={() => toggleSelectOne(skill.id)}
                            className="h-3.5 w-3.5 rounded border-input accent-primary disabled:cursor-not-allowed disabled:opacity-45"
                          />
                        </td>
                        <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                          {isCore ? (
                            <span
                              title={CORE_SKILL_TOOLTIP}
                              className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary whitespace-nowrap"
                            >
                              <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                              Core · Always On
                            </span>
                          ) : (
                            <label
                              title="Check to keep active in MCP catalog; uncheck to ignore"
                              className={cn(
                                "inline-flex cursor-pointer items-center gap-1.5 font-medium whitespace-nowrap",
                                skill.enabled ? "text-foreground" : "text-muted-foreground"
                              )}
                            >
                              <input
                                type="checkbox"
                                checked={skill.enabled}
                                disabled={isToggling}
                                aria-label={`Toggle ${skill.name} ${skill.enabled ? "ignored" : "active"} in catalog`}
                                onChange={(e) => {
                                  e.stopPropagation();
                                  toggleSkillM.mutate({
                                    skillId: skill.id,
                                    enabled: !skill.enabled,
                                  });
                                }}
                                className="h-3 w-3 shrink-0 cursor-pointer rounded border-input accent-primary disabled:cursor-wait"
                              />
                              <span>{skill.enabled ? "Active" : "Ignored"}</span>
                            </label>
                          )}
                        </td>
                        <td className="max-w-[340px] px-2 py-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openSkillDrawer(skill);
                            }}
                            className="block w-full truncate text-left font-semibold text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {skill.name}
                          </button>
                        </td>
                        <td className="px-2 py-2 text-muted-foreground">
                          <span className="block truncate">
                            {domainLabel} · {skill.phase}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap items-center gap-1">
                            {skill.category && skill.category !== "domain" && (
                              <Tag>{skill.category}</Tag>
                            )}
                            {langInfo.isNonEnglish && (
                              <Tag>
                                <Languages className="h-3 w-3" aria-hidden="true" />
                                {langInfo.label}
                              </Tag>
                            )}
                            <AuditStatus status={skill.audit_status} notes={skill.audit_notes} />
                            {(!skill.category || skill.category === "domain") &&
                              !langInfo.isNonEnglish &&
                              skill.audit_status === "verified" && (
                                <span className="text-muted-foreground">domain</span>
                              )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
              {skills.map((skill) => {
                const langInfo = formatLanguagePill(skill.language);
                const isSelected = selectedIds.has(skill.id);
                const isToggling = togglingSkillId === skill.id;
                const isCore = Boolean(skill.is_core);
                const domainLabel = domainLabelById.get(skill.domain) ?? skill.domain;
                return (
                  <article
                    key={skill.id}
                    onClick={() => openSkillDrawer(skill)}
                    className={cn(
                      "group flex h-full cursor-pointer flex-col justify-between gap-2 rounded-xl border p-3 transition-colors",
                      skill.enabled
                        ? "border-border bg-card hover:border-primary/40 hover:bg-accent/20"
                        : "border-border/80 bg-muted/35 hover:border-border",
                      isSelected && "border-primary/60 ring-2 ring-primary/25"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      {isCore ? (
                        <span
                          title={CORE_SKILL_TOOLTIP}
                          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
                        >
                          <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                          Core · Always On
                        </span>
                      ) : (
                        <label
                          onClick={(e) => e.stopPropagation()}
                          title="Check to keep active in MCP catalog; uncheck to ignore"
                          className={cn(
                            "inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-xs font-medium hover:text-foreground",
                            skill.enabled ? "text-foreground" : "text-muted-foreground"
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={skill.enabled}
                            disabled={isToggling}
                            aria-label={`Toggle ${skill.name} ${skill.enabled ? "ignored" : "active"} in catalog`}
                            onChange={(e) => {
                              e.stopPropagation();
                              toggleSkillM.mutate({
                                skillId: skill.id,
                                enabled: !skill.enabled,
                              });
                            }}
                            className="h-3 w-3 shrink-0 cursor-pointer rounded border-input accent-primary disabled:cursor-wait"
                          />
                          <span>{skill.enabled ? "Active" : "Ignored"}</span>
                        </label>
                      )}

                      <div className="flex items-center gap-1.5">
                        <AuditStatus status={skill.audit_status} notes={skill.audit_notes} />
                        <label
                          onClick={(e) => e.stopPropagation()}
                          className={cn(
                            "inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-xs text-muted-foreground transition-colors",
                            isCore
                              ? "cursor-not-allowed opacity-45"
                              : "cursor-pointer hover:bg-accent hover:text-foreground",
                            isSelected && "bg-primary/10 font-medium text-primary"
                          )}
                          title={
                            isCore
                              ? "Core skills stay active and cannot be bulk-ignored"
                              : "Select for bulk Enable / Ignore actions"
                          }
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={isCore}
                            aria-label={`Select ${skill.name} for bulk action`}
                            onChange={() => toggleSelectOne(skill.id)}
                            className="h-3.5 w-3.5 rounded border-input accent-primary disabled:cursor-not-allowed"
                          />
                          <span>Select</span>
                        </label>
                      </div>
                    </div>

                    <div className="min-w-0 space-y-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openSkillDrawer(skill);
                        }}
                        className="block w-full truncate text-left text-sm font-semibold text-foreground transition-colors group-hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {skill.name}
                      </button>
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="truncate">
                          {domainLabel} · {skill.phase}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {skill.category && skill.category !== "domain" && (
                            <Tag>{skill.category}</Tag>
                          )}
                          {langInfo.isNonEnglish && (
                            <Tag>
                              <Languages className="h-3 w-3" aria-hidden="true" />
                              {langInfo.label}
                            </Tag>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {/* Pagination Footer */}
          {!skillsQ.isPending && !skillsQ.isError && totalSkills > 0 && (
            <CatalogPaginationBar
              ariaLabel="Skills catalog pagination"
              itemLabel="skills"
              rangeStart={rangeStart}
              rangeEnd={rangeEnd}
              totalItems={totalSkills}
              page={skillPage}
              totalPages={totalPages}
              isFetching={skillsQ.isFetching}
              onPrev={() => handlePageChange(skillPage - 1)}
              onNext={() => handlePageChange(skillPage + 1)}
            />
          )}
        </div>
      )}

      {/* TAB 2: SECOND-BRAIN MEMORY */}
      {activeTab === "memory" && (
        <div role="tabpanel" aria-label="Second-Brain Memory" className="space-y-3">
          {/* Compact 1-Line Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-card px-3.5 py-2">
            <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
              <InfoTooltip
                title="How Second-Brain Memory works"
                content="Stores durable lessons recorded by you or AI agents via studio__memory_record. Lab-wide entries pass an automatic PHI firewall; agent proposals wait for your approval."
              />
              <Tag>{memCounts.active} active</Tag>
              <Tag>{memCounts.proposed} proposed</Tag>
              <Tag>{memCounts.agent_authored} agents</Tag>
              <Tag>{memCounts.human_authored} you</Tag>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <AgentPromptButton
                prompt={agentPrompts.recordMemory()}
                label="Ask Agent to Record"
                size="xs"
              />
              <Button
                type="button"
                size="sm"
                className="h-7 gap-1 px-2.5 text-xs"
                onClick={() => {
                  setMemFormError(null);
                  setShowAddMemory((v) => !v);
                }}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add Memory</span>
              </Button>
            </div>
          </div>

          {/* Collapsible Add Memory Form */}
          {showAddMemory && (
            <Card className="border-primary/35">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                <CardTitle className="text-sm font-semibold">Add Memory Entry</CardTitle>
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
                        <option value="lab">Lab-wide (PHI firewall enforced)</option>
                        <option value="project">Project-scoped</option>
                      </select>
                    </div>
                  </div>

                  {memFormScope === "project" && (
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
                        {(projectsListQ.data?.projects ?? []).map((p) => (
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
                      disabled={addMemM.isPending || !memFormTitle.trim() || !memFormLesson.trim()}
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
                placeholder="Search memories..."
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

            <select
              value={memScope}
              onChange={(e) => handleMemScopeChange(e.target.value as MemoryScope)}
              aria-label="Filter memory by scope"
              className={cn(SELECT_CLS, "h-8 px-2")}
            >
              <option value="all">All Scopes</option>
              <option value="lab">Lab-wide</option>
              <option value="project">Project</option>
            </select>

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
              onChange={(e) => handleMemStatusChange(e.target.value as MemoryStatus)}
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
              onChange={(e) => handleMemAuthorChange(e.target.value as MemoryAuthor)}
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

          {/* Top Memory Pagination Row */}
          {!memQ.isPending && !memQ.isError && totalMemories > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
              <span>
                {memQ.isFetching ? "Refreshing…" : "Click any memory to read full lesson"}
              </span>
              <CatalogPaginationBar
                ariaLabel="Memory pagination"
                itemLabel="memories"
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
                {hasMemoryFilters ? "No memory entries match your filters" : "No memories recorded yet"}
              </h2>
              <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
                {hasMemoryFilters
                  ? "Broaden your search or reset filters to see other saved lab and project lessons."
                  : "Record reusable methodological pitfalls, cohort conventions, or writing preferences manually—or ask your connected AI agent to save one over MCP."}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {hasMemoryFilters ? (
                  <Button type="button" variant="outline" size="sm" onClick={resetMemoryFilters}>
                    Reset Filters
                  </Button>
                ) : (
                  <>
                    <Button type="button" size="sm" onClick={() => setShowAddMemory(true)}>
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add Memory</span>
                    </Button>
                    <AgentPromptButton
                      prompt={agentPrompts.recordMemory()}
                      label="Ask Agent to Record"
                    />
                  </>
                )}
              </div>
            </div>
          ) : memoryView === "table" ? (
            <div className="overflow-x-auto rounded-lg border border-border bg-card">
              <table className="w-full min-w-[740px] text-left text-xs">
                <thead className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Title</th>
                    <th className="w-24 px-2 py-2">Scope</th>
                    <th className="w-32 px-2 py-2">Category</th>
                    <th className="w-32 px-2 py-2">Author</th>
                    <th className="w-24 px-2 py-2">Status</th>
                    <th className="w-28 px-2 py-2">Updated</th>
                    <th className="w-28 px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {memEntries.map((m) => {
                    const isAgent = m.created_by !== "human";
                    const timestamp = m.updated_at || m.created_at;
                    return (
                      <tr
                        key={m.id}
                        onClick={() => setDrawerMemory(m)}
                        className={cn(
                          "cursor-pointer transition-colors hover:bg-accent/25",
                          m.status === "archived" && "bg-muted/25"
                        )}
                      >
                        <td className="max-w-[340px] px-3 py-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDrawerMemory(m);
                            }}
                            className="block w-full truncate text-left font-semibold text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {m.title}
                          </button>
                        </td>
                        <td className="px-2 py-2 text-muted-foreground">
                          {m.scope === "lab" ? "Lab-wide" : "Project"}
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
                          <MemoryStatus status={m.status} />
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

                return (
                  <article
                    key={m.id}
                    onClick={() => setDrawerMemory(m)}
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
                            setDrawerMemory(m);
                          }}
                          className="min-w-0 flex-1 truncate text-left text-sm font-semibold text-foreground group-hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {m.title}
                        </button>
                        <MemoryStatus status={m.status} />
                      </div>
                      <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {m.lesson}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2 text-xs text-muted-foreground">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <span>{m.scope === "lab" ? "Lab-wide" : "Project"}</span>
                        <span>·</span>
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

          {/* Bottom Memory Pagination Footer */}
          {!memQ.isPending && !memQ.isError && totalMemories > 0 && (
            <CatalogPaginationBar
              ariaLabel="Memory pagination"
              itemLabel="memories"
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
        </div>
      )}

      {/* TAB 3: CUSTOM LAB SKILLS */}
      {activeTab === "custom" && (
        <div role="tabpanel" aria-label="Custom Lab Skills" className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left: Creation Form */}
          <Card className="lg:col-span-5">
            <CardHeader className="space-y-2 pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <CardTitle className="text-base">Create Custom Skill</CardTitle>
                  <InfoTooltip
                    side="bottom"
                    title="Overlay Precedence"
                    content="Custom lab skills are indexed with origin lab_overlay and precedence 50, so they take priority over built-in catalog skills with matching names or workflows."
                  />
                </div>
                <AgentPromptButton
                  prompt={agentPrompts.createCustomSkill()}
                  label="Ask Agent to Author"
                  size="xs"
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Save reusable lab protocols, reporting checklists, or author voice overlays as Markdown skills.
              </p>
            </CardHeader>
            <CardContent>
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!csName.trim() || !csDesc.trim() || !csBody.trim()) return;
                  addSkillM.mutate();
                }}
              >
                <div className="space-y-1">
                  <label htmlFor="cs-name" className="block text-xs font-medium text-foreground">
                    Skill Name
                  </label>
                  <Input
                    id="cs-name"
                    placeholder="e.g., my-lab-eeg-protocol"
                    value={csName}
                    onChange={(e) => setCsName(e.target.value)}
                    className="text-xs"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="cs-desc" className="block text-xs font-medium text-foreground">
                    Short Description
                  </label>
                  <Input
                    id="cs-desc"
                    placeholder="When the Skill Librarian should recommend this overlay"
                    value={csDesc}
                    onChange={(e) => setCsDesc(e.target.value)}
                    className="text-xs"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="cs-domain" className="block text-xs font-medium text-foreground">
                      Domain
                    </label>
                    <Input
                      id="cs-domain"
                      list="ors-domain-suggestions"
                      value={csDomain}
                      onChange={(e) => setCsDomain(e.target.value)}
                      placeholder="lab"
                      className="text-xs"
                    />
                    <datalist id="ors-domain-suggestions">
                      {DOMAIN_SUGGESTIONS.map((d) => (
                        <option key={d} value={d} />
                      ))}
                    </datalist>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="cs-phase" className="block text-xs font-medium text-foreground">
                      Phase
                    </label>
                    <select
                      id="cs-phase"
                      value={csPhase}
                      onChange={(e) => setCsPhase(e.target.value)}
                      className={cn(SELECT_CLS, "w-full")}
                    >
                      {SKILL_PHASES.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="cs-body" className="block text-xs font-medium text-foreground">
                    Markdown Instructions
                  </label>
                  <textarea
                    id="cs-body"
                    placeholder={"# Protocol Overview\n\n- Step 1: ...\n- Guardrail: ..."}
                    value={csBody}
                    onChange={(e) => setCsBody(e.target.value)}
                    rows={12}
                    className={cn(TEXTAREA_CLS, "font-mono leading-relaxed")}
                  />
                </div>

                <Button
                  type="submit"
                  size="sm"
                  disabled={addSkillM.isPending || !csName.trim() || !csDesc.trim() || !csBody.trim()}
                  className="w-full"
                >
                  {addSkillM.isPending ? "Creating & Indexing…" : "Create Lab Skill"}
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* Right: Existing Lab Skills List */}
          <div className="space-y-3 lg:col-span-7">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold tracking-tight text-foreground">
                  Your Lab Skills
                </h2>
                <Tag className="tabular-nums">{customSkills.length}</Tag>
              </div>
              <span className="text-xs text-muted-foreground">
                Click any skill to inspect or copy its agent prompt
              </span>
            </div>

            {customSkillsQ.isPending ? (
              <div className="space-y-2.5" aria-busy="true">
                {Array.from({ length: 3 }).map((_, idx) => (
                  <div key={idx} className="space-y-2 rounded-xl border border-border bg-card p-4">
                    <Skeleton className="h-4 w-1/3" />
                    <Skeleton className="h-3 w-4/5" />
                    <Skeleton className="h-4 w-48" />
                  </div>
                ))}
              </div>
            ) : customSkillsQ.isError ? (
              <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-5 text-sm text-destructive">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs">
                    {customSkillsQ.error instanceof Error
                      ? customSkillsQ.error.message
                      : "Could not load custom lab skills."}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void customSkillsQ.refetch()}
                  >
                    Retry
                  </Button>
                </div>
              </div>
            ) : customSkills.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-card px-6 py-12 text-center">
                <FilePlus2 className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
                <h3 className="mt-3 text-sm font-semibold text-foreground">
                  No custom lab skills yet
                </h3>
                <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
                  Use the form on the left to add your lab&apos;s SOPs, analysis standards, or writing
                  voice—or translate a non-English catalog skill into an English overlay.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {customSkills.map((skill) => {
                  const isToggling = togglingSkillId === skill.id;
                  return (
                    <article
                      key={skill.id}
                      onClick={() => openSkillDrawer(skill)}
                      className={cn(
                        "group flex cursor-pointer items-start justify-between gap-3 rounded-xl border p-4 transition-colors",
                        skill.enabled
                          ? "border-border bg-card hover:border-primary/40 hover:bg-accent/20"
                          : "border-border/80 bg-muted/35 hover:border-border"
                      )}
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        <input
                          type="checkbox"
                          checked={skill.enabled}
                          disabled={isToggling}
                          aria-label={`Toggle ${skill.name} ${skill.enabled ? "ignored" : "active"}`}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            e.stopPropagation();
                            toggleSkillM.mutate({
                              skillId: skill.id,
                              enabled: !skill.enabled,
                            });
                          }}
                          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-input accent-primary"
                        />
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openSkillDrawer(skill);
                              }}
                              className="truncate text-left text-sm font-semibold text-foreground group-hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {skill.name}
                            </button>
                            {!skill.enabled && (
                              <Status>Ignored</Status>
                            )}
                            <AuditStatus status={skill.audit_status} notes={skill.audit_notes} />
                          </div>
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {skill.description || "No description provided."}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs text-muted-foreground">
                            <Tag>
                              {skill.domain}
                            </Tag>
                            <Tag>
                              phase: {skill.phase}
                            </Tag>
                            <span className="font-mono text-xs tabular-nums">
                              precedence {skill.precedence}
                            </span>
                            <span className="font-mono text-xs">· {skill.id}</span>
                          </div>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 shrink-0 px-2 text-xs text-danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          void askToConfirm({
                            title: `Delete custom skill "${skill.name}"?`,
                            confirmLabel: "Delete",
                            danger: true,
                          }).then((confirmed) => {
                            if (confirmed) delSkillM.mutate(skill.id);
                          });
                        }}
                      >
                        Delete
                      </Button>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: AUTHOR VOICE PROFILER */}
      {activeTab === "voice" && (
        <div role="tabpanel" aria-label="Author Voice">
          <AuthorVoicePanel />
        </div>
      )}

      {/* Skill Detail Drawer */}
      <SkillDetailDrawer
        skillId={drawerSkillId}
        open={Boolean(drawerSkillId)}
        onClose={() => setDrawerSkillId(null)}
        onToggleEnabled={(id, nextEnabled) =>
          toggleSkillM.mutate({ skillId: id, enabled: nextEnabled })
        }
        togglingEnabled={togglingSkillId === drawerSkillId}
        initialMeta={drawerMeta}
      />

      {/* Memory Detail Drawer */}
      <MemoryDetailDrawer
        entry={drawerMemory}
        open={Boolean(drawerMemory)}
        onClose={() => setDrawerMemory(null)}
        formatCategory={formatCategoryLabel}
        formatFullDate={formatFullTimestamp}
        onSetStatus={(id, status) => patchMemM.mutate({ id, status })}
        onDelete={(id) => delMemM.mutate(id)}
        isBusy={patchMemM.isPending || delMemM.isPending}
      />
    </div>
  );
}

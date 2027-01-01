import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Compass,
  Copy,
  Cpu,
  FolderGit2,
  Grid2x2,
  HardDrive,
  Kanban,
  LayoutGrid,
  List,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { humanizeAutonomyMode, humanizeGate, humanizeStage, plural } from "@/lib/labels";
import { useDialog } from "@/lib/useDialog";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import {
  DEFAULT_ENABLED_FIELD_IDS,
  DomainPacksPicker,
} from "./DomainPacksPicker";
import { QuickFeedbackBar } from "@/features/feedback";
import { HowStudioWorksBanner } from "@/features/setup/components/HowStudioWorksBanner";
import { SpecimenObservatory } from "@/components/visuals/SpecimenObservatory";
import { LiveStatusBanner } from "./LiveStatusBanner";
import { useLiveStudioStatus } from "./useLiveStudioStatus";
import {
  filterAndSortProjects,
  formatRelativeTime,
  getLifecycleIndex,
  HOME_DASHBOARD_PRESETS,
  LIFECYCLE_BUCKETS,
  normalizeHomeDashboardConfig,
  PAGE_SIZE_OPTIONS,
  paginateItems,
  PHASE_FILTER_OPTIONS,
  QUICK_ACTIONS,
  resolveEffectiveHomeDashboard,
  SORT_OPTIONS,
  TIER_DESCRIPTIONS,
  VALID_PROJECTS_LAYOUTS,
  type HomeDashboardConfig,
  type HomeWidgetsPlacement,
  type ProjectSortKey,
  type ProjectsLayout,
} from "./projects/projectHelpers";
import {
  CompactTableView,
  FocusGridView,
  PhaseBoardView,
  SplitWorkbenchView,
  type SharedLayoutProps,
} from "./projects/ProjectsLayoutViews";
import { studioApi, type DomainPackInfo, type ProjectSummary } from "./studioApi";

const PROJECTS_LAYOUT_KEY = "ors.projects.layout";
const HOME_DASHBOARD_KEY = "ors.home.dashboard";

const LAYOUT_BUTTONS: ReadonlyArray<{
  id: ProjectsLayout;
  label: string;
  Icon: typeof LayoutGrid;
}> = [
  { id: "cards", label: "Classic Overview (Side Rail + Cards)", Icon: LayoutGrid },
  { id: "table", label: "Compact Table (Slim Bar + Table)", Icon: List },
  { id: "split", label: "Split Workbench (Slim Bar + Split)", Icon: Columns3 },
  { id: "board", label: "Phase Board (Minimal Bar + Kanban)", Icon: Kanban },
  { id: "grid", label: "Focus Grid (Side Rail + Grid)", Icon: Grid2x2 },
];

const PLACEMENT_OPTIONS: ReadonlyArray<{
  id: HomeWidgetsPlacement;
  label: string;
}> = [
  { id: "top", label: "Top Strip" },
  { id: "slim", label: "Slim Bar" },
  { id: "rail", label: "Side Rail" },
  { id: "hidden", label: "Hidden" },
];

function readSavedLayout(): ProjectsLayout {
  try {
    const raw = window.localStorage.getItem(PROJECTS_LAYOUT_KEY);
    if (raw && (VALID_PROJECTS_LAYOUTS as readonly string[]).includes(raw)) {
      return raw as ProjectsLayout;
    }
  } catch {
    /* ignore */
  }
  return "cards";
}

function readSavedHomeDashboard(fallbackLayout: ProjectsLayout): HomeDashboardConfig {
  try {
    const raw = window.localStorage.getItem(HOME_DASHBOARD_KEY);
    if (raw) {
      return normalizeHomeDashboardConfig(JSON.parse(raw), fallbackLayout);
    }
  } catch {
    /* ignore */
  }
  return { ...HOME_DASHBOARD_PRESETS[fallbackLayout], custom_override: false };
}

const FALLBACK_DOMAIN_PACKS: DomainPackInfo[] = [
  { id: "biomedical-engineering", label: "Biomedical Engineering & Clinical AI", short_label: "Biomedical", description: "" },
  { id: "mathematics", label: "Mathematics & Computational Theory", short_label: "Mathematics", description: "" },
  { id: "computer-science-ai", label: "Computer Science & AI/ML", short_label: "CS & AI/ML", description: "" },
  { id: "physics-and-engineering", label: "Physics & Applied Engineering", short_label: "Physics & Eng", description: "" },
];

export default function ProjectsPage() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [deliverable, setDeliverable] = useState("paper");
  const [domainPack, setDomainPack] = useState("auto");
  const [secondaryPacks, setSecondaryPacks] = useState<string[]>([]);
  const [autonomyMode, setAutonomyMode] = useState<"supervised" | "autopilot_to_submission">("supervised");
  const [showAllFieldsInCreate, setShowAllFieldsInCreate] = useState(false);
  const [onboardingSelection, setOnboardingSelection] = useState<string[] | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [phaseFilter, setPhaseFilter] = useState("");
  const [domainFilter, setDomainFilter] = useState("");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [sortKey, setSortKey] = useState<ProjectSortKey>("updated_desc");
  const [showArchived, setShowArchived] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia("(max-width: 639px)").matches;
  });
  const [layout, setLayout] = useState<ProjectsLayout>(readSavedLayout);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 639px)");
    const onChange = () => setIsMobileViewport(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const effectiveLayout: ProjectsLayout = isMobileViewport ? "cards" : layout;
  const [homeDashboard, setHomeDashboard] = useState<HomeDashboardConfig>(() =>
    readSavedHomeDashboard(readSavedLayout())
  );
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const customizeWrapRef = useRef<HTMLDivElement>(null);
  const customizeDialogRef = useDialog({
    open: customizeOpen,
    onClose: () => setCustomizeOpen(false),
    modal: false,
  });
  const userChoseLayoutRef = useRef(false);
  const userChangedDashboardRef = useRef(false);
  const layoutRef = useRef<ProjectsLayout>(layout);
  layoutRef.current = layout;
  const customOverrideRef = useRef<boolean>(homeDashboard.custom_override);
  customOverrideRef.current = homeDashboard.custom_override;
  const dashboardRef = useRef<HomeDashboardConfig>(homeDashboard);
  dashboardRef.current = homeDashboard;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(12);
  const [hoveredDomainPack, setHoveredDomainPack] = useState<string | null>(null);
  const { data: liveStatus } = useLiveStudioStatus(true);
  const isAgentRunning = liveStatus?.state === "running";

  useEffect(() => {
    if (!customizeOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (customizeWrapRef.current && !customizeWrapRef.current.contains(e.target as Node)) {
        setCustomizeOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [customizeOpen]);

  useEffect(() => {
    if (searchParams.get("create") === "1") {
      setShowCreate(true);
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("create");
          return next;
        },
        { replace: true }
      );
    }
  }, [searchParams, setSearchParams]);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteFilesToo, setDeleteFilesToo] = useState(false);
  const [showCreateMoreOptions, setShowCreateMoreOptions] = useState(false);
  const [openCardMenuId, setOpenCardMenuId] = useState<string | null>(null);
  useEffect(() => {
    if (!openCardMenuId) return;
    const onDocClick = () => setOpenCardMenuId(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenCardMenuId(null);
    };
    window.addEventListener("click", onDocClick);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", onDocClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [openCardMenuId]);
  const [dismissedGetStarted, setDismissedGetStarted] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("ors.get_started.dismissed") === "true";
    } catch {
      return false;
    }
  });

  const dismissGetStarted = () => {
    setDismissedGetStarted(true);
    try {
      window.localStorage.setItem("ors.get_started.dismissed", "true");
    } catch {
      /* ignore */
    }
  };

  const projectsQ = useQuery({
    queryKey: ["studio", "projects"],
    queryFn: () => studioApi.get<{ projects: ProjectSummary[] }>("/projects"),
  });

  const hostQ = useQuery({
    queryKey: ["studio", "host-resources"],
    queryFn: () =>
      studioApi.get<{
        studio_hostname?: string;
        scope_notice?: string;
        cpu_cores_logical: number;
        ram_free_gb: number;
        ram_total_gb: number;
        gpus: Array<{ name: string; vram_free_gb: number; vram_total_gb: number }>;
        disks: Array<{ path: string; free_gb: number; total_gb: number }>;
      }>("/hub/host-resources"),
    retry: 1,
  });
  const host = hostQ.data;

  const domainPacksQ = useQuery({
    queryKey: ["studio", "domain-packs"],
    queryFn: () =>
      studioApi.get<{
        domain_packs: DomainPackInfo[];
        enabled_domain_packs?: string[];
        fields_onboarding_completed?: boolean;
      }>("/domain-packs"),
  });

  const prefsQ = useQuery({
    queryKey: ["studio", "preferences"],
    queryFn: () =>
      studioApi.get<{
        preferences?: {
          enabled_domain_packs?: string[];
          fields_onboarding_completed?: boolean;
          projects_layout?: ProjectsLayout;
          home_dashboard?: Partial<HomeDashboardConfig>;
        };
      }>("/preferences"),
  });

  useEffect(() => {
    if (userChoseLayoutRef.current) return;
    const remoteLayout = prefsQ.data?.preferences?.projects_layout;
    if (
      remoteLayout &&
      (VALID_PROJECTS_LAYOUTS as readonly string[]).includes(remoteLayout)
    ) {
      setLayout(remoteLayout);
      try {
        window.localStorage.setItem(PROJECTS_LAYOUT_KEY, remoteLayout);
      } catch {
        /* ignore */
      }
    }
  }, [prefsQ.data?.preferences?.projects_layout]);

  useEffect(() => {
    if (userChangedDashboardRef.current) return;
    const remoteDashboard = prefsQ.data?.preferences?.home_dashboard;
    if (!remoteDashboard || typeof remoteDashboard !== "object") return;
    const remoteLayout = prefsQ.data?.preferences?.projects_layout;
    const fallbackLayout: ProjectsLayout =
      remoteLayout && (VALID_PROJECTS_LAYOUTS as readonly string[]).includes(remoteLayout)
        ? remoteLayout
        : layoutRef.current;
    const normalized = normalizeHomeDashboardConfig(remoteDashboard, fallbackLayout);
    dashboardRef.current = normalized;
    customOverrideRef.current = normalized.custom_override;
    setHomeDashboard(normalized);
    try {
      window.localStorage.setItem(HOME_DASHBOARD_KEY, JSON.stringify(normalized));
    } catch {
      /* ignore */
    }
  }, [prefsQ.data?.preferences?.home_dashboard, prefsQ.data?.preferences?.projects_layout]);

  const saveLayoutM = useMutation({
    mutationFn: (payload: {
      projects_layout?: ProjectsLayout;
      home_dashboard?: HomeDashboardConfig;
      _prevLayout: ProjectsLayout;
      _prevDashboard: HomeDashboardConfig;
    }) => {
      const body: {
        projects_layout?: ProjectsLayout;
        home_dashboard?: HomeDashboardConfig;
      } = {};
      if (payload.projects_layout !== undefined) body.projects_layout = payload.projects_layout;
      if (payload.home_dashboard !== undefined) body.home_dashboard = payload.home_dashboard;
      return studioApi.put<{
        preferences?: {
          enabled_domain_packs?: string[];
          fields_onboarding_completed?: boolean;
          projects_layout?: ProjectsLayout;
          home_dashboard?: HomeDashboardConfig;
        };
      }>("/preferences", body);
    },
    onSuccess: (res, vars) => {
      if (!res?.preferences) return;
      qc.setQueryData<{
        preferences?: {
          enabled_domain_packs?: string[];
          fields_onboarding_completed?: boolean;
          projects_layout?: ProjectsLayout;
          home_dashboard?: HomeDashboardConfig;
        };
      }>(["studio", "preferences"], (old) => ({
        ...old,
        preferences: {
          ...old?.preferences,
          ...(vars.projects_layout !== undefined
            ? { projects_layout: res.preferences?.projects_layout ?? vars.projects_layout }
            : {}),
          ...(vars.home_dashboard !== undefined
            ? { home_dashboard: res.preferences?.home_dashboard ?? vars.home_dashboard }
            : {}),
        },
      }));
    },
    onError: (err: Error, vars) => {
      pushToast(err.message, "destructive");
      if (vars.projects_layout !== undefined) {
        layoutRef.current = vars._prevLayout;
        setLayout(vars._prevLayout);
        try {
          window.localStorage.setItem(PROJECTS_LAYOUT_KEY, vars._prevLayout);
        } catch {
          /* ignore */
        }
      }
      if (vars.home_dashboard !== undefined) {
        dashboardRef.current = vars._prevDashboard;
        customOverrideRef.current = vars._prevDashboard.custom_override;
        setHomeDashboard(vars._prevDashboard);
        try {
          window.localStorage.setItem(HOME_DASHBOARD_KEY, JSON.stringify(vars._prevDashboard));
        } catch {
          /* ignore */
        }
      }
    },
  });

  const persistHomeDashboard = (next: HomeDashboardConfig) => {
    const prevDashboard = dashboardRef.current;
    const prevLayout = layoutRef.current;
    userChangedDashboardRef.current = true;
    dashboardRef.current = next;
    customOverrideRef.current = next.custom_override;
    setHomeDashboard(next);
    try {
      window.localStorage.setItem(HOME_DASHBOARD_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
    saveLayoutM.mutate({
      home_dashboard: next,
      _prevLayout: prevLayout,
      _prevDashboard: prevDashboard,
    });
  };

  const handleSelectLayout = (nextLayout: ProjectsLayout) => {
    const prevLayout = layoutRef.current;
    const prevDashboard = dashboardRef.current;
    userChoseLayoutRef.current = true;
    layoutRef.current = nextLayout;
    setLayout(nextLayout);
    try {
      window.localStorage.setItem(PROJECTS_LAYOUT_KEY, nextLayout);
    } catch {
      /* ignore */
    }
    if (!customOverrideRef.current) {
      const nextDashboard: HomeDashboardConfig = {
        ...HOME_DASHBOARD_PRESETS[nextLayout],
        custom_override: false,
      };
      userChangedDashboardRef.current = true;
      dashboardRef.current = nextDashboard;
      customOverrideRef.current = false;
      setHomeDashboard(nextDashboard);
      try {
        window.localStorage.setItem(HOME_DASHBOARD_KEY, JSON.stringify(nextDashboard));
      } catch {
        /* ignore */
      }
      saveLayoutM.mutate({
        projects_layout: nextLayout,
        home_dashboard: nextDashboard,
        _prevLayout: prevLayout,
        _prevDashboard: prevDashboard,
      });
      return;
    }
    saveLayoutM.mutate({
      projects_layout: nextLayout,
      _prevLayout: prevLayout,
      _prevDashboard: prevDashboard,
    });
  };

  const effectiveDashboard = useMemo(
    () => resolveEffectiveHomeDashboard(layout, homeDashboard),
    [layout, homeDashboard]
  );

  const saveFieldsM = useMutation({
    mutationFn: (ids: string[]) =>
      studioApi.put("/preferences", {
        enabled_domain_packs: ids,
        fields_onboarding_completed: true,
      }),
    onSuccess: () => {
      pushToast("Saved active research fields");
      setOnboardingSelection(null);
      void qc.invalidateQueries({ queryKey: ["studio", "domain-packs"] });
      void qc.invalidateQueries({ queryKey: ["studio", "preferences"] });
      void qc.invalidateQueries({ queryKey: ["studio", "skills"] });
      void qc.invalidateQueries({ queryKey: ["studio", "journals"] });
    },
    onError: (err: Error) => pushToast(err.message, "destructive"),
  });

  const allInstalledPacks = useMemo(() => {
    const remote = domainPacksQ.data?.domain_packs;
    return remote && remote.length > 0 ? remote : FALLBACK_DOMAIN_PACKS;
  }, [domainPacksQ.data?.domain_packs]);

  const enabledPackIds = useMemo(() => {
    const fromPrefs = prefsQ.data?.preferences?.enabled_domain_packs;
    const fromApi = domainPacksQ.data?.enabled_domain_packs;
    const list = fromPrefs ?? fromApi;
    if (Array.isArray(list)) return list;
    return allInstalledPacks.filter((p) => p.enabled !== false).map((p) => p.id);
  }, [prefsQ.data?.preferences?.enabled_domain_packs, domainPacksQ.data?.enabled_domain_packs, allInstalledPacks]);

  const needsFieldsOnboarding =
    allInstalledPacks.length > 0 &&
    prefsQ.data?.preferences?.fields_onboarding_completed === false;

  const activeOnboardingSelection = onboardingSelection ?? enabledPackIds;

  const availableDomainPacks = useMemo(() => {
    const enabledSet = new Set(enabledPackIds);
    const filtered = showAllFieldsInCreate
      ? allInstalledPacks
      : allInstalledPacks.filter((p) => enabledSet.size === 0 || enabledSet.has(p.id));
    const base = filtered.length > 0 ? filtered : allInstalledPacks;
    return [
      ...base,
      { id: "general", label: "General / Interdisciplinary Research", short_label: "General", description: "" },
    ];
  }, [allInstalledPacks, enabledPackIds, showAllFieldsInCreate]);

  const packShortLabel = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of allInstalledPacks) m.set(p.id, p.short_label || p.label);
    m.set("general", "General");
    return m;
  }, [allInstalledPacks]);

  const effectiveDomainPack = domainPack || "auto";

  const secondaryPackCandidates = useMemo(
    () =>
      availableDomainPacks.filter(
        (dp) => dp.id !== "general" && dp.id !== effectiveDomainPack
      ),
    [availableDomainPacks, effectiveDomainPack]
  );

  const toggleCreateSecondaryPack = (id: string) => {
    setSecondaryPacks((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const createM = useMutation({
    mutationFn: () =>
      studioApi.post<{ project: ProjectSummary }>("/projects", {
        name,
        description,
        deliverable_type: deliverable,
        domain_pack: effectiveDomainPack,
        autonomy_mode: autonomyMode,
        ...(secondaryPacks.length > 0
          ? { secondary_domain_packs: secondaryPacks.filter((id) => id !== effectiveDomainPack) }
          : {}),
      }),
    onSuccess: (data) => {
      pushToast(`Created project ${data.project.name}`);
      setName("");
      setDescription("");
      setDomainPack("auto");
      setSecondaryPacks([]);
      setAutonomyMode("supervised");
      setShowCreate(false);
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
    },
    onError: (err: Error) => pushToast(err.message, "destructive"),
  });

  const updateM = useMutation({
    mutationFn: ({
      slug,
      payload,
    }: {
      slug: string;
      payload: { name?: string; description?: string; workflow_status?: string };
    }) => studioApi.patch<{ project: ProjectSummary }>(`/projects/${encodeURIComponent(slug)}`, payload),
    onSuccess: (data) => {
      pushToast(`Updated ${data.project.name}`);
      setEditingId(null);
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    },
    onError: (err: Error) => pushToast(err.message, "destructive"),
  });

  const pinM = useMutation({
    mutationFn: ({ slug, pinned }: { slug: string; pinned: boolean }) =>
      studioApi.post<{ project: ProjectSummary }>(
        `/projects/${encodeURIComponent(slug)}/pin`,
        { pinned }
      ),
    onSuccess: (data) => {
      pushToast(data.project.pinned ? `Pinned ${data.project.name}` : `Unpinned ${data.project.name}`);
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    },
    onError: (err: Error) => pushToast(err.message, "destructive"),
  });

  const deleteM = useMutation({
    mutationFn: ({ slug, deleteFiles }: { slug: string; deleteFiles: boolean }) =>
      studioApi.del<{ deleted: string; files_deleted: boolean }>(
        `/projects/${encodeURIComponent(slug)}?delete_files=${deleteFiles ? "true" : "false"}`
      ),
    onSuccess: (res) => {
      pushToast(
        res.files_deleted
          ? "Deleted project and workspace files"
          : "Removed project from registry (disk files preserved)"
      );
      setConfirmDeleteId(null);
      setDeleteFilesToo(false);
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    },
    onError: (err: Error) => pushToast(err.message, "destructive"),
  });

  const projects = useMemo(() => projectsQ.data?.projects ?? [], [projectsQ.data?.projects]);

  const archivedCount = useMemo(
    () => projects.filter((p) => p.workflow_status === "archived").length,
    [projects]
  );

  const pinnedCount = useMemo(
    () => projects.filter((p) => p.pinned).length,
    [projects]
  );

  const filteredProjects = useMemo(
    () =>
      filterAndSortProjects(projects, {
        searchQuery,
        phaseFilter,
        domainFilter,
        pinnedOnly,
        showArchived,
        sortKey,
      }),
    [projects, searchQuery, phaseFilter, domainFilter, pinnedOnly, showArchived, sortKey]
  );

  useEffect(() => {
    setPage(1);
  }, [searchQuery, phaseFilter, domainFilter, pinnedOnly, showArchived, sortKey, pageSize]);

  const { pageItems, totalPages, safePage, startIdx, endIdx } = useMemo(
    () => paginateItems(filteredProjects, page, pageSize),
    [filteredProjects, page, pageSize]
  );

  useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);

  const showHostWidget = Boolean(effectiveDashboard.show_host_budget && host);
  const showStatusWidget = effectiveDashboard.show_waiting || effectiveDashboard.show_activity;
  const hasAnyRailWidget = showHostWidget || showStatusWidget;
  const isRailMode = effectiveDashboard.widgets_placement === "rail" && hasAnyRailWidget;

  const sharedLayoutProps: SharedLayoutProps = {
    projects: effectiveLayout === "board" ? filteredProjects : pageItems,
    packShortLabel,
    hasRail: isRailMode,
    onTogglePin: (proj) => pinM.mutate({ slug: proj.slug, pinned: !proj.pinned }),
    onToggleArchive: (proj) =>
      updateM.mutate({
        slug: proj.slug,
        payload: { workflow_status: proj.workflow_status === "archived" ? "active" : "archived" },
      }),
    onUpdateProject: (slug, payload) => updateM.mutate({ slug, payload }),
    onDeleteProject: (slug, deleteFiles) => deleteM.mutate({ slug, deleteFiles }),
    isUpdating: updateM.isPending,
    isDeleting: deleteM.isPending,
    isPinning: pinM.isPending,
  };

  const fullHostBar = host ? (
    <div
      data-testid="host-resources-bar"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-2.5 text-xs text-muted-foreground"
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 tabular-nums">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <Cpu className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          {host.cpu_cores_logical} CPU · {host.ram_free_gb}/{host.ram_total_gb} GB RAM free
        </span>
        {host.gpus.length > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <span className="font-medium text-foreground">GPU:</span>
            {host.gpus[0].name} ({host.gpus[0].vram_free_gb}/{host.gpus[0].vram_total_gb} GB free)
          </span>
        )}
        {host.disks[0] && (
          <span className="inline-flex items-center gap-1.5">
            <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
            {host.disks[0].free_gb} GB free disk
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">
              {host.disks[0].path}
            </code>
          </span>
        )}
      </div>
      <div className="inline-flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span>Studio host budget</span>
        {host.studio_hostname && (
          <code className="max-w-[180px] truncate rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground/80">
            {host.studio_hostname}
          </code>
        )}
        <InfoTooltip
          title="Studio Host Resources & Preflight Budget"
          side="left"
          content="Live CPU, RAM, GPU VRAM, and disk stats for the OpenResearchStudio HOST machine (checked by `studio__check_preflight_budget` before Studio host-side tools like `studio__run_project_job`, downloads, and compilation). Remote agents running compute locally should check their own machine's hardware."
        />
      </div>
    </div>
  ) : null;

  const slimHostSummary = host ? (
    <div
      data-testid="host-resources-bar"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums"
    >
      <span className="inline-flex items-center gap-1 font-medium text-foreground">
        <Cpu className="h-3 w-3 text-primary" aria-hidden="true" />
        {host.cpu_cores_logical}C · {host.ram_free_gb}/{host.ram_total_gb}G
      </span>
      {host.gpus.length > 0 && (
        <span className="hidden truncate lg:inline">
          GPU {host.gpus[0].vram_free_gb}/{host.gpus[0].vram_total_gb}G
        </span>
      )}
      {host.disks[0] && (
        <span className="hidden items-center gap-1 2xl:inline-flex">
          <HardDrive className="h-3 w-3" aria-hidden="true" />
          {host.disks[0].free_gb}G
        </span>
      )}
    </div>
  ) : null;

  const railHostCard = host ? (
    <div
      data-testid="host-resources-bar"
      className="space-y-2 rounded-xl border border-border bg-card p-3.5 text-xs text-muted-foreground"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-semibold uppercase tracking-wider text-muted-foreground">
          Studio Host Budget
        </span>
        <InfoTooltip
          title="Studio Host Resources & Preflight Budget"
          side="left"
          content="Measures the OpenResearchStudio HOST machine only (for Studio host-side tools like `studio__run_project_job`, downloads, and compilation). Remote agents running compute locally use their own hardware."
        />
      </div>
      {host.studio_hostname && (
        <div className="truncate font-mono text-[11px] text-muted-foreground">
          Host: {host.studio_hostname}
        </div>
      )}
      <div className="space-y-1 tabular-nums">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <Cpu className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          {host.cpu_cores_logical} CPU · {host.ram_free_gb}/{host.ram_total_gb} GB RAM free
        </div>
        {host.gpus.length > 0 && (
          <div className="truncate">
            <span className="font-medium text-foreground">GPU:</span> {host.gpus[0].name} (
            {host.gpus[0].vram_free_gb}/{host.gpus[0].vram_total_gb} GB)
          </div>
        )}
        {host.disks[0] && (
          <div className="flex items-center gap-1.5">
            <HardDrive className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {host.disks[0].free_gb} GB free on{" "}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
                {host.disks[0].path}
              </code>
            </span>
          </div>
        )}
      </div>
    </div>
  ) : null;

  const updateDashboardField = (patch: Partial<HomeDashboardConfig>) => {
    persistHomeDashboard({
      ...effectiveDashboard,
      ...patch,
      custom_override: true,
    });
  };

  const renderCustomizeControl = (align: "left" | "right" = "right") => (
    <div ref={customizeWrapRef} className="relative">
      <Button
        type="button"
        variant={customizeOpen ? "secondary" : "outline"}
        size="sm"
        data-testid="customize-home-btn"
        aria-expanded={customizeOpen}
        aria-haspopup="dialog"
        aria-label={
          homeDashboard.custom_override
            ? "Customize home dashboard (custom layout active)"
            : "Customize home dashboard"
        }
        onClick={() => setCustomizeOpen((v) => !v)}
        className="h-8 gap-1.5 px-2.5 text-xs"
      >
        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="hidden sm:inline">Customize</span>
        {homeDashboard.custom_override && (
          <>
            <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
            <span className="sr-only">(custom)</span>
          </>
        )}
      </Button>

      {customizeOpen && (
        <div
          ref={customizeDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-label="Customize home dashboard"
          data-testid="customize-home-popover"
          className={cn(
            "absolute top-full z-50 mt-1.5 max-h-[calc(100vh-6rem)] w-72 overflow-y-auto rounded-xl border border-border bg-card p-3.5 text-xs shadow-xl focus:outline-none",
            align === "left" ? "left-0 sm:left-auto sm:right-0" : "right-0"
          )}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="font-semibold text-foreground">Home Dashboard</span>
            <button
              type="button"
              aria-label="Close customize menu"
              onClick={() => setCustomizeOpen(false)}
              className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                Widget Placement
              </div>
              <div
                role="group"
                aria-label="Widget placement"
                className="grid grid-cols-2 gap-1 rounded-md border border-border bg-muted/40 p-0.5"
              >
                {PLACEMENT_OPTIONS.map(({ id, label }) => {
                  const active = effectiveDashboard.widgets_placement === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`widget-placement-${id}`}
                      aria-pressed={active}
                      onClick={() => updateDashboardField({ widgets_placement: id })}
                      className={cn(
                        "rounded px-2 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        active
                          ? "bg-background text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5 border-t border-border pt-2.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                Visible Sections
              </div>
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1 py-1 hover:bg-muted/50">
                <span className="text-foreground">Waiting for you</span>
                <input
                  type="checkbox"
                  data-testid="toggle-widget-waiting"
                  checked={effectiveDashboard.show_waiting}
                  onChange={(e) => updateDashboardField({ show_waiting: e.target.checked })}
                  className="h-3.5 w-3.5 accent-primary"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1 py-1 hover:bg-muted/50">
                <span className="text-foreground">Recent MCP Activity</span>
                <input
                  type="checkbox"
                  data-testid="toggle-widget-activity"
                  checked={effectiveDashboard.show_activity}
                  onChange={(e) => updateDashboardField({ show_activity: e.target.checked })}
                  className="h-3.5 w-3.5 accent-primary"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1 py-1 hover:bg-muted/50">
                <span className="text-foreground">Host Budget</span>
                <input
                  type="checkbox"
                  data-testid="toggle-widget-host"
                  checked={effectiveDashboard.show_host_budget}
                  onChange={(e) => updateDashboardField({ show_host_budget: e.target.checked })}
                  className="h-3.5 w-3.5 accent-primary"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1 py-1 hover:bg-muted/50">
                <span className="text-foreground">Compact Page Header</span>
                <input
                  type="checkbox"
                  data-testid="toggle-widget-compact-header"
                  checked={effectiveDashboard.compact_header}
                  onChange={(e) => updateDashboardField({ compact_header: e.target.checked })}
                  className="h-3.5 w-3.5 accent-primary"
                />
              </label>
            </div>

            <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="preset-projects-only-btn"
                className="h-7 w-full justify-center text-xs"
                onClick={() =>
                  persistHomeDashboard({
                    widgets_placement: "hidden",
                    show_waiting: false,
                    show_activity: false,
                    show_host_budget: false,
                    compact_header: true,
                    custom_override: true,
                  })
                }
              >
                Projects Only (Hide Widgets)
              </Button>
              <button
                type="button"
                data-testid="reset-home-dashboard-btn"
                onClick={() =>
                  persistHomeDashboard({
                    ...HOME_DASHBOARD_PRESETS[layout],
                    custom_override: false,
                  })
                }
                className="py-1 text-center text-[11px] font-medium text-primary hover:underline"
              >
                Reset to layout defaults
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  const activeFilterCount =
    (phaseFilter ? 1 : 0) +
    (domainFilter ? 1 : 0) +
    (pinnedOnly ? 1 : 0) +
    (showArchived ? 1 : 0) +
    (sortKey !== "updated_desc" ? 1 : 0);

  const projectsToolbar = projects.length > 0 ? (
        <div className="space-y-2 sm:space-y-0">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[160px] flex-1 sm:max-w-xs">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter projects..."
                aria-label="Filter projects"
                className="h-8 pl-8 pr-7 text-xs"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear project search"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <Button
              type="button"
              size="sm"
              variant={mobileFiltersOpen || activeFilterCount > 0 ? "secondary" : "outline"}
              className="h-8 shrink-0 gap-1.5 px-2.5 text-xs sm:hidden"
              aria-expanded={mobileFiltersOpen}
              data-testid="projects-mobile-filters-toggle"
              onClick={() => setMobileFiltersOpen((v) => !v)}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}</span>
            </Button>

            <div
              className={cn(
                "w-full flex-wrap items-center gap-2 sm:contents",
                mobileFiltersOpen ? "flex pt-0.5" : "hidden"
              )}
            >
              <select
                aria-label="Sort projects"
                data-testid="projects-sort-select"
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value as ProjectSortKey)}
                className="h-8 flex-1 rounded-md border border-input bg-background px-2 text-xs sm:flex-initial focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    Sort: {opt.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter projects by phase"
                value={phaseFilter}
                onChange={(e) => setPhaseFilter(e.target.value)}
                className="h-8 flex-1 rounded-md border border-input bg-background px-2 text-xs sm:flex-initial focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {PHASE_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter projects by field"
                data-testid="projects-domain-filter"
                value={domainFilter}
                onChange={(e) => setDomainFilter(e.target.value)}
                className="h-8 flex-1 rounded-md border border-input bg-background px-2 text-xs sm:flex-initial focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="">All fields</option>
                {allInstalledPacks.map((dp) => (
                  <option key={dp.id} value={dp.id}>
                    {dp.short_label || dp.label}
                  </option>
                ))}
                <option value="general">General</option>
              </select>
              <Button
                type="button"
                size="sm"
                variant={pinnedOnly ? "secondary" : "outline"}
                className="h-8 gap-1 px-2.5 text-xs"
                data-testid="projects-pinned-only-btn"
                aria-pressed={pinnedOnly}
                onClick={() => setPinnedOnly((v) => !v)}
              >
                <Pin className={cn("h-3 w-3", pinnedOnly && "fill-primary/25 text-primary")} />
                <span>Pinned{pinnedCount > 0 ? ` (${pinnedCount})` : ""}</span>
              </Button>
              {archivedCount > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant={showArchived ? "secondary" : "outline"}
                  className="h-8 text-xs"
                  onClick={() => setShowArchived((v) => !v)}
                >
                  <Archive className="h-3.5 w-3.5" />
                  {showArchived ? "Hide archived" : `Archived (${archivedCount})`}
                </Button>
              )}
            </div>

            <div className="ml-auto hidden items-center gap-2 sm:flex">
              <span className="text-xs text-muted-foreground tabular-nums">
                {filteredProjects.length}/{projects.length}
              </span>
              <div
                role="group"
                aria-label="Projects layout"
                className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5"
              >
                {LAYOUT_BUTTONS.map(({ id, label, Icon }) => {
                  const active = layout === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`layout-btn-${id}`}
                      title={label}
                      aria-label={label}
                      aria-pressed={active}
                      onClick={() => handleSelectLayout(id)}
                      className={cn(
                        "inline-flex h-6 w-7 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        active
                          ? "bg-background text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
              {renderCustomizeControl()}
            </div>
          </div>
        </div>
  ) : null;

  return (
    <div className={effectiveDashboard.compact_header ? "space-y-3" : "space-y-6"}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h1 className={cn("font-semibold tracking-tight", effectiveDashboard.compact_header ? "text-xl" : "text-2xl")}>
              Research Projects
            </h1>
            <InfoTooltip
              title="Workspace Scaffold"
              content="Each project initializes a 12-folder git workspace (data, analysis, figures, manuscript, submission, logs) with Gate 1–5 controls and an auto-synced AGENTS.md / CLAUDE.md contract."
            />
          </div>
          {!effectiveDashboard.compact_header && (
            <p className="max-w-2xl text-sm text-muted-foreground">
              Local-first, MCP-controlled research workspaces. Drive them from Claude Code, Codex, Cursor, OpenCode, or Antigravity with zero embedded chatbot.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {projects.length === 0 && renderCustomizeControl("left")}
          <AgentPromptButton
            prompt={agentPrompts.createProject()}
            label="Ask Agent to Create"
            size={isMobileViewport ? "sm" : undefined}
            testId="ask-agent-create-project"
          />
          <Button
            size={effectiveDashboard.compact_header || isMobileViewport ? "sm" : "default"}
            onClick={() => setShowCreate((v) => !v)}
            data-testid="new-project-btn"
          >
            <Plus className="h-4 w-4" />
            New Project
          </Button>
        </div>
      </div>

      {effectiveDashboard.widgets_placement === "top" && (
        <>
          {showHostWidget && fullHostBar}
          {showStatusWidget && (
            <LiveStatusBanner
              variant="full"
              showWaiting={effectiveDashboard.show_waiting}
              showActivity={effectiveDashboard.show_activity}
            />
          )}
        </>
      )}

      {effectiveDashboard.widgets_placement === "slim" && (showStatusWidget || showHostWidget) && (
        <LiveStatusBanner
          variant="slim"
          showWaiting={effectiveDashboard.show_waiting}
          showActivity={effectiveDashboard.show_activity}
          hostSummary={showHostWidget ? slimHostSummary : undefined}
        />
      )}

      {effectiveDashboard.widgets_placement === "hidden" && showHostWidget && fullHostBar}

      {(!effectiveDashboard.compact_header || projects.length === 0) && (
        <HowStudioWorksBanner variant="compact" hasProjects={projects.length > 0} />
      )}

      {needsFieldsOnboarding && projects.length > 0 && !dismissedGetStarted ? (
        <div
          data-testid="fields-onboarding-card"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/35 bg-primary/[0.04] px-4 py-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Compass className="h-4 w-4 text-primary" aria-hidden="true" />
            <span className="font-medium text-foreground">
              Choose your active scientific fields ({allInstalledPacks.length} packs available)
            </span>
            <Link to="/setup" className="font-medium text-primary hover:underline">
              Open Setup Wizard →
            </Link>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              disabled={saveFieldsM.isPending}
              onClick={() => saveFieldsM.mutate([...DEFAULT_ENABLED_FIELD_IDS])}
              data-testid="keep-default-fields-btn"
            >
              Use Defaults
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label="Dismiss fields banner"
              onClick={dismissGetStarted}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      ) : needsFieldsOnboarding && projects.length === 0 ? (
        <Card className="border-primary/40" data-testid="fields-onboarding-card">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">
                  Welcome — Choose Your Active Research Fields
                </CardTitle>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  OpenResearchStudio includes {allInstalledPacks.length} scientific field packs plus always-on General Research. Pick the fields you want activated initially (you can change them anytime in Settings → Studio Defaults).
                </p>
              </div>
              <div className="flex items-center gap-3">
                <Link
                  to="/setup"
                  className="text-xs font-medium text-primary hover:underline"
                >
                  Open Setup Wizard
                </Link>
                <Link
                  to="/settings?tab=defaults"
                  className="text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
                >
                  Open Settings
                </Link>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <DomainPacksPicker
              packs={allInstalledPacks}
              selected={activeOnboardingSelection}
              onChange={setOnboardingSelection}
              disabled={saveFieldsM.isPending}
            />
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saveFieldsM.isPending}
                onClick={() => saveFieldsM.mutate([...DEFAULT_ENABLED_FIELD_IDS])}
                data-testid="keep-default-fields-btn"
              >
                Keep Default (BME, Math, CS + General)
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={saveFieldsM.isPending}
                onClick={() => saveFieldsM.mutate(activeOnboardingSelection)}
                data-testid="save-onboarding-fields-btn"
              >
                {saveFieldsM.isPending ? "Saving..." : "Save Active Fields"}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {!needsFieldsOnboarding &&
        !dismissedGetStarted &&
        !projectsQ.isLoading &&
        projects.length === 0 && (
          <Card className="border-primary/30 bg-primary/[0.03]" data-testid="get-started-strip">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
              <div className="flex items-center gap-2">
                <Compass className="h-4 w-4 text-primary" aria-hidden="true" />
                <CardTitle className="text-sm font-semibold">
                  Get Started with OpenResearchStudio
                </CardTitle>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                aria-label="Dismiss get started guide"
                onClick={dismissGetStarted}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div className="space-y-1.5 rounded-lg border border-border bg-card p-3">
                <div className="text-xs font-semibold">1. Check Fields &amp; Tools</div>
                <p className="text-xs text-muted-foreground">
                  Pick your active scientific fields and verify optional PDF/Word/LaTeX tools.
                </p>
                <Link
                  to="/setup"
                  className="inline-flex text-xs font-medium text-primary hover:underline"
                >
                  Open Setup Wizard →
                </Link>
              </div>
              <div className="space-y-1.5 rounded-lg border border-border bg-card p-3">
                <div className="text-xs font-semibold">2. Connect Your AI Agent</div>
                <p className="text-xs text-muted-foreground">
                  Run <code className="rounded bg-muted px-1 font-mono text-xs">ors setup-agent claude-code --verify</code> or copy a prompt.
                </p>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      copyToClipboard("ors setup-agent claude-code --verify", {
                        label: "setup-agent command",
                      })
                    }
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  >
                    <Copy className="h-3 w-3" />
                    Copy CLI
                  </button>
                  <Link
                    to="/snippets"
                    className="inline-flex text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
                  >
                    All Harnesses →
                  </Link>
                </div>
              </div>
              <div className="space-y-1.5 rounded-lg border border-border bg-card p-3">
                <div className="text-xs font-semibold">3. Start Your First Study</div>
                <p className="text-xs text-muted-foreground">
                  Create a 12-folder git workspace with Gate 1–5 controls and synced agent rules.
                </p>
                <button
                  type="button"
                  onClick={() => setShowCreate(true)}
                  className="inline-flex text-xs font-medium text-primary hover:underline"
                >
                  Create Project →
                </button>
              </div>
            </CardContent>
          </Card>
        )}

      {showCreate && (
        <Card className="border-primary/40">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-4">
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">Create Research Project</CardTitle>
              <InfoTooltip
                title="Workspace Scaffold"
                content="Creates a 12-folder git workspace plus an auto-synced AGENTS.md and CLAUDE.md contract documenting active datasets, privacy tiers, and Gate 1–5 rules."
              />
            </div>
            <AgentPromptButton
              prompt={agentPrompts.createProject()}
              label="Ask Agent to Create"
              size="xs"
              variant="secondary"
              testId="ask-agent-create-project-form"
            />
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="project-name-input" className="block text-xs font-medium text-foreground">
                  Project Name
                </label>
                <Input
                  id="project-name-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Optimal Permutation Bounds"
                  data-testid="project-name-input"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <label htmlFor="domain-pack-select" className="block text-xs font-medium text-foreground">
                    Subject / Domain Pack
                  </label>
                  <InfoTooltip
                    title="Subject Domain Pack"
                    content="Selects domain-specific MCP skill recommendations, venue/journal starter packs, and reporting checklists. You can switch this anytime in Pipeline & Gates."
                  />
                </div>
                <select
                  id="domain-pack-select"
                  data-testid="domain-pack-select"
                  value={effectiveDomainPack}
                  onChange={(e) => {
                    const next = e.target.value;
                    setDomainPack(next);
                    setSecondaryPacks((prev) => prev.filter((id) => id !== next));
                  }}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <option value="auto">
                    Auto-detect from title &amp; brief (Recommended)
                  </option>
                  {availableDomainPacks.map((dp) => (
                    <option key={dp.id} value={dp.id}>
                      {dp.label}
                    </option>
                  ))}
                </select>
                {allInstalledPacks.length > availableDomainPacks.length - 1 && (
                  <button
                    type="button"
                    onClick={() => setShowAllFieldsInCreate((v) => !v)}
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    {showAllFieldsInCreate
                      ? "Show only active fields"
                      : `Show all ${allInstalledPacks.length} installed fields`}
                  </button>
                )}
              </div>
            </div>
            <button
              type="button"
              aria-expanded={showCreateMoreOptions}
              onClick={() => setShowCreateMoreOptions((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {showCreateMoreOptions ? (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{showCreateMoreOptions ? "Hide more options" : "More options (brief, deliverable, secondary subjects, autonomy)"}</span>
            </button>
            {showCreateMoreOptions && (
              <div className="space-y-4 rounded-lg border border-border bg-muted/20 p-3.5">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="deliverable-type-select" className="block text-xs font-medium text-foreground">
                      Deliverable Type
                    </label>
                    <InfoTooltip
                      title="Deliverable Type"
                      content="Research Paper is active in v1 with full journal matching, reporting checklists, and submission auditors. Thesis, Grant Proposal, and IRB Protocol schemas are pre-wired and ready for future packs."
                    />
                  </div>
                  <select
                    id="deliverable-type-select"
                    value={deliverable}
                    onChange={(e) => setDeliverable(e.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="paper">Research Paper (v1 active)</option>
                    <option value="thesis">Thesis (schema-ready)</option>
                    <option value="grant">Grant Proposal (schema-ready)</option>
                    <option value="irb_protocol">IRB Protocol (schema-ready)</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="project-desc-input" className="block text-xs font-medium text-foreground">
                    Short Brief
                  </label>
                  <Input
                    id="project-desc-input"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Objective, modality, target cohort, or constraints..."
                    data-testid="project-desc-input"
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-medium text-foreground">
                      Secondary Subjects (optional, interdisciplinary)
                    </span>
                    <InfoTooltip
                      title="Multi-Subject Blending"
                      content="Leave blank when using Auto-detect to automatically blend secondary fields detected from your title and brief, or pick specific packs to blend skills, journals, and checklists together."
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {secondaryPackCandidates.map((dp) => {
                      const selected = secondaryPacks.includes(dp.id);
                      return (
                        <button
                          key={dp.id}
                          type="button"
                          data-testid={`create-secondary-pack-${dp.id}`}
                          aria-pressed={selected}
                          onClick={() => toggleCreateSecondaryPack(dp.id)}
                          className={cn(
                            "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            selected
                              ? "border-primary bg-primary/15 text-primary"
                              : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                          )}
                        >
                          {selected ? "✓ " : "+ "}
                          {dp.short_label || dp.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="autonomy-mode-select" className="block text-xs font-medium text-foreground">
                    Gate Autonomy Policy
                  </label>
                  <select
                    id="autonomy-mode-select"
                    value={autonomyMode}
                    onChange={(e) => setAutonomyMode(e.target.value as "supervised" | "autopilot_to_submission")}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="supervised">Supervised — Human signs every gate G1–G5 (Default)</option>
                    <option value="autopilot_to_submission">Autopilot to Gate 5 — Auto-verify G1–G4 sequentially; pause at G5</option>
                  </select>
                  <p className="text-xs text-muted-foreground">
                    Gate 5 (Pre-Submission Sign-Off), PHI blocks, retracted citations, locked preregistration, and human tasks are always non-delegable.
                  </p>
                </div>
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button variant="outline" onClick={() => setShowCreate(false)}>
                Cancel
              </Button>
              <Button
                disabled={!name.trim() || createM.isPending}
                onClick={() => createM.mutate()}
                data-testid="create-project-submit"
              >
                {createM.isPending ? "Creating..." : "Create Workspace"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <div
        data-testid={isRailMode ? "home-rail-layout" : undefined}
        className={cn(
          isRailMode && "grid grid-cols-1 items-stretch gap-4 xl:grid-cols-[minmax(0,1fr)_320px]"
        )}
      >
        <div className={cn("min-w-0", effectiveDashboard.compact_header ? "space-y-3" : "space-y-4")}>
          {projectsToolbar}

      {projectsQ.isPending ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2" aria-busy="true">
          {Array.from({ length: 2 }).map((_, idx) => (
            <Card key={idx}>
              <CardHeader className="pb-3">
                <Skeleton className="h-5 w-48" />
                <Skeleton className="h-3.5 w-32" />
              </CardHeader>
              <CardContent className="space-y-4">
                <Skeleton className="h-4 w-full" />
                <div className="flex gap-2">
                  <Skeleton className="h-5 w-20 rounded-full" />
                  <Skeleton className="h-5 w-24 rounded-full" />
                </div>
                <Skeleton className="h-9 w-full" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : projectsQ.isError ? (
        <Card className="border-destructive/40">
          <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-center">
            <AlertCircle className="h-8 w-8 text-destructive" aria-hidden="true" />
            <div className="space-y-1">
              <h2 className="text-sm font-semibold">Unable to load projects</h2>
              <p className="max-w-md text-xs text-muted-foreground">
                {projectsQ.error instanceof Error
                  ? projectsQ.error.message
                  : "Verify the OpenResearchStudio backend is running and retry."}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void projectsQ.refetch()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : projects.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center justify-center py-16 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-border bg-muted/50 text-muted-foreground">
              <FolderGit2 className="h-6 w-6" aria-hidden="true" />
            </div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-base font-semibold">No research projects yet</h2>
              <InfoTooltip
                title="Workspace Scaffold"
                content="Initializing a project scaffolds a 12-folder git workspace, Human-vs-AI task matrix, Gate 1–5 sign-offs, and auto-synced AGENTS.md / CLAUDE.md contracts."
              />
            </div>
            <p className="mt-1.5 max-w-md text-sm text-muted-foreground">
              Create your first project to scaffold the 12-folder git workspace, Human-vs-AI matrix, Gate 1–5 controls, and auto-synced AGENTS.md contract.
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <Button onClick={() => setShowCreate(true)}>
                <Plus className="h-4 w-4" /> Create First Project
              </Button>
              <AgentPromptButton
                prompt={agentPrompts.createProject()}
                label="Ask Agent to Create"
                testId="ask-agent-create-project-empty"
              />
            </div>
          </CardContent>
        </Card>
      ) : filteredProjects.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <p className="text-sm font-medium">No matching projects</p>
            <p className="text-xs text-muted-foreground">
              Adjust your search text or phase filter to view other studies.
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSearchQuery("");
                setPhaseFilter("");
                setDomainFilter("");
                setPinnedOnly(false);
                setShowArchived(true);
              }}
            >
              Reset filters
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {effectiveLayout === "table" ? (
            <CompactTableView {...sharedLayoutProps} />
          ) : effectiveLayout === "split" ? (
            <SplitWorkbenchView {...sharedLayoutProps} />
          ) : effectiveLayout === "board" ? (
            <PhaseBoardView {...sharedLayoutProps} />
          ) : effectiveLayout === "grid" ? (
            <FocusGridView {...sharedLayoutProps} />
          ) : (
            <div
              data-testid="projects-layout-cards"
              className={cn(
                "grid grid-cols-1",
                isRailMode ? "gap-4 md:grid-cols-2 lg:grid-cols-1 min-[1360px]:grid-cols-2" : "gap-5 md:grid-cols-2"
              )}
            >
              {pageItems.map((p) => {
                const activeStageIdx = getLifecycleIndex(p.current_phase);
                const detectedStageIdx = p.phase_drift?.out_of_sync
                  ? Math.max(activeStageIdx, getLifecycleIndex(p.phase_drift.detected_stage))
                  : activeStageIdx;
                const isArchived = p.workflow_status === "archived";
                const isEditing = editingId === p.id;
                const isConfirmDelete = confirmDeleteId === p.id;

                return (
                  <Card
                    key={p.id}
                    onMouseEnter={() => setHoveredDomainPack(p.domain_pack ?? "general")}
                    onMouseLeave={() => setHoveredDomainPack(null)}
                    className={cn(
                      "flex flex-col justify-between transition-colors hover:border-primary/50",
                      p.pinned && "border-primary/45 bg-primary/[0.015]",
                      isArchived && "bg-muted/35"
                    )}
                  >
                    <CardHeader className="pb-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <CardTitle className="truncate text-base leading-snug">
                            <Link
                              to={`/projects/${encodeURIComponent(p.slug)}/files`}
                              className="transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                            >
                              {p.name}
                            </Link>
                          </CardTitle>
                          <div className="mt-1 flex flex-wrap items-center gap-2">
                            <p className="font-mono text-xs text-muted-foreground">{p.slug}</p>
                            {p.domain_pack && (
                              <Tag data-testid={`project-domain-badge-${p.slug}`}>
                                {packShortLabel.get(p.domain_pack) ?? p.domain_pack.replace(/-/g, " ")}
                              </Tag>
                            )}
                            {(p.secondary_domain_packs ?? []).map((sp) => (
                              <Tag key={sp} data-testid={`project-secondary-badge-${p.slug}-${sp}`}>
                                + {packShortLabel.get(sp) ?? sp.replace(/-/g, " ")}
                              </Tag>
                            ))}
                            {isArchived && (
                              <Tag>
                                archived
                              </Tag>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Tag className="font-medium text-foreground">{humanizeStage(p.current_phase)}</Tag>
                          <button
                            type="button"
                            data-testid={`pin-project-${p.slug}`}
                            aria-label={p.pinned ? `Unpin ${p.name}` : `Pin ${p.name}`}
                            aria-pressed={Boolean(p.pinned)}
                            title={p.pinned ? "Unpin project" : "Pin project to top & header tabs"}
                            disabled={pinM.isPending}
                            onClick={() => pinM.mutate({ slug: p.slug, pinned: !p.pinned })}
                            className={cn(
                              "rounded p-1 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              p.pinned ? "text-primary" : "text-muted-foreground hover:text-foreground"
                            )}
                          >
                            <Pin className={cn("h-3.5 w-3.5", p.pinned && "fill-primary/25")} aria-hidden="true" />
                          </button>
                          <div className="relative">
                            <button
                              type="button"
                              aria-label={`More actions for ${p.name}`}
                              aria-haspopup="menu"
                              aria-expanded={openCardMenuId === p.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenCardMenuId((cur) => (cur === p.id ? null : p.id));
                              }}
                              className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            {openCardMenuId === p.id && (
                              <div
                                role="menu"
                                aria-label={`Actions for ${p.name}`}
                                onClick={(e) => e.stopPropagation()}
                                className="absolute right-0 top-7 z-30 w-36 rounded-md border border-border bg-popover p-1 shadow-lg text-xs"
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  aria-label={`Edit ${p.name}`}
                                  onClick={() => {
                                    setOpenCardMenuId(null);
                                    if (isEditing) {
                                      setEditingId(null);
                                    } else {
                                      setConfirmDeleteId(null);
                                      setEditingId(p.id);
                                      setEditName(p.name);
                                      setEditDesc(p.description ?? "");
                                    }
                                  }}
                                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-popover-foreground hover:bg-accent"
                                >
                                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  aria-label={isArchived ? `Restore ${p.name}` : `Archive ${p.name}`}
                                  disabled={updateM.isPending}
                                  onClick={() => {
                                    setOpenCardMenuId(null);
                                    updateM.mutate({
                                      slug: p.slug,
                                      payload: { workflow_status: isArchived ? "active" : "archived" },
                                    });
                                  }}
                                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-popover-foreground hover:bg-accent"
                                >
                                  {isArchived ? (
                                    <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
                                  ) : (
                                    <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                                  )}
                                  {isArchived ? "Restore" : "Archive"}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  aria-label={`Delete ${p.name}`}
                                  onClick={() => {
                                    setOpenCardMenuId(null);
                                    setEditingId(null);
                                    setDeleteFilesToo(false);
                                    setConfirmDeleteId(isConfirmDelete ? null : p.id);
                                  }}
                                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-danger hover:bg-danger-fill/10"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  Delete
                                </button>
                              </div>
                            )}
                          </div>
                    </div>
                  </div>
                  {!isEditing && p.description && (
                    <p className="mt-2.5 line-clamp-2 max-w-[65ch] text-sm leading-relaxed text-muted-foreground">
                      {p.description}
                    </p>
                  )}
                </CardHeader>

                <CardContent className="space-y-4 pt-0">
                  {isEditing && (
                    <form
                      className="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!editName.trim()) return;
                        updateM.mutate({
                          slug: p.slug,
                          payload: { name: editName.trim(), description: editDesc.trim() },
                        });
                      }}
                    >
                      <div className="space-y-1">
                        <label
                          htmlFor={`edit-name-${p.id}`}
                          className="block text-xs font-medium text-foreground"
                        >
                          Project Name
                        </label>
                        <Input
                          id={`edit-name-${p.id}`}
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor={`edit-desc-${p.id}`}
                          className="block text-xs font-medium text-foreground"
                        >
                          Brief
                        </label>
                        <Input
                          id={`edit-desc-${p.id}`}
                          value={editDesc}
                          onChange={(e) => setEditDesc(e.target.value)}
                          placeholder="Short description..."
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-2.5 text-xs"
                          onClick={() => setEditingId(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="submit"
                          size="sm"
                          className="h-7 px-2.5 text-xs"
                          disabled={!editName.trim() || updateM.isPending}
                        >
                          Save
                        </Button>
                      </div>
                    </form>
                  )}

                  {isConfirmDelete && (
                    <div className="space-y-2.5 rounded-lg border border-danger-fill/40 bg-danger-fill/5 p-3 text-xs">
                      <p className="font-medium text-foreground">
                        Remove <span className="font-semibold">{p.name}</span> from the registry?
                      </p>
                      <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={deleteFilesToo}
                          onChange={(e) => setDeleteFilesToo(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-border accent-danger"
                        />
                        <span>Also permanently delete workspace folder on disk</span>
                      </label>
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-2.5 text-xs"
                          onClick={() => {
                            setConfirmDeleteId(null);
                            setDeleteFilesToo(false);
                          }}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="h-7 px-2.5 text-xs"
                          disabled={deleteM.isPending}
                          onClick={() =>
                            deleteM.mutate({ slug: p.slug, deleteFiles: deleteFilesToo })
                          }
                        >
                          {deleteM.isPending ? "Removing..." : "Confirm Delete"}
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Compact Visual Lifecycle Progress Strip */}
                  <div className="@container space-y-1.5" aria-label={`Lifecycle progress for ${p.name}`}>
                    <div className="grid grid-cols-8 gap-1">
                      {LIFECYCLE_BUCKETS.map((stage, idx) => {
                        const done = idx < activeStageIdx;
                        const current = idx === activeStageIdx;
                        const driftAhead =
                          Boolean(p.phase_drift?.out_of_sync) &&
                          idx > activeStageIdx &&
                          idx <= detectedStageIdx;
                        return (
                          <div
                            key={stage.label}
                            title={`${stage.label}${
                              current
                                ? " (current)"
                                : done
                                  ? " (completed)"
                                  : driftAhead
                                    ? " (work detected on disk — phase not yet synced)"
                                    : ""
                            }`}
                            className="space-y-1"
                          >
                            <div
                              className={cn(
                                "h-1.5 rounded-full transition-colors",
                                done
                                  ? "bg-success-fill/80"
                                  : current
                                    ? "bg-primary"
                                    : driftAhead
                                      ? "bg-warning-fill/70"
                                      : "bg-muted"
                              )}
                            />
                            <div
                              className={cn(
                                // Eight labels need about 460px. Below that the bar and the phase badge carry it.
                                "hidden truncate text-center text-xs @min-[29rem]:block",
                                current
                                  ? "font-semibold text-primary"
                                  : done
                                    ? "text-success"
                                    : driftAhead
                                      ? "font-medium text-warning"
                                      : "text-muted-foreground"
                              )}
                            >
                              {stage.label}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                    {p.autonomy_mode && p.autonomy_mode !== "supervised" && (
                      <Tag>{humanizeAutonomyMode(p.autonomy_mode)}</Tag>
                    )}
                    {p.pending_gate && (
                      <Link
                        to={`/projects/${encodeURIComponent(p.slug)}/pipeline?gate=${encodeURIComponent(p.pending_gate)}`}
                        className={cn(factLinkClass, "text-warning")}
                      >
                        <Status tone="warning">{humanizeGate(p.pending_gate, true)} needs your review</Status>
                      </Link>
                    )}
                    {(p.pending_pivots_count ?? 0) > 0 && (
                      <Link
                        to={`/projects/${encodeURIComponent(p.slug)}/pipeline`}
                        className={cn(factLinkClass, "text-warning")}
                      >
                        <Status tone="warning">
                          {plural(p.pending_pivots_count ?? 0, "study pivot")} to decide
                        </Status>
                      </Link>
                    )}
                    {p.phase_drift?.out_of_sync && !p.phase_drift.acknowledged && (
                      <span className="inline-flex items-center gap-1">
                        <Link
                          to={`/projects/${encodeURIComponent(p.slug)}/pipeline`}
                          className={cn(factLinkClass, "text-warning")}
                        >
                          <Status tone="warning">
                            {p.phase_drift.bypassed_gates.length > 0
                              ? "Gates bypassed"
                              : "Phase behind work"}
                          </Status>
                        </Link>
                        <InfoTooltip
                          title="Recorded Phase Behind Workspace"
                          content={
                            <div className="space-y-1">
                              <p>{p.phase_drift.summary}</p>
                              {p.phase_drift.evidence.length > 0 && (
                                <p className="font-mono text-xs text-muted-foreground">
                                  Evidence: {p.phase_drift.evidence.join(", ")}
                                </p>
                              )}
                            </div>
                          }
                          side="top"
                        />
                      </span>
                    )}
                    {p.open_comments_count > 0 && (
                      <Link
                        to={`/projects/${encodeURIComponent(p.slug)}/files`}
                        className={cn(factLinkClass, "text-muted-foreground hover:text-foreground")}
                      >
                        <Tag className="text-inherit tabular-nums">
                          <MessageSquare className="h-3 w-3" aria-hidden="true" />
                          {plural(p.open_comments_count, "open comment")}
                        </Tag>
                      </Link>
                    )}
                    {p.data_tiers.map((tier) => (
                      <span key={tier} className="inline-flex items-center gap-1">
                        <Tag>{tier} data</Tag>
                        <InfoTooltip
                          title={`Data Tier: ${tier}`}
                          content={
                            TIER_DESCRIPTIONS[tier] ??
                            "Controls which AI endpoints and MCP tools may access project datasets."
                          }
                        />
                      </span>
                    ))}
                    {!p.pending_gate &&
                      (p.pending_pivots_count ?? 0) === 0 &&
                      !(p.phase_drift?.out_of_sync && !p.phase_drift.acknowledged) &&
                      (!p.autonomy_mode || p.autonomy_mode === "supervised") &&
                      p.data_tiers.length === 0 &&
                      p.open_comments_count === 0 && (
                      <span className="text-xs text-muted-foreground">
                        No datasets linked or pending gates yet.
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border/70 pt-3 text-xs text-muted-foreground tabular-nums">
                    {p.pending_human_tasks > 0 && (
                      <span>
                        Human:{" "}
                        <strong className="font-medium text-foreground">{p.pending_human_tasks}</strong>
                      </span>
                    )}
                    {(p.pending_joint_tasks ?? 0) > 0 && (
                      <span>
                        Joint:{" "}
                        <strong className="font-medium text-foreground">{p.pending_joint_tasks ?? 0}</strong>
                      </span>
                    )}
                    {p.pending_ai_tasks > 0 && (
                      <span>
                        AI:{" "}
                        <strong className="font-medium text-foreground">{p.pending_ai_tasks}</strong>
                      </span>
                    )}
                    {(p.blocked_tasks_count ?? 0) > 0 && (
                      <span className="text-danger">
                        Blocked: <strong>{p.blocked_tasks_count}</strong>
                      </span>
                    )}
                    <span className="ml-auto text-[11px] text-muted-foreground" title={p.updated_at}>
                      Updated {formatRelativeTime(p.updated_at)}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap sm:items-center">
                    {(() => {
                      const primaryKey = p.pending_gate
                        ? "pipeline"
                        : p.current_phase === "submission_bundle"
                          ? "submission"
                          : p.current_phase === "lit_review"
                            ? "literature"
                            : p.current_phase === "data_discovery"
                              ? "data"
                              : "files";
                      return QUICK_ACTIONS.map(({ key, label, title, Icon }) => {
                        const isPrimary = key === primaryKey;
                        return (
                          <Link
                            key={key}
                            to={`/projects/${encodeURIComponent(p.slug)}/${key}`}
                            title={title}
                            className={cn(
                              "inline-flex h-8 items-center justify-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors sm:justify-start sm:px-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              isPrimary
                                ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
                                : "border-border bg-muted/40 text-foreground hover:border-primary/40 hover:bg-accent hover:text-accent-foreground"
                            )}
                          >
                            <Icon
                              className={cn("h-3.5 w-3.5", isPrimary ? "text-primary" : "text-muted-foreground")}
                              aria-hidden="true"
                            />
                            <span>{label}</span>
                          </Link>
                        );
                      });
                    })()}
                  </div>
                </CardContent>
              </Card>
            );
          })}
            </div>
          )}

          {filteredProjects.length > 0 && effectiveLayout !== "board" && (
            <div
              data-testid="projects-pagination"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2 text-xs text-muted-foreground"
            >
              <div className="flex items-center gap-2 tabular-nums">
                <span>
                  Showing <strong className="text-foreground">{startIdx + 1}–{endIdx}</strong> of{" "}
                  <strong className="text-foreground">{filteredProjects.length}</strong>
                </span>
                <select
                  aria-label="Projects per page"
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  className="h-7 rounded border border-input bg-background px-1.5 text-xs text-foreground"
                >
                  {PAGE_SIZE_OPTIONS.map((sz) => (
                    <option key={sz} value={sz}>
                      {sz} / page
                    </option>
                  ))}
                </select>
              </div>
              <QuickFeedbackBar surface="projects_home" label="Helpful?" />
              <div className="flex items-center gap-1.5 tabular-nums">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2 text-xs"
                  disabled={safePage <= 1}
                  onClick={() => setPage(Math.max(1, safePage - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Prev
                </Button>
                <span className="px-1.5 text-foreground">
                  Page {safePage} of {totalPages}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2 text-xs"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage(Math.min(totalPages, safePage + 1))}
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
        </div>
        {isRailMode && (
          <aside className="flex min-w-0 flex-col gap-3" aria-label="Dashboard widgets">
            <LiveStatusBanner
              variant="rail"
              showWaiting={effectiveDashboard.show_waiting}
              showActivity={effectiveDashboard.show_activity}
              hostSummary={showHostWidget ? railHostCard : undefined}
            />
            <SpecimenObservatory
              activeDomainPacks={enabledPackIds}
              hoveredDomainPack={hoveredDomainPack}
              isRunning={isAgentRunning}
              className="flex-1 max-h-[340px]"
            />
          </aside>
        )}
      </div>
      {!isRailMode && (
        <div className="flex justify-end pt-1">
          <SpecimenObservatory
            activeDomainPacks={enabledPackIds}
            hoveredDomainPack={hoveredDomainPack}
            isRunning={isAgentRunning}
            className="w-full max-w-[340px]"
          />
        </div>
      )}
    </div>
  );
}

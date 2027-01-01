import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  BookOpen,
  Brain,
  ChevronDown,
  ChevronRight,
  Compass,
  Database,
  FileCode2,
  FileText,
  GitBranch,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Maximize2,
  Menu,
  MessageSquarePlus,
  Minimize2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Search,
  Send,
  Server,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
  type LucideIcon,
} from "lucide-react";
import { BrandLogo, type BrandLogoVariant } from "@/components/brand/BrandLogo";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass, Status, type StatusTone } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { api, type ApiSchemas } from "@/lib/api";
import { humanizeStage } from "@/lib/labels";
import { formatShortcut, isPrimaryModEvent } from "@/lib/shortcuts";
import { sseStore, useSseConnectionState, useSseEvent } from "@/lib/sse";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useDialog } from "@/lib/useDialog";
import { maybeNotifyStudioEvent } from "@/lib/browserNotifications";
import { studioApi, type ProjectSummary } from "@/features/studio/studioApi";
import {
  activeProjectState,
  useLiveStudioStatus,
  waitingForYou,
} from "@/features/studio/useLiveStudioStatus";
import { ActivityPulseLine } from "./ActivityPulseLine";
import { CommandPalette } from "./CommandPalette";
import { FeedbackDialog, surfaceFromPathname } from "@/features/feedback";
import { FirstRunPrivacyDialog } from "./FirstRunPrivacyDialog";
import { LiveStatusWidget } from "./LiveStatusWidget";
import { LoginGate } from "./LoginGate";
import { MobileBottomNav } from "./MobileBottomNav";
import { ProjectTabBar } from "./ProjectTabBar";
import { resolveProjectRoute, saveProjectLastRoute } from "./projectRouteMemory";

type AuthStatusResponse = ApiSchemas["AuthStatusResponse"];
type ReadyzResponse = ApiSchemas["ReadyzResponse"];
type HealthzResponse = ApiSchemas["HealthzResponse"];

interface NavItemConfig {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  matchPrefixes?: string[];
}

interface NavGroupConfig {
  heading: string;
  items: NavItemConfig[];
}

const NAV_GROUPS: NavGroupConfig[] = [
  {
    heading: "Research",
    items: [
      {
        to: "/",
        label: "Projects",
        icon: LayoutDashboard,
        end: true,
        matchPrefixes: ["/projects/"],
      },
      { to: "/inbox", label: "Action Inbox", icon: Inbox },
      { to: "/data", label: "Data Organizer", icon: Database },
      { to: "/hub", label: "Skills & Memory", icon: Sparkles },
    ],
  },
  {
    heading: "Connect",
    items: [
      { to: "/snippets", label: "Connect Agent", icon: FileCode2 },
      { to: "/clients", label: "Access & Roles", icon: ShieldCheck },
      { to: "/servers", label: "MCP Servers", icon: Server },
    ],
  },
  {
    heading: "System",
    items: [
      { to: "/setup", label: "Setup Wizard", icon: Compass },
      { to: "/gateway", label: "Gateway Status", icon: Activity },
      { to: "/logs", label: "Logs & Audit", icon: ScrollText },
      { to: "/settings", label: "Settings", icon: KeyRound },
    ],
  },
];

interface ProjectTabConfig {
  segment: string;
  label: string;
  icon: LucideIcon;
}

const PROJECT_TABS: ProjectTabConfig[] = [
  { segment: "data", label: "Data", icon: Database },
  { segment: "files", label: "Files & Comments", icon: FileText },
  { segment: "pipeline", label: "Pipeline & Gates", icon: GitBranch },
  { segment: "literature", label: "Literature", icon: BookOpen },
  { segment: "memory", label: "Memory", icon: Brain },
  { segment: "submission", label: "Submission", icon: Send },
];

function extractProjectSlug(pathname: string): string | null {
  const match = /^\/projects\/([^/]+)(?:\/|$)/.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

interface GatewayHealthSummary {
  status: "ok" | "degraded" | "initializing" | "unavailable";
  label: string;
}

function getGatewayHealthSummary(
  readyz: ReadyzResponse | undefined,
  healthz: HealthzResponse | undefined,
  isError: boolean
): GatewayHealthSummary {
  if (readyz) {
    switch (readyz.status) {
      case "ok":
        return { status: "ok", label: "Gateway Healthy" };
      case "degraded":
        return { status: "degraded", label: "Gateway Degraded" };
      case "initializing":
        return { status: "initializing", label: "Gateway Starting" };
      case "unavailable":
        return { status: "unavailable", label: "Gateway Unavailable" };
    }
  }
  if (healthz?.status === "ok") {
    return { status: "ok", label: "Gateway Healthy" };
  }
  if (isError) {
    return { status: "unavailable", label: "Gateway Unreachable" };
  }
  return { status: "initializing", label: "Checking gateway…" };
}

const NAV_COLLAPSED_KEY = "ors.nav.collapsed";
const FOCUS_CHROME_KEY = "ors.chrome.focus";

export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const sseState = useSseConnectionState();
  const queryClient = useQueryClient();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mobileNavRef = useDialog({
    open: mobileNavOpen,
    onClose: () => setMobileNavOpen(false),
  });
  const [verifiedPulse, setVerifiedPulse] = useState(false);
  const [desktopNavCollapsed, setDesktopNavCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(NAV_COLLAPSED_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [tabletNavExpanded, setTabletNavExpanded] = useState(false);
  const [isLgDesktop, setIsLgDesktop] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
    return window.matchMedia("(min-width: 1024px)").matches;
  });
  const [focusChrome, setFocusChrome] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(FOCUS_CHROME_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = () => setIsLgDesktop(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const effectiveSidebarCollapsed = isLgDesktop ? desktopNavCollapsed : !tabletNavExpanded;

  const toggleFocusChrome = useCallback(() => {
    setFocusChrome((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(FOCUS_CHROME_KEY, String(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const toggleDesktopNav = useCallback(() => {
    if (!isLgDesktop) {
      setTabletNavExpanded((prev) => !prev);
      return;
    }
    setDesktopNavCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(NAV_COLLAPSED_KEY, String(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, [isLgDesktop]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (!isPrimaryModEvent(e) || e.key.toLowerCase() !== "b") {
        return;
      }
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      toggleDesktopNav();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleDesktopNav]);

  // The phone menu is hidden on wide screens, so it must not stay open behind the scenes.
  useEffect(() => {
    if (!mobileNavOpen) return;
    const wide = window.matchMedia("(min-width: 768px)");
    const close = () => {
      if (wide.matches) setMobileNavOpen(false);
    };
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, [mobileNavOpen]);

  const [expandedNavGroups, setExpandedNavGroups] = useState<Record<string, boolean>>({
    Research: true,
    Connect: true,
    System: false,
  });
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const activeProjectSlug = extractProjectSlug(location.pathname);
  const isWorkbenchRoute = /^\/projects\/[^/]+\/files\/?$/.test(location.pathname);
  const isCockpitRoute = /^\/logs\/?$|^\/data\/?$|^\/projects\/[^/]+\/data\/?$/.test(location.pathname);
  const inFocusMode = focusChrome && Boolean(activeProjectSlug);

  useEffect(() => {
    if (!activeProjectSlug) return;
    saveProjectLastRoute(activeProjectSlug, location.pathname, location.search);
  }, [activeProjectSlug, location.pathname, location.search]);

  const authQuery = useQuery({
    queryKey: ["auth", "status"],
    queryFn: () => api.get<AuthStatusResponse>("/api/v1/auth/status"),
    retry: false,
    staleTime: 15_000,
  });

  const isAuthenticated = Boolean(authQuery.data?.authenticated);
  const liveStatusQuery = useLiveStudioStatus(isAuthenticated);
  const liveStatus = liveStatusQuery.data;
  const projectsListQ = useQuery({
    queryKey: ["studio", "projects", "light"],
    enabled: isAuthenticated,
    queryFn: () => studioApi.get<{ projects: ProjectSummary[] }>("/projects?light=true"),
    staleTime: 15_000,
  });
  const currentNavLabel =
    NAV_GROUPS.flatMap((g) => g.items).find((item) =>
      item.end
        ? location.pathname === item.to
        : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)
    )?.label ?? null;
  const activeTabLabel = activeProjectSlug
    ? PROJECT_TABS.find((t) => location.pathname.endsWith(`/${t.segment}`))?.label ?? null
    : null;
  const activeProjectTitle = activeProjectSlug
    ? projectsListQ.data?.projects?.find((p) => p.slug === activeProjectSlug)?.name ??
      activeProjectSlug
    : null;
  useEffect(() => {
    const parts: string[] = [];
    if (activeProjectSlug) {
      if (activeTabLabel) parts.push(activeTabLabel);
      if (activeProjectTitle) parts.push(activeProjectTitle);
    } else if (currentNavLabel) {
      parts.push(currentNavLabel);
    }
    parts.push("OpenResearchStudio");
    document.title = parts.join(" · ");
  }, [activeProjectSlug, activeTabLabel, activeProjectTitle, currentNavLabel]);

  const showLogout =
    isAuthenticated && authQuery.data?.auth_mode !== "loopback_unlocked";

  const readyzQuery = useQuery({
    queryKey: ["gateway", "readyz"],
    queryFn: async () => {
      try {
        return { readyz: await api.get<ReadyzResponse>("/readyz"), healthz: undefined };
      } catch {
        const healthz = await api.get<HealthzResponse>("/healthz");
        return { readyz: undefined, healthz };
      }
    },
    refetchInterval: 30_000,
    retry: 1,
  });

  const healthzQuery = useQuery({
    queryKey: ["gateway", "healthz"],
    queryFn: () => api.get<HealthzResponse>("/healthz"),
    staleTime: Infinity,
    retry: 1,
  });

  const verifiedPulseTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (verifiedPulseTimerRef.current !== null) {
        window.clearTimeout(verifiedPulseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    function handleUnauthenticated() {
      void queryClient.invalidateQueries({ queryKey: ["auth", "status"] });
    }
    window.addEventListener("ors:unauthenticated", handleUnauthenticated);
    window.addEventListener("mfm:unauthenticated", handleUnauthenticated);
    return () => {
      window.removeEventListener("ors:unauthenticated", handleUnauthenticated);
      window.removeEventListener("mfm:unauthenticated", handleUnauthenticated);
    };
  }, [queryClient]);

  useEffect(() => {
    if (!isAuthenticated) {
      sseStore.disconnect();
      return;
    }
    sseStore.connect({
      topics: [
        "server.health",
        "server.stderr",
        "audit.entry",
        "client.connected",
        "policy.changed",
        "studio.changed",
      ],
    });
    return () => {
      sseStore.disconnect();
    };
  }, [isAuthenticated]);

  const handleStudioChangedShell = useCallback(
    (payload: Record<string, unknown>) => {
      void queryClient.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "human-requests"] });
      const kind = typeof payload?.kind === "string" ? payload.kind : "";
      if (kind === "paywall_updated" || kind === "paywall_deleted") {
        void queryClient.invalidateQueries({ queryKey: ["studio", "paywall"] });
      }
      if (kind === "paper_saved" || kind === "paper_updated") {
        void queryClient.invalidateQueries({ queryKey: ["studio", "papers"] });
      }
      if (kind === "task_created" || kind === "task_updated" || kind === "task_deleted") {
        void queryClient.invalidateQueries({ queryKey: ["studio", "tasks"] });
      }
      if (
        kind === "project_created" ||
        kind === "project_pinned" ||
        kind === "project_updated" ||
        kind === "project_deleted" ||
        kind === "file_uploaded" ||
        kind === "file_deleted" ||
        kind === "gate_decided" ||
        kind === "pivot_proposed" ||
        kind === "pivot_decided" ||
        kind === "batch_logged" ||
        kind === "paywall_updated" ||
        kind === "paywall_deleted" ||
        kind === "comment_added" ||
        kind === "comment_updated" ||
        kind === "comment_deleted" ||
        kind === "task_created" ||
        kind === "task_updated" ||
        kind === "task_deleted"
      ) {
        void queryClient.invalidateQueries({ queryKey: ["studio", "projects"] });
      }
      if (
        payload &&
        (payload.kind === "gate_decided" ||
          payload.kind === "autonomy_granted" ||
          payload.kind === "autonomy_updated")
      ) {
        setVerifiedPulse(true);
        if (verifiedPulseTimerRef.current !== null) {
          window.clearTimeout(verifiedPulseTimerRef.current);
        }
        verifiedPulseTimerRef.current = window.setTimeout(() => {
          setVerifiedPulse(false);
          verifiedPulseTimerRef.current = null;
        }, 3200);
      }
      if (payload) {
        maybeNotifyStudioEvent(payload, (path) => navigate(path));
      }
    },
    [queryClient, navigate],
  );
  useSseEvent("studio.changed", handleStudioChangedShell);

  const handleLogout = useCallback(async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await api.post("/api/v1/auth/logout");
      sseStore.disconnect();
      queryClient.clear();
      await queryClient.invalidateQueries({ queryKey: ["auth", "status"] });
      pushToast("Signed out");
    } catch {
      pushToast("Failed to sign out", "destructive");
    } finally {
      setLoggingOut(false);
    }
  }, [loggingOut, queryClient]);

  if (authQuery.isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <div className="w-full max-w-sm space-y-3">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-28 w-full" />
        </div>
      </div>
    );
  }

  if (authQuery.isError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <div className="w-full max-w-md">
          <QueryErrorState
            title="Cannot reach OpenResearchStudio server"
            error={authQuery.error}
            fallback="Verify that the gateway is running and reload this page."
            retryLabel="Retry Connection"
            onRetry={() => void authQuery.refetch()}
            secondaryAction={
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  if (typeof window !== "undefined") window.location.reload();
                }}
              >
                Reload Page
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  if (
    authQuery.data &&
    (!authQuery.data.authenticated || authQuery.data.auth_mode === "unauthenticated")
  ) {
    return (
      <LoginGate
        lanModeEnabled={authQuery.data.lan_mode_enabled}
        onSuccess={() => {
          void queryClient.invalidateQueries();
        }}
      />
    );
  }

  const gatewayHealth = getGatewayHealthSummary(
    readyzQuery.data?.readyz,
    readyzQuery.data?.healthz,
    readyzQuery.isError
  );

  const inboxCount = waitingForYou(liveStatus).total;
  const projectState = liveStatus ? activeProjectState(liveStatus) : null;
  const gatewayTone: StatusTone =
    gatewayHealth.status === "ok"
      ? "success"
      : gatewayHealth.status === "unavailable"
        ? "danger"
        : "warning";
  const gatewayProblem =
    gatewayHealth.status === "degraded" || gatewayHealth.status === "unavailable";
  const liveUpdatesLost = sseState !== "open" && sseState !== "connecting" && sseState !== "idle";
  const reach = authQuery.data?.lan_mode_enabled ? "Open to your network" : "This computer only";

  const brandVariant: BrandLogoVariant = verifiedPulse
    ? "verified"
    : liveStatus && (liveStatus.in_flight.length > 0 || liveStatus.active_agents.length > 0)
      ? "thinking"
      : "idle";

  const rawVersion =
    healthzQuery.data?.version ??
    readyzQuery.data?.healthz?.version ??
    (readyzQuery.data?.readyz as { version?: string } | undefined)?.version ??
    "";
  const appVersion = rawVersion ? (rawVersion.startsWith("v") ? rawVersion : `v${rawVersion}`) : "";

  const cmdKLabel = formatShortcut("K");
  const modBLabel = formatShortcut("B");

  const renderNavContent = (collapsed: boolean) => (
    <>
      <div
        className={cn(
          "flex h-12 items-center border-b border-border",
          collapsed ? "justify-center px-2" : "justify-between px-4"
        )}
      >
        <Link
          to="/"
          title={collapsed ? "OpenResearchStudio" : undefined}
          className="flex min-w-0 items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div className="flex h-7 w-7 shrink-0 items-center justify-center">
            <BrandLogo variant={brandVariant} size={26} />
          </div>
          {!collapsed && (
            <span className="truncate text-sm font-semibold tracking-tight">
              OpenResearchStudio
            </span>
          )}
        </Link>
        {!collapsed && (
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>

      <nav
        aria-label="Primary navigation"
        className={cn(
          "flex-1 overflow-y-auto pt-3 pb-4",
          collapsed ? "space-y-3 px-2" : "space-y-5 px-3"
        )}
      >
        {NAV_GROUPS.map((group) => {
          const hasActiveItem = group.items.some((item) =>
            item.end
              ? location.pathname === item.to
              : location.pathname === item.to ||
                location.pathname.startsWith(`${item.to}/`) ||
                Boolean(item.matchPrefixes?.some((p) => location.pathname.startsWith(p)))
          );
          const isGroupOpen =
            collapsed ||
            group.heading === "Research" ||
            hasActiveItem ||
            Boolean(expandedNavGroups[group.heading]);
          return (
          <div key={group.heading} className="space-y-1">
            {!collapsed &&
              (group.heading === "Research" ? (
                <div className="px-2.5 pb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {group.heading}
                </div>
              ) : (
                <button
                  type="button"
                  aria-expanded={isGroupOpen}
                  onClick={() =>
                    setExpandedNavGroups((prev) => ({
                      ...prev,
                      [group.heading]: !isGroupOpen,
                    }))
                  }
                  className="flex w-full items-center justify-between rounded px-2.5 pb-1 pt-0.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span>{group.heading}</span>
                  {isGroupOpen ? (
                    <ChevronDown className="h-3 w-3 opacity-70" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-3 w-3 opacity-70" aria-hidden="true" />
                  )}
                </button>
              ))}
            {isGroupOpen && group.items.map(({ to, label, icon: Icon, end, matchPrefixes }) => {
              const prefixMatch = Boolean(
                matchPrefixes?.some((prefix) =>
                  location.pathname.startsWith(prefix)
                )
              );
              return (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  title={collapsed ? label : undefined}
                  aria-label={collapsed ? label : undefined}
                  onClick={() => setMobileNavOpen(false)}
                  className={({ isActive }) =>
                    cn(
                      "relative flex items-center rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      collapsed
                        ? "h-9 w-full justify-center px-0"
                        : "gap-2.5 px-2.5 py-1.5",
                      isActive || prefixMatch
                        ? "bg-accent text-accent-foreground"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    )
                  }
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
                  {to === "/inbox" && inboxCount > 0 && (
                    collapsed ? (
                      <span
                        data-testid="nav-inbox-badge"
                        className="absolute right-0.5 top-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-warning px-1 text-xs font-bold leading-none text-on-status tabular-nums"
                      >
                        {inboxCount > 99 ? "99+" : inboxCount}
                      </span>
                    ) : (
                      <span
                        data-testid="nav-inbox-badge"
                        className="ml-auto inline-flex min-w-[18px] items-center justify-center rounded-full bg-warning px-1.5 py-0.5 text-xs font-semibold text-on-status tabular-nums"
                      >
                        {inboxCount}
                      </span>
                    )
                  )}
                </NavLink>
              );
            })}
          </div>
          );
        })}
      </nav>

      {liveStatus?.active_project && projectState && (
        <Link
          to={`/projects/${encodeURIComponent(liveStatus.active_project.slug)}/${liveStatus.active_project.suggested_tab}`}
          onClick={() => setMobileNavOpen(false)}
          title={`${projectState.heading}: ${liveStatus.active_project.name}`}
          aria-label={
            collapsed ? `${projectState.heading}: ${liveStatus.active_project.name}` : undefined
          }
          className={cn(
            "mb-2 border border-border bg-background/80 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            collapsed
              ? "mx-auto flex h-8 w-8 items-center justify-center rounded-md"
              : "mx-3 block rounded-lg p-2.5"
          )}
        >
          {collapsed ? (
            <Status tone={projectState.tone} />
          ) : (
            <>
              <Status tone={projectState.tone} className="whitespace-nowrap">
                {projectState.heading}
              </Status>
              <span className="mt-0.5 block truncate text-sm font-medium text-foreground">
                {liveStatus.active_project.name}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {projectState.detail ?? humanizeStage(liveStatus.active_project.current_phase)}
              </span>
            </>
          )}
        </Link>
      )}

      <div
        className={cn(
          "border-t border-border py-3 text-xs text-muted-foreground",
          collapsed ? "flex flex-col items-center gap-1.5 px-2" : "space-y-1 px-4"
        )}
      >
        <Link
          to="/gateway"
          onClick={() => setMobileNavOpen(false)}
          title={`${gatewayHealth.label} · ${reach}`}
          aria-label={collapsed ? `${gatewayHealth.label}, ${reach}` : undefined}
          className="block rounded-sm hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Status tone={gatewayTone} className={collapsed ? "p-1.5 before:size-2.5" : undefined}>
            {collapsed ? null : <span>{gatewayHealth.label}</span>}
          </Status>
        </Link>
        {collapsed && (
          <button
            type="button"
            title="Send Feedback"
            aria-label="Send Feedback"
            data-testid="sidebar-feedback-btn"
            onClick={() => setFeedbackOpen(true)}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-teal-700/35 bg-teal-700 text-white shadow-2xs transition-colors hover:bg-teal-800 dark:border-teal-300/40 dark:bg-teal-400/18 dark:text-teal-200 dark:hover:bg-teal-400/28 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
        {!collapsed && (
          <>
            {liveUpdatesLost && (
              <Status tone="warning">Live updates lost, reconnecting</Status>
            )}
            {authQuery.data && <p>{reach}</p>}
            <button
              type="button"
              data-testid="sidebar-feedback-btn"
              onClick={() => {
                setMobileNavOpen(false);
                setFeedbackOpen(true);
              }}
              className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-teal-700/35 bg-teal-700 px-2.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-teal-800 dark:border-teal-300/40 dark:bg-teal-400/18 dark:text-teal-200 dark:hover:bg-teal-400/28 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <MessageSquarePlus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Send Feedback</span>
            </button>
            <p className="flex flex-wrap items-center gap-1 pt-0.5 tabular-nums">
              <a
                href="https://github.com/samosa-ai-com/OpenResearchStudio"
                target="_blank"
                rel="noreferrer"
                className="hover:text-foreground hover:underline"
              >
                AGPL-3.0
              </a>
              <span aria-hidden="true">·</span>
              <Link
                to="/settings?tab=legal"
                onClick={() => setMobileNavOpen(false)}
                className="hover:text-foreground hover:underline"
              >
                Legal &amp; Terms
              </Link>
              {appVersion && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{appVersion}</span>
                </>
              )}
            </p>
          </>
        )}
      </div>
    </>
  );

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
        className="sr-only rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:px-4 focus:py-2"
      >
        Skip to content
      </a>
      {/* Desktop persistent sidebar (auto-collapses to icon rail on tablets 768–1023px) */}
      <aside
        className={cn(
          "hidden shrink-0 border-r border-border bg-sidebar transition-[width] duration-150 md:sticky md:top-0 md:flex md:h-[100dvh] md:flex-col",
          inFocusMode && "md:hidden",
          effectiveSidebarCollapsed ? "w-14" : "w-60"
        )}
      >
        {renderNavContent(effectiveSidebarCollapsed)}
      </aside>

      {/* Mobile collapsible drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setMobileNavOpen(false)}
          />
          <div
            ref={mobileNavRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Menu"
            className="relative z-50 flex w-64 flex-col border-r border-border bg-sidebar pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-xl focus:outline-none"
          >
            {renderNavContent(false)}
          </div>
        </div>
      )}

      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col",
          isWorkbenchRoute && "h-[100dvh] overflow-hidden",
          isCockpitRoute && "lg:h-[100dvh] lg:overflow-hidden"
        )}
      >
        {/* Top status bar */}
        <header
          className={cn(
            "sticky top-0 z-20 flex h-[calc(3rem+env(safe-area-inset-top))] items-center justify-between gap-2 border-b border-border bg-sidebar px-3 pt-[env(safe-area-inset-top)] md:px-5",
            inFocusMode && "hidden"
          )}
        >
          <div className="flex min-w-0 shrink-0 items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="md:hidden"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </Button>

            <Button
              variant="ghost"
              size="icon"
              className="hidden h-8 w-8 text-muted-foreground hover:text-foreground md:inline-flex"
              onClick={toggleDesktopNav}
              aria-label={effectiveSidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={
                effectiveSidebarCollapsed
                  ? `Expand sidebar (${modBLabel})`
                  : `Collapse sidebar (${modBLabel})`
              }
            >
              {effectiveSidebarCollapsed ? (
                <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
              )}
            </Button>

            {/* The gateway only takes header space when something is wrong; otherwise see the sidebar's foot. */}
            {gatewayProblem && (
              <Link
                to="/gateway"
                className={cn(
                  factLinkClass,
                  "shrink-0 whitespace-nowrap",
                  gatewayTone === "danger" ? "text-danger" : "text-warning"
                )}
              >
                <Status tone={gatewayTone}>
                  Gateway {gatewayHealth.label.replace(/^Gateway /, "").toLowerCase()}
                </Status>
              </Link>
            )}

            <LiveStatusWidget enabled={isAuthenticated} />
          </div>

          <ProjectTabBar
            projects={projectsListQ.data?.projects ?? []}
            loaded={projectsListQ.isSuccess}
            activeProjectSlug={activeProjectSlug}
          />

          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="gap-2 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setPaletteOpen(true)}
              aria-label="Search and jump"
              title={`Search & Jump (${cmdKLabel})`}
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Search &amp; Jump</span>
              <kbd className="hidden rounded border border-border bg-muted px-1 font-mono text-xs sm:inline">
                {cmdKLabel}
              </kbd>
            </Button>

            <Button
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4" aria-hidden="true" />
              )}
            </Button>

            {showLogout && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleLogout}
                disabled={loggingOut}
                aria-label="Sign out"
                className="gap-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Sign out</span>
              </Button>
            )}
          </div>
          <ActivityPulseLine
            enabled={isAuthenticated}
            isRunning={Boolean(liveStatus && liveStatus.state === "running")}
            inboxCount={inboxCount}
          />
        </header>

        {/* Project context sub-bar */}
        {activeProjectSlug && (
          <div
            className={cn(
              "shrink-0 border-b border-border bg-muted/25",
              inFocusMode && "pt-[env(safe-area-inset-top)]"
            )}
          >
            <div
              className={cn(
                "flex w-full flex-wrap items-center justify-between gap-1.5 px-3 py-1 md:gap-3 md:px-6 md:py-1.5",
                isWorkbenchRoute || inFocusMode
                  ? ""
                  : cn(
                      "mx-auto",
                      effectiveSidebarCollapsed ? "max-w-[1680px]" : "max-w-[1440px]"
                    )
              )}
            >
              <nav
                aria-label="Project breadcrumb"
                className="flex w-full min-w-0 items-center gap-1.5 text-xs lg:w-auto lg:hidden"
              >
                <Link
                  to="/"
                  className="shrink-0 font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                >
                  Projects
                </Link>
                <ChevronRight
                  className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                {(projectsListQ.data?.projects ?? []).length > 1 ? (
                  <select
                    aria-label="Switch project"
                    value={activeProjectSlug}
                    onChange={(e) => {
                      const nextSlug = e.target.value;
                      if (!nextSlug || nextSlug === activeProjectSlug) return;
                      navigate(resolveProjectRoute(nextSlug, "pipeline"));
                    }}
                    className="h-7 min-w-0 flex-1 max-w-full truncate rounded-md border border-border bg-card px-2 text-xs font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:max-w-[300px]"
                  >
                    {!(projectsListQ.data?.projects ?? []).some((p) => p.slug === activeProjectSlug) && (
                      <option value={activeProjectSlug} disabled>
                        {activeProjectSlug}
                      </option>
                    )}
                    {(projectsListQ.data?.projects ?? []).map((p) => (
                      <option key={p.id} value={p.slug}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="truncate font-mono text-xs font-semibold text-foreground">
                    {activeProjectSlug}
                  </span>
                )}
                <button
                  type="button"
                  onClick={toggleFocusChrome}
                  aria-label={inFocusMode ? "Exit focus mode" : "Enter focus mode"}
                  aria-pressed={inFocusMode}
                  className={cn(
                    "ml-auto inline-flex h-7 shrink-0 items-center justify-center rounded-full border px-2 text-xs font-medium transition-colors md:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    inFocusMode
                      ? "border-primary/45 bg-primary/10 text-primary"
                      : "border-border bg-background/70 text-muted-foreground"
                  )}
                >
                  {inFocusMode ? (
                    <Minimize2 className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="h-3 w-3" aria-hidden="true" />
                  )}
                </button>
              </nav>

              <nav
                aria-label="Project workspace tabs"
                className="flex w-full items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:w-auto"
              >
                {PROJECT_TABS.map(({ segment, label, icon: Icon }) => (
                  <NavLink
                    key={segment}
                    to={`/projects/${encodeURIComponent(activeProjectSlug)}/${segment}`}
                    className={({ isActive }) =>
                      cn(
                        "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isActive
                          ? "bg-primary text-primary-foreground shadow-xs"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground"
                      )
                    }
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{label}</span>
                  </NavLink>
                ))}
                <button
                  type="button"
                  data-testid="toggle-focus-chrome"
                  onClick={toggleFocusChrome}
                  title={
                    inFocusMode
                      ? "Exit focus mode (restore header & sidebar)"
                      : "Focus mode — hide app header & sidebar"
                  }
                  aria-label={inFocusMode ? "Exit focus mode" : "Enter focus mode"}
                  aria-pressed={inFocusMode}
                  className={cn(
                    "ml-1 hidden shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:inline-flex",
                    inFocusMode
                      ? "border-primary/45 bg-primary/10 text-primary hover:bg-primary/15"
                      : "border-border bg-background/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  {inFocusMode ? (
                    <>
                      <Minimize2 className="h-3 w-3" aria-hidden="true" />
                      <span>Exit Focus</span>
                    </>
                  ) : (
                    <>
                      <Maximize2 className="h-3 w-3" aria-hidden="true" />
                      <span>Focus</span>
                    </>
                  )}
                </button>
              </nav>
            </div>
          </div>
        )}

        {isWorkbenchRoute ? (
          <main
            id="main"
            tabIndex={-1}
            className="focus:outline-none flex min-h-0 flex-1 flex-col overflow-hidden">
            <Outlet />
          </main>
        ) : isCockpitRoute ? (
          <main
            id="main"
            tabIndex={-1}
            className="focus:outline-none flex min-h-0 flex-1 flex-col px-3 py-3 pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:px-5 md:pb-3 lg:overflow-y-auto"
          >
            <div className="mx-auto flex min-h-0 w-full max-w-[1800px] flex-1 flex-col">
              <Outlet />
            </div>
          </main>
        ) : (
          <main
            id="main"
            tabIndex={-1}
            className="focus:outline-none flex-1 px-3 py-3.5 pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:px-6 md:py-6 md:pb-6">
            <div
              className={cn(
                "mx-auto w-full",
                effectiveSidebarCollapsed ? "max-w-[1680px]" : "max-w-[1440px]"
              )}
            >
              <Outlet />
            </div>
          </main>
        )}
      </div>

      {!isWorkbenchRoute && !inFocusMode && (
        <MobileBottomNav
          inboxCount={inboxCount}
          onOpenMore={() => setMobileNavOpen(true)}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        enabled={isAuthenticated}
      />
      <FirstRunPrivacyDialog enabled={isAuthenticated} />
      <FeedbackDialog
        open={feedbackOpen}
        onClose={() => setFeedbackOpen(false)}
        defaultSurface={surfaceFromPathname(location.pathname)}
      />
    </div>
  );
}

export default AppShell;

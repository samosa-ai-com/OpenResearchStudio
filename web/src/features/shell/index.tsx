import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  BookOpen,
  ChevronRight,
  Compass,
  Database,
  FileCode2,
  FileText,
  FolderInput,
  GitBranch,
  Globe,
  Inbox,
  KeyRound,
  Laptop,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Sun,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { BrandLogo, type BrandLogoVariant } from "@/components/brand/BrandLogo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { api, type ApiSchemas } from "@/lib/api";
import { humanizeStage } from "@/lib/labels";
import { formatShortcut, isPrimaryModEvent } from "@/lib/shortcuts";
import { sseStore, useSseConnectionState, useSseEvent } from "@/lib/sse";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { studioApi, type ProjectSummary } from "@/features/studio/studioApi";
import { useLiveStudioStatus } from "@/features/studio/useLiveStudioStatus";
import { CommandPalette } from "./CommandPalette";
import { FirstRunPrivacyDialog } from "./FirstRunPrivacyDialog";
import { LiveStatusWidget } from "./LiveStatusWidget";
import { LoginGate } from "./LoginGate";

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
      { to: "/servers", label: "Upstream Tools", icon: Wrench },
    ],
  },
  {
    heading: "System",
    items: [
      { to: "/setup", label: "Setup Wizard", icon: Compass },
      { to: "/gateway", label: "Gateway Status", icon: Activity },
      { to: "/tools", label: "Tools Catalog", icon: Wrench },
      { to: "/import", label: "Import Config", icon: FolderInput },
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
        return { status: "initializing", label: "Initializing" };
      case "unavailable":
        return { status: "unavailable", label: "Unavailable" };
    }
  }
  if (healthz?.status === "ok") {
    return { status: "ok", label: "Gateway Healthy" };
  }
  if (isError) {
    return { status: "unavailable", label: "Unreachable" };
  }
  return { status: "initializing", label: "Checking..." };
}

const NAV_COLLAPSED_KEY = "ors.nav.collapsed";

export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const sseState = useSseConnectionState();
  const queryClient = useQueryClient();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [verifiedPulse, setVerifiedPulse] = useState(false);
  const [desktopNavCollapsed, setDesktopNavCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(NAV_COLLAPSED_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const toggleDesktopNav = useCallback(() => {
    setDesktopNavCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(NAV_COLLAPSED_KEY, String(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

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

  const activeProjectSlug = extractProjectSlug(location.pathname);
  const isWorkbenchRoute = /^\/projects\/[^/]+\/files\/?$/.test(location.pathname);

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
    queryKey: ["studio", "projects"],
    enabled: isAuthenticated && Boolean(activeProjectSlug),
    queryFn: () => studioApi.get<{ projects: ProjectSummary[] }>("/projects"),
    staleTime: 15_000,
  });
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
      topics: ["server.health", "audit.entry", "client.connected", "policy.changed", "studio.changed"],
    });
    return () => {
      sseStore.disconnect();
    };
  }, [isAuthenticated]);

  const handleStudioChangedShell = useCallback(
    (payload: Record<string, unknown>) => {
      void queryClient.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "human-requests"] });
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
    },
    [queryClient],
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

  const inboxCount =
    liveStatus?.attention.total_actionable_count ??
    ((liveStatus?.attention.open_human_requests_count ??
      liveStatus?.attention.open_human_requests?.length ??
      0) +
      (liveStatus?.attention.pending_gates_count ??
        liveStatus?.attention.pending_gates.length ??
        0) +
      (liveStatus?.attention.pending_pivots_count ?? 0) +
      (liveStatus?.attention.pending_human_tasks_count ?? 0) +
      (liveStatus?.attention.open_paywall_count ?? 0) +
      (liveStatus?.attention.open_templates_count ?? 0));

  const activeProjectGatesCount = liveStatus?.active_project?.pending_gates_count ?? 0;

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
          "flex h-14 items-center border-b border-border",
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
        {NAV_GROUPS.map((group) => (
          <div key={group.heading} className="space-y-1">
            {!collapsed && (
              <div className="px-2.5 pb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {group.heading}
              </div>
            )}
            {group.items.map(({ to, label, icon: Icon, end, matchPrefixes }) => {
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
        ))}
      </nav>

      {liveStatus?.active_project &&
        (collapsed ? (
          <div className="flex justify-center pb-2">
            <Link
              to={`/projects/${encodeURIComponent(liveStatus.active_project.slug)}/${liveStatus.active_project.suggested_tab}`}
              onClick={() => setMobileNavOpen(false)}
              title={`${liveStatus.active_project.name} (${liveStatus.state})`}
              aria-label={`Active project: ${liveStatus.active_project.name}`}
              className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-background/80 hover:bg-muted"
            >
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  liveStatus.state === "running"
                    ? "animate-pulse bg-primary"
                    : liveStatus.state === "active"
                      ? "bg-success-fill"
                      : liveStatus.state === "attention"
                        ? "bg-warning-fill"
                        : "bg-muted-foreground/50"
                )}
              />
            </Link>
          </div>
        ) : (
          <div className="mx-3 mb-2 rounded-lg border border-border bg-background/80 p-2.5 text-xs">
            <div className="mb-1 flex items-center gap-1.5">
              <span
                className={cn(
                  "h-1.5 w-1.5 shrink-0 rounded-full",
                  liveStatus.state === "running"
                    ? "animate-pulse bg-primary"
                    : liveStatus.state === "active"
                      ? "bg-success-fill"
                      : liveStatus.state === "attention"
                        ? "bg-warning-fill"
                        : "bg-muted-foreground/50"
                )}
              />
              <span className="whitespace-nowrap text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {liveStatus.state === "running"
                  ? "Agent Working"
                  : liveStatus.state === "active"
                    ? "Agent Active"
                    : liveStatus.state === "attention"
                      ? "Needs Review"
                      : "Active Project"}
              </span>
            </div>
            <Link
              to={`/projects/${encodeURIComponent(liveStatus.active_project.slug)}/${liveStatus.active_project.suggested_tab}`}
              onClick={() => setMobileNavOpen(false)}
              className="block truncate font-medium text-foreground hover:text-primary hover:underline"
              title={liveStatus.active_project.name}
            >
              {liveStatus.active_project.name}
            </Link>
            <p className="mt-0.5 truncate text-xs capitalize text-muted-foreground">
              {liveStatus.in_flight.length > 0 ? (
                <span className="normal-case text-primary">
                  {liveStatus.in_flight[0].action_label}
                </span>
              ) : activeProjectGatesCount > 0 ? (
                <span className="normal-case text-warning">
                  {activeProjectGatesCount} gate(s) awaiting approval
                </span>
              ) : (
                humanizeStage(liveStatus.active_project.current_phase)
              )}
            </p>
          </div>
        ))}

      <div
        className={cn(
          "border-t border-border py-3 text-xs text-muted-foreground",
          collapsed ? "flex justify-center px-2" : "px-4"
        )}
      >
        {collapsed ? (
          <span
            title={`Live: ${sseState}`}
            className={cn(
              "h-2.5 w-2.5 rounded-full",
              sseState === "open"
                ? "bg-success-fill"
                : sseState === "reconnecting" || sseState === "connecting"
                  ? "bg-warning-fill"
                  : "bg-status-disabled"
            )}
          />
        ) : (
          <div className="flex items-center justify-between gap-2 whitespace-nowrap">
            <span className="flex items-center gap-1.5">
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  sseState === "open"
                    ? "bg-success-fill"
                    : sseState === "reconnecting" || sseState === "connecting"
                      ? "bg-warning-fill"
                      : "bg-status-disabled"
                )}
              />
              <span>Live: {sseState}</span>
            </span>
            <span className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
              <a
                href="https://github.com/samosa-ai-com/OpenResearchStudio"
                target="_blank"
                rel="noreferrer"
                className="hover:text-foreground hover:underline"
              >
                AGPL-3.0
              </a>
              <span aria-hidden="true">·</span>
              <span>{appVersion.startsWith("v") ? appVersion : `v${appVersion}`}</span>
            </span>
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {/* Desktop persistent sidebar */}
      <aside
        className={cn(
          "hidden shrink-0 border-r border-border bg-sidebar transition-[width] duration-150 md:sticky md:top-0 md:flex md:h-screen md:flex-col",
          desktopNavCollapsed ? "w-14" : "w-60"
        )}
      >
        {renderNavContent(desktopNavCollapsed)}
      </aside>

      {/* Mobile collapsible drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-50 flex w-64 flex-col border-r border-border bg-sidebar shadow-xl">
            {renderNavContent(false)}
          </aside>
        </div>
      )}

      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col",
          isWorkbenchRoute && "h-screen overflow-hidden"
        )}
      >
        {/* Top status bar */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-border bg-sidebar px-4 md:px-6">
          <div className="flex min-w-0 items-center gap-2">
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
              aria-label={desktopNavCollapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={
                desktopNavCollapsed
                  ? `Expand sidebar (${modBLabel})`
                  : `Collapse sidebar (${modBLabel})`
              }
            >
              {desktopNavCollapsed ? (
                <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
              )}
            </Button>

            <Badge
              variant={
                gatewayHealth.status === "ok"
                  ? "healthy"
                  : gatewayHealth.status === "degraded" ||
                      gatewayHealth.status === "initializing"
                    ? "degraded"
                    : "failed"
              }
              className="relative shrink-0 gap-1.5 whitespace-nowrap"
              title={gatewayHealth.label}
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  gatewayHealth.status === "ok"
                    ? "bg-success-fill"
                    : gatewayHealth.status === "degraded" ||
                        gatewayHealth.status === "initializing"
                      ? "bg-warning-fill"
                      : "bg-danger-fill"
                )}
              />
              {/* Narrow windows have room for the dot only; the label stays available to screen readers. */}
              <span className="sr-only lg:not-sr-only">{gatewayHealth.label}</span>
            </Badge>

            {authQuery.data && (
              <Badge
                variant="outline"
                className="hidden gap-1.5 whitespace-nowrap text-muted-foreground lg:inline-flex"
              >
                {authQuery.data.lan_mode_enabled ? (
                  <>
                    <Globe className="h-3 w-3 text-primary" aria-hidden="true" />
                    <span>LAN</span>
                  </>
                ) : (
                  <>
                    <Laptop className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                    <span>Loopback</span>
                  </>
                )}
              </Badge>
            )}

            <LiveStatusWidget enabled={isAuthenticated} />
          </div>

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
        </header>

        {/* Project context sub-bar */}
        {activeProjectSlug && (
          <div className="shrink-0 border-b border-border bg-muted/25">
            <div
              className={cn(
                "flex w-full flex-wrap items-center justify-between gap-3 px-4 md:px-6",
                isWorkbenchRoute
                  ? "py-1.5"
                  : cn(
                      "mx-auto py-2.5",
                      desktopNavCollapsed ? "max-w-[1680px]" : "max-w-[1440px]"
                    )
              )}
            >
              <nav
                aria-label="Project breadcrumb"
                className="flex min-w-0 items-center gap-1.5 text-xs"
              >
                <Link
                  to="/"
                  className="font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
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
                      const segMatch = /^\/projects\/[^/]+\/([^/]+)/.exec(location.pathname);
                      const tab = segMatch ? segMatch[1] : "pipeline";
                      navigate(`/projects/${encodeURIComponent(nextSlug)}/${tab}`);
                    }}
                    className="h-7 max-w-[240px] truncate rounded-md border border-border bg-card px-2 text-xs font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
              </nav>

              <nav
                aria-label="Project workspace tabs"
                className="flex items-center gap-1 overflow-x-auto"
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
              </nav>
            </div>
          </div>
        )}

        {isWorkbenchRoute ? (
          <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <Outlet />
          </main>
        ) : (
          <main className="flex-1 px-4 py-4 md:px-6 md:py-6">
            <div
              className={cn(
                "mx-auto w-full",
                desktopNavCollapsed ? "max-w-[1680px]" : "max-w-[1440px]"
              )}
            >
              <Outlet />
            </div>
          </main>
        )}
      </div>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        enabled={isAuthenticated}
      />
      <FirstRunPrivacyDialog enabled={isAuthenticated} />
    </div>
  );
}

export default AppShell;

import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useInRouterContext, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowRight,
  Bot,
  Clock,
  Edit3,
  Info,
  KeyRound,
  Laptop,
  PanelLeftOpen,
  Pin,
  Plus,
  RefreshCw,
  Shield,
  Sparkles,
} from "lucide-react";
import { api } from "@/lib/api";
import { formatErrorMessage } from "@/lib/errorFormatting";
import {
  getRoleDisplayName,
  getRoleSubtitle,
  isPrimaryRole,
  isRestrictedRole,
} from "@/lib/roles";
import { studioApi } from "@/features/studio/studioApi";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { Status, Tag } from "@/components/ui/status";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { AgentFormModal } from "./AgentFormModal";
import { ConnectedAgentsPanel } from "./ConnectedAgentsPanel";
import { MachinesSidebar } from "./MachinesSidebar";
import { PermissionMatrix } from "./PermissionMatrix";
import { TokensTab } from "./TokensTab";
import {
  formatRelativeTime,
  type AgentDTO,
  type AgentListResponse,
  type ClientType,
  type DiscoveryMode,
  type MachineDTO,
  type MachineListResponse,
  type OsHint,
} from "./utils";

type AgentTab = "matrix" | "tokens";
type ScopeView = "agents" | "machine_ceiling";

const SCOPED_ROLE_SLUGS = new Set(["reviewer", "advisory-qa", "data-curator"]);

const ROLE_DESCRIPTIONS: Record<string, string> = {
  "lead-researcher":
    "Default all-in-one access role: read, write, run experiments, manage literature, and configure Studio (still can never approve gates or bypass PHI rules).",
  reviewer:
    "Read-only + submit_review_report: connect a second model/window for honest, isolated peer review that literally cannot modify your files.",
  "advisory-qa":
    "Pure read-only: inspect project context, papers, and memory to answer questions with zero write access.",
  "data-curator":
    "Dataset discovery, local linking, PHI scanning & batch QC only — cannot edit manuscripts, advance phases, or touch submissions.",
};

function SafeLink({
  to,
  className,
  children,
}: {
  to: string;
  className?: string;
  children: React.ReactNode;
}) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <Link to={to} className={className}>
        {children}
      </Link>
    );
  }
  return (
    <a href={to} className={className}>
      {children}
    </a>
  );
}

function NewDeviceParamBridge({
  onTrigger,
}: {
  onTrigger: () => void;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    if (searchParams.get("newDevice") === "1") {
      onTrigger();
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("newDevice");
          return next;
        },
        { replace: true }
      );
    }
  }, [searchParams, setSearchParams, onTrigger]);
  return null;
}

export default function ClientsPage() {
  const queryClient = useQueryClient();
  const inRouter = useInRouterContext();
  const [autoOpenNewDevice, setAutoOpenNewDevice] = useState(false);

  const [selectedMachineId, setSelectedMachineId] = useState<string | null>(
    null
  );
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<AgentTab>("matrix");
  const [scopeView, setScopeView] = useState<ScopeView>("agents");

  const [agentModalOpen, setAgentModalOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentDTO | null>(null);
  const [machinesCollapsed, setMachinesCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("ors.clients.sidebarCollapsed") === "true";
    } catch {
      return false;
    }
  });

  const setMachinesSidebarCollapsed = useCallback((next: boolean) => {
    setMachinesCollapsed(next);
    try {
      window.localStorage.setItem("ors.clients.sidebarCollapsed", String(next));
    } catch {
      /* ignore */
    }
  }, []);

  const handleNewDeviceParam = useCallback(() => {
    setMachinesSidebarCollapsed(false);
    setAutoOpenNewDevice(true);
  }, [setMachinesSidebarCollapsed]);

  const handleAutoOpenCreateHandled = useCallback(() => {
    setAutoOpenNewDevice(false);
  }, []);

  const machinesQuery = useQuery({
    queryKey: ["machines"],
    queryFn: () => api.get<MachineListResponse>("/api/v1/machines"),
  });

  const agentsQuery = useQuery({
    queryKey: ["agents"],
    queryFn: () => api.get<AgentListResponse>("/api/v1/agents"),
  });

  const machines = useMemo(
    () => machinesQuery.data?.items ?? [],
    [machinesQuery.data]
  );

  // Auto-select first client device when loaded
  useEffect(() => {
    if (machines.length === 0) {
      setSelectedMachineId(null);
      return;
    }
    if (!selectedMachineId || !machines.some((m) => m.id === selectedMachineId)) {
      setSelectedMachineId(machines[0].id);
    }
  }, [machines, selectedMachineId]);

  const selectedMachine = useMemo(
    () => machines.find((m) => m.id === selectedMachineId) ?? null,
    [machines, selectedMachineId]
  );

  const machineAgents = useMemo(() => {
    if (!selectedMachine) return [];
    const fromAgentsEndpoint = agentsQuery.data?.items?.filter(
      (a) => a.machine_id === selectedMachine.id
    );
    if (fromAgentsEndpoint && fromAgentsEndpoint.length > 0) {
      return fromAgentsEndpoint;
    }
    if (selectedMachine.agents && selectedMachine.agents.length > 0) {
      return selectedMachine.agents;
    }
    return fromAgentsEndpoint ?? [];
  }, [agentsQuery.data, selectedMachine]);

  // Auto-select lead-researcher first when device changes
  useEffect(() => {
    if (machineAgents.length === 0) {
      setSelectedAgentId(null);
      return;
    }
    if (
      !selectedAgentId ||
      !machineAgents.some((a) => a.id === selectedAgentId)
    ) {
      const lead = machineAgents.find((a) => a.slug === "lead-researcher");
      setSelectedAgentId((lead ?? machineAgents[0]).id);
    }
  }, [machineAgents, selectedAgentId]);

  const selectedAgent = useMemo(
    () => machineAgents.find((a) => a.id === selectedAgentId) ?? null,
    [machineAgents, selectedAgentId]
  );

  const createMachineMutation = useMutation({
    mutationFn: (payload: {
      display_name: string;
      slug: string;
      os_hint: OsHint;
      allowed_cidrs: string[] | null;
      enabled: boolean;
      scaffold_default_roles?: boolean;
    }) => api.post<MachineDTO>("/api/v1/machines", payload),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["machines"] });
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      void queryClient.invalidateQueries({ queryKey: ["all-tokens"] });
      setSelectedMachineId(created.id);
      const createdAgents = created.agents ?? [];
      if (createdAgents.length > 0) {
        const lead =
          createdAgents.find((a) => a.slug === "lead-researcher") ??
          createdAgents[0];
        setSelectedAgentId(lead.id);
      }
      pushToast(`Created client device ${created.display_name}`);
    },
  });

  const killSwitchMutation = useMutation({
    mutationFn: (machine: MachineDTO) =>
      api.patch<MachineDTO>(`/api/v1/machines/${machine.id}`, {
        enabled: !machine.enabled,
      }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ["machines"] });
      pushToast(
        updated.enabled
          ? `${updated.display_name} enabled`
          : `${updated.display_name} kill-switched`
      );
    },
    onError: (err) => {
      pushToast(
        err instanceof Error ? err.message : "Failed to toggle kill switch",
        "destructive"
      );
    },
  });

  const cidrMutation = useMutation({
    mutationFn: ({
      machineId,
      cidrs,
    }: {
      machineId: string;
      cidrs: string[] | null;
    }) =>
      api.patch<MachineDTO>(`/api/v1/machines/${machineId}`, {
        allowed_cidrs: cidrs,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["machines"] });
      pushToast("CIDR pin updated");
    },
  });

  const saveAgentMutation = useMutation({
    mutationFn: async (payload: {
      display_name: string;
      slug: string;
      client_type: ClientType;
      discovery_mode: DiscoveryMode;
      pinned_tools: string[];
      enabled: boolean;
    }) => {
      if (editingAgent) {
        return api.patch<AgentDTO>(`/api/v1/agents/${editingAgent.id}`, payload);
      }
      if (!selectedMachine) {
        throw new Error("No client device selected");
      }
      return api.post<AgentDTO>(
        `/api/v1/machines/${selectedMachine.id}/agents`,
        payload
      );
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      void queryClient.invalidateQueries({ queryKey: ["machines"] });
      setAgentModalOpen(false);
      setEditingAgent(null);
      setSelectedAgentId(saved.id);
      pushToast(
        editingAgent
          ? `Updated role ${saved.display_name}`
          : `Created role ${saved.display_name}`
      );
    },
  });

  const discoveryModeMutation = useMutation({
    mutationFn: ({
      agentId,
      discoveryMode,
    }: {
      agentId: string;
      discoveryMode: DiscoveryMode;
    }) =>
      api.patch<AgentDTO>(`/api/v1/agents/${agentId}`, {
        discovery_mode: discoveryMode,
      }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      void queryClient.invalidateQueries({ queryKey: ["machines"] });
      pushToast(
        `Discovery mode set to ${
          updated.discovery_mode === "lazy_bm25" ? "Lazy BM25" : "Direct"
        }`
      );
    },
    onError: (err) => {
      pushToast(
        err instanceof Error ? err.message : "Failed to update discovery mode",
        "destructive"
      );
    },
  });

  if (machinesQuery.isLoading) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">
          Access &amp; Roles
        </h1>
        <div className="flex flex-col gap-4 lg:flex-row">
          <Skeleton className="h-96 w-full lg:w-80" />
          <Skeleton className="h-96 flex-1" />
        </div>
      </div>
    );
  }

  if (machinesQuery.isError) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">
          Access &amp; Roles
        </h1>
        <Card className="border-destructive/40">
          <CardContent className="flex items-center justify-between gap-4 p-4">
            <div className="flex items-center gap-2 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                {machinesQuery.error instanceof Error
                  ? machinesQuery.error.message
                  : "Failed to load client devices."}
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void machinesQuery.refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {inRouter && <NewDeviceParamBridge onTrigger={handleNewDeviceParam} />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Access &amp; Roles
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            <strong>Client Devices</strong> are security profiles for each computer (Kill Switch, IP allowlist, PHI clearance).{" "}
            <strong>Access Roles</strong> are reusable permission profiles — <em>not</em> built-in AI personas. Connect your own AI client (Claude Code, Codex, Cursor, Antigravity) using one role token.
          </p>
        </div>
      </div>

      {/* Single-Connection Note */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary/5 px-4 py-3 text-sm text-foreground">
        <div className="flex items-center gap-2.5">
          <Info className="h-4 w-4 shrink-0 text-primary" />
          <span>
            Most researchers only connect <strong>Full Researcher</strong> once in{" "}
            <strong>Connect Agent</strong>. The other 3 are optional restricted roles for local PHI curation, blind peer review, or read-only Q&amp;A.
          </span>
        </div>
        <SafeLink
          to="/snippets"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent"
        >
          Go to Connect Agent
          <ArrowRight className="h-3.5 w-3.5" />
        </SafeLink>
      </div>

      {/* Global Active Connections / Tokens Overview (collapsed by default to keep workspace above the fold) */}
      <ConnectedAgentsPanel
        defaultCollapsed
        onSelectDeviceRole={(machineId, agentId) => {
          setSelectedMachineId(machineId);
          setSelectedAgentId(agentId);
          setScopeView("agents");
          setActiveTab("tokens");
        }}
      />

      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        {machinesCollapsed ? (
          <aside
            aria-label="Collapsed client devices sidebar"
            className="flex shrink-0 items-center gap-2 rounded-lg border border-border bg-card p-1.5 lg:w-12 lg:flex-col"
          >
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
              aria-label="Expand client devices sidebar"
              title="Expand client devices sidebar"
              onClick={() => setMachinesSidebarCollapsed(false)}
            >
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            </Button>
            <div className="hidden h-px w-6 bg-border lg:block" />
            <div className="flex items-center gap-1 lg:flex-col">
              {machines.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  title={`${m.display_name} (${m.enabled ? "Active" : "Killed"})`}
                  aria-label={`Select device ${m.display_name}`}
                  onClick={() => {
                    setSelectedMachineId(m.id);
                    setScopeView("agents");
                  }}
                  className={cn(
                    "relative flex h-8 w-8 items-center justify-center rounded-md border transition-colors",
                    m.id === selectedMachine?.id
                      ? "border-primary bg-accent text-foreground"
                      : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  <Laptop className="h-3.5 w-3.5" aria-hidden="true" />
                  <span
                    className={cn(
                      "absolute right-1 top-1 h-1.5 w-1.5 rounded-full",
                      m.enabled ? "bg-success-fill" : "bg-danger-fill"
                    )}
                  />
                </button>
              ))}
            </div>
          </aside>
        ) : (
          <MachinesSidebar
            machines={machines}
            selectedMachineId={selectedMachine?.id ?? null}
            onSelectMachine={(id) => {
              setSelectedMachineId(id);
              setScopeView("agents");
            }}
            onToggleKillSwitch={async (m) => {
              await killSwitchMutation.mutateAsync(m);
            }}
            onSaveCidrs={async (machineId, cidrs) => {
              await cidrMutation.mutateAsync({ machineId, cidrs });
            }}
            onCreateMachine={async (payload) => {
              await createMachineMutation.mutateAsync(payload);
            }}
            isSavingKillSwitch={killSwitchMutation.isPending}
            isSavingCidrs={cidrMutation.isPending}
            isCreatingMachine={createMachineMutation.isPending}
            autoOpenCreate={autoOpenNewDevice}
            onAutoOpenCreateHandled={handleAutoOpenCreateHandled}
            onCollapse={() => setMachinesSidebarCollapsed(true)}
          />
        )}

        <div className="min-w-0 flex-1 space-y-4">
          {!selectedMachine ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-2 p-10 text-center">
                <Bot className="h-8 w-8 text-muted-foreground" />
                <p className="text-sm font-medium">No client device selected</p>
                <p className="text-xs text-muted-foreground">
                  Add a client device in the sidebar to manage role tokens and
                  tool permissions.
                </p>
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold">
                    {selectedMachine.display_name}
                  </span>
                  <code className="font-mono text-xs text-muted-foreground">
                    {selectedMachine.slug}
                  </code>
                  <Status tone={selectedMachine.enabled ? "success" : "danger"}>
                    {selectedMachine.enabled ? "Active" : "Killed"}
                  </Status>
                </div>

                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <div
                    role="tablist" onKeyDown={moveAndSelect}
                    aria-label="Client device view"
                    className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={scopeView === "agents"}
                      tabIndex={scopeView === "agents" ? 0 : -1}
                      onClick={() => setScopeView("agents")}
                      className={cn(
                        "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                        scopeView === "agents"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      Roles ({machineAgents.length})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={scopeView === "machine_ceiling"}
                      tabIndex={scopeView === "machine_ceiling" ? 0 : -1}
                      onClick={() => setScopeView("machine_ceiling")}
                      className={cn(
                        "inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition-colors",
                        scopeView === "machine_ceiling"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <span>Machine Ceiling</span>
                    </button>
                  </div>
                  <InfoTooltip
                    title="Machine Ceiling"
                    content="Sets an upper bound on upstream MCP servers across every role on this client device. Even if a role allows a server, a device-level deny locks it."
                    side="bottom"
                  />

                  <select
                    aria-label={`PHI clearance tier for ${selectedMachine.display_name}`}
                    value={String((selectedMachine as Record<string, unknown>).clearance_tier ?? "cloud")}
                    onChange={async (e) => {
                      const next = e.target.value;
                      if (next === "local-only" || next === "hipaa-baa-verified") {
                        const ok = await askToConfirm({
                          title: `Allow raw PHI access on ${selectedMachine.display_name}?`,
                          body: `Setting clearance to "${next}" allows agents on this device to read restricted-phi datasets.`,
                          confirmLabel: "Allow PHI access",
                          danger: true,
                        });
                        if (!ok) return;
                      }
                      void studioApi
                        .patch(`/machines/${selectedMachine.id}/clearance`, {
                          clearance_tier: next,
                        })
                        .then(() => {
                          pushToast(`PHI clearance set to ${next}`);
                          void queryClient.invalidateQueries({ queryKey: ["machines"] });
                        })
                        .catch((err) =>
                          pushToast(
                            formatErrorMessage(err, "Failed to update clearance"),
                            "destructive"
                          )
                        );
                    }}
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                  >
                    <option value="cloud">Clearance: Cloud (no raw PHI)</option>
                    <option value="zdr">Clearance: Zero-Data-Retention (ZDR)</option>
                    <option value="local-only">Clearance: Local-Only (raw PHI ok)</option>
                    <option value="hipaa-baa-verified">Clearance: HIPAA BAA Verified</option>
                  </select>
                  <InfoTooltip
                    title="Device PHI Clearance"
                    content="Controls whether agents on this device can access restricted-phi datasets. Cloud and ZDR block raw PHI; Local-Only and HIPAA BAA Verified allow it."
                    side="bottom"
                  />

                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setEditingAgent(null);
                      setAgentModalOpen(true);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    New Custom Role
                  </Button>
                </div>
              </div>

              {scopeView === "machine_ceiling" ? (
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center gap-2">
                      <CardTitle className="text-base">
                        Machine Ceiling Rules — {selectedMachine.display_name}
                      </CardTitle>
                      <InfoTooltip
                        title="Upper Bound Across Roles"
                        content="Deny rules here apply to every role token on this device and cannot be overridden by individual role settings."
                        side="top"
                      />
                    </div>
                  </CardHeader>
                  <CardContent>
                    <PermissionMatrix
                      scopeType="machine"
                      scopeId={selectedMachine.id}
                    />
                  </CardContent>
                </Card>
              ) : machineAgents.length === 0 ? (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center gap-3 p-10 text-center">
                    <Bot className="h-8 w-8 text-muted-foreground" />
                    <div className="space-y-1">
                      <p className="text-sm font-medium">
                        No roles on {selectedMachine.display_name}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Create an agent role (e.g. lead-researcher) to issue
                        tokens and configure tool permissions.
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        setEditingAgent(null);
                        setAgentModalOpen(true);
                      }}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Create First Agent
                    </Button>
                  </CardContent>
                </Card>
              ) : (
                <>
                  {/* Primary vs Optional Restricted Access Roles */}
                  {(() => {
                    const primaryRoles = machineAgents.filter(
                      (a) => isPrimaryRole(a.slug) || !isRestrictedRole(a.slug)
                    );
                    const restrictedRoles = machineAgents.filter((a) => isRestrictedRole(a.slug));
                    const renderRolePill = (agent: AgentDTO) => {
                      const active = agent.id === selectedAgent?.id;
                      const primary = isPrimaryRole(agent.slug);
                      const tokenCount = agent.active_token_count ?? 0;
                      const label = getRoleDisplayName(agent.slug, agent.display_name);
                      return (
                        <button
                          key={agent.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          tabIndex={active || (!selectedAgent && agent === machineAgents[0]) ? 0 : -1}
                          onClick={() => setSelectedAgentId(agent.id)}
                          title={getRoleSubtitle(agent.slug) ?? undefined}
                          className={cn(
                            "flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors",
                            active
                              ? "border-primary bg-accent/60 font-medium text-foreground"
                              : "border-border bg-card text-muted-foreground hover:bg-accent/30 hover:text-foreground"
                          )}
                        >
                          <span
                            className={cn(
                              "h-2 w-2 shrink-0 rounded-full",
                              agent.enabled
                                ? tokenCount > 0
                                  ? "bg-success-fill"
                                  : "bg-muted-foreground/40"
                                : "bg-danger-fill"
                            )}
                          />
                          <span>{label}</span>
                          {primary && <Tag>Default</Tag>}
                          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                            {tokenCount > 0 ? `${tokenCount} active` : "unused"}
                          </span>
                        </button>
                      );
                    };
                    return (
                      <div className="space-y-3" role="tablist" onKeyDown={moveAndSelect} aria-label="Roles on client device">
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                            Primary Access Role
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {primaryRoles.map(renderRolePill)}
                          </div>
                        </div>
                        {restrictedRoles.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                              <span className="font-semibold uppercase tracking-wider">
                                Optional Restricted Roles
                              </span>
                              <span>
                                — only needed for a separate local-PHI model, blind peer reviewer, or read-only Q&amp;A token
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {restrictedRoles.map(renderRolePill)}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {selectedAgent && (
                    <Card>
                      <CardHeader className="space-y-3 border-b border-border pb-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <CardTitle className="text-lg">
                                {getRoleDisplayName(selectedAgent.slug, selectedAgent.display_name)}
                              </CardTitle>
                              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                                {selectedAgent.slug}
                              </code>
                              {selectedAgent.slug === "lead-researcher" && (
                                <Tag>
                                  Default (All-in-One)
                                </Tag>
                              )}
                              {SCOPED_ROLE_SLUGS.has(selectedAgent.slug) && (
                                <Tag>
                                  Optional Restricted Role
                                </Tag>
                              )}
                              {!selectedAgent.enabled && (
                                <Status tone="danger">Disabled</Status>
                              )}
                            </div>

                            {ROLE_DESCRIPTIONS[selectedAgent.slug] && (
                              <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
                                {ROLE_DESCRIPTIONS[selectedAgent.slug]}
                              </p>
                            )}

                            <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                              <span className="inline-flex items-center gap-1">
                                <Clock className="h-3.5 w-3.5" />
                                Last seen:{" "}
                                {formatRelativeTime(selectedAgent.last_seen_at)}
                              </span>
                              <span>
                                {selectedAgent.effective_server_count} upstream
                                servers · {selectedAgent.effective_tool_count}{" "}
                                upstream tools
                              </span>
                              <span>
                                {selectedAgent.active_token_count} active{" "}
                                {selectedAgent.active_token_count === 1
                                  ? "token"
                                  : "tokens"}
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <div className="flex items-center gap-1.5">
                              <div
                                role="group"
                                aria-label="Discovery mode"
                                className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5"
                              >
                                <button
                                  type="button"
                                  disabled={discoveryModeMutation.isPending}
                                  aria-pressed={
                                    selectedAgent.discovery_mode === "direct"
                                  }
                                  onClick={() => {
                                    if (
                                      selectedAgent.discovery_mode !== "direct"
                                    ) {
                                      discoveryModeMutation.mutate({
                                        agentId: selectedAgent.id,
                                        discoveryMode: "direct",
                                      });
                                    }
                                  }}
                                  className={cn(
                                    "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                                    selectedAgent.discovery_mode === "direct"
                                      ? "bg-background text-foreground shadow-xs"
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  Direct <span className="hidden font-normal opacity-75 sm:inline">· All tools</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={discoveryModeMutation.isPending}
                                  aria-pressed={
                                    selectedAgent.discovery_mode === "lazy_bm25"
                                  }
                                  onClick={() => {
                                    if (
                                      selectedAgent.discovery_mode !==
                                      "lazy_bm25"
                                    ) {
                                      discoveryModeMutation.mutate({
                                        agentId: selectedAgent.id,
                                        discoveryMode: "lazy_bm25",
                                      });
                                    }
                                  }}
                                  className={cn(
                                    "inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition-colors",
                                    selectedAgent.discovery_mode === "lazy_bm25"
                                      ? "bg-background text-foreground shadow-xs"
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  <Sparkles className="h-3 w-3" />
                                  Lazy BM25 <span className="hidden font-normal opacity-75 sm:inline">· Search</span>
                                </button>
                              </div>
                              <InfoTooltip
                                title="Direct vs Lazy BM25"
                                content="Direct exposes every allowed tool immediately (best for small toolsets). Lazy BM25 hides tools behind a search tool to save context window tokens when you attach many upstream MCP servers."
                                side="bottom"
                              />
                            </div>

                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setEditingAgent(selectedAgent);
                                setAgentModalOpen(true);
                              }}
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              Edit Role
                            </Button>
                          </div>
                        </div>

                        {(selectedAgent.pinned_tools.length > 0 ||
                          selectedAgent.discovery_mode === "lazy_bm25") && (
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="inline-flex items-center gap-1 text-muted-foreground">
                              <Pin className="h-3 w-3" />
                              Pinned tools:
                            </span>
                            {selectedAgent.pinned_tools.length === 0 ? (
                              <span className="text-muted-foreground">None</span>
                            ) : (
                              selectedAgent.pinned_tools.map((toolName) => (
                                <Tag key={toolName} className="font-mono">
                                  {toolName}
                                </Tag>
                              ))
                            )}
                          </div>
                        )}

                        <div
                          role="tablist" onKeyDown={moveAndSelect}
                          aria-label="Agent configuration tabs"
                          className="flex gap-2 pt-1"
                        >
                          <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === "matrix"}
                            tabIndex={activeTab === "matrix" ? 0 : -1}
                            onClick={() => setActiveTab("matrix")}
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                              activeTab === "matrix"
                                ? "bg-primary text-primary-foreground"
                                : "bg-muted/50 text-muted-foreground hover:text-foreground"
                            )}
                          >
                            <Shield className="h-3.5 w-3.5" />
                            Permissions Matrix
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === "tokens"}
                            tabIndex={activeTab === "tokens" ? 0 : -1}
                            onClick={() => setActiveTab("tokens")}
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                              activeTab === "tokens"
                                ? "bg-primary text-primary-foreground"
                                : "bg-muted/50 text-muted-foreground hover:text-foreground"
                            )}
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                            Tokens ({selectedAgent.active_token_count})
                          </button>
                        </div>
                      </CardHeader>

                      <CardContent className="pt-4">
                        {activeTab === "matrix" ? (
                          <PermissionMatrix
                            scopeType="agent"
                            scopeId={selectedAgent.id}
                            agentSlug={selectedAgent.slug}
                          />
                        ) : (
                          <TokensTab
                            agentId={selectedAgent.id}
                            agentDisplayName={selectedAgent.display_name}
                          />
                        )}
                      </CardContent>
                    </Card>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>

      <AgentFormModal
        open={agentModalOpen}
        editingAgent={editingAgent}
        machineName={selectedMachine?.display_name ?? ""}
        isSubmitting={saveAgentMutation.isPending}
        onClose={() => {
          setAgentModalOpen(false);
          setEditingAgent(null);
        }}
        onSubmit={async (payload) => {
          await saveAgentMutation.mutateAsync(payload);
        }}
      />
    </div>
  );
}

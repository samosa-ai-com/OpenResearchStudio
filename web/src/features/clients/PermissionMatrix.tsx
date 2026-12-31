import { useMemo, useState } from "react";
import { Link, useInRouterContext } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Lock,
  MessageSquare,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Wrench,
  XCircle,
} from "lucide-react";
import { ApiClientError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Badge } from "@/components/ui/badge";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { agentPrompts } from "@/features/studio/agentPrompts";
import { studioApi } from "@/features/studio/studioApi";
import {
  applyOptimisticCapabilityToggle,
  applyOptimisticServerMode,
  buildRulesFromServerItems,
  buildRulesForMode,
  deriveServerMode,
  getCapabilityKey,
  type AccessRuleBatchReplaceRequest,
  type AccessRuleBatchReplaceResponse,
  type AccessRuleInputDTO,
  type MatrixCapabilityItemDTO,
  type MatrixServerEntryDTO,
  type PermissionMatrixResponseDTO,
} from "./utils";

interface RoleToolEntry {
  name: string;
  full_name: string;
  group: "project_research" | "system_config" | string;
  description: string;
  roles: Record<string, boolean>;
}

interface RoleToolsMatrixResponse {
  roles: string[];
  groups: {
    project_research: RoleToolEntry[];
    system_config: RoleToolEntry[];
  };
  tools: RoleToolEntry[];
}

interface PermissionMatrixProps {
  scopeType: "agent" | "machine";
  scopeId: string;
  agentSlug?: string;
}

interface UpdateRulesVariables {
  serverId: string;
  rules: AccessRuleInputDTO[];
  expectedPolicyVersion: number;
  optimisticUpdate: (server: MatrixServerEntryDTO) => MatrixServerEntryDTO;
}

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

export function PermissionMatrix({
  scopeType,
  scopeId,
  agentSlug,
}: PermissionMatrixProps) {
  const queryClient = useQueryClient();
  const [expandedServers, setExpandedServers] = useState<
    Record<string, boolean>
  >({});

  const [builtinFilter, setBuiltinFilter] = useState("");
  const [builtinAccessFilter, setBuiltinAccessFilter] = useState<
    "all" | "allowed" | "denied"
  >("all");
  const [researchOpen, setResearchOpen] = useState(true);
  const [systemOpen, setSystemOpen] = useState(true);

  const queryKey = ["rules-matrix", scopeType, scopeId] as const;

  const matrixQuery = useQuery({
    queryKey,
    queryFn: () =>
      api.get<PermissionMatrixResponseDTO>("/api/v1/rules/matrix", {
        query: { scope_type: scopeType, scope_id: scopeId },
      }),
  });

  const roleToolsQuery = useQuery({
    queryKey: ["studio", "role-tools"],
    queryFn: () => studioApi.get<RoleToolsMatrixResponse>("/role-tools"),
    enabled: scopeType === "agent",
    staleTime: 60_000,
  });

  const saveRulesMutation = useMutation({
    mutationFn: ({
      serverId,
      rules,
      expectedPolicyVersion,
    }: UpdateRulesVariables) => {
      const body: AccessRuleBatchReplaceRequest = {
        expected_policy_version: expectedPolicyVersion,
        server_id: serverId,
        rules,
      };
      return api.put<AccessRuleBatchReplaceResponse>(
        `/api/v1/rules/${scopeType}/${scopeId}`,
        body
      );
    },
    onMutate: async (variables) => {
      await queryClient.cancelQueries({ queryKey });
      const previous =
        queryClient.getQueryData<PermissionMatrixResponseDTO>(queryKey);

      if (previous) {
        queryClient.setQueryData<PermissionMatrixResponseDTO>(queryKey, {
          ...previous,
          servers: previous.servers.map((srv) =>
            srv.server_id === variables.serverId
              ? variables.optimisticUpdate(srv)
              : srv
          ),
        });
      }

      return { previous };
    },
    onSuccess: (res) => {
      queryClient.setQueryData<PermissionMatrixResponseDTO>(
        queryKey,
        (curr) => {
          if (!curr) return curr;
          return {
            ...curr,
            policy_version: res.policy_version,
          };
        }
      );
      void queryClient.invalidateQueries({ queryKey: ["rules-matrix"] });
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      void queryClient.invalidateQueries({ queryKey: ["machines"] });
      pushToast("Permissions updated");
    },
    onError: (err, _variables, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKey, context.previous);
      }
      if (err instanceof ApiClientError && err.status === 409) {
        void queryClient.invalidateQueries({ queryKey });
        pushToast(
          "Policy version conflict — refreshed latest permissions",
          "destructive"
        );
        return;
      }
      pushToast(
        err instanceof Error ? err.message : "Failed to save permissions",
        "destructive"
      );
    },
  });

  function toggleExpanded(serverId: string) {
    setExpandedServers((prev) => ({
      ...prev,
      [serverId]: !prev[serverId],
    }));
  }

  function handleModeChange(
    server: MatrixServerEntryDTO,
    nextMode: "denied" | "all_tools"
  ) {
    const matrix = matrixQuery.data;
    if (!matrix) return;
    if (scopeType === "agent" && server.machine_ceiling_blocked) return;

    const rules = buildRulesForMode(server.server_id, nextMode);
    saveRulesMutation.mutate({
      serverId: server.server_id,
      rules,
      expectedPolicyVersion: matrix.policy_version,
      optimisticUpdate: (srv) => applyOptimisticServerMode(srv, nextMode),
    });
  }

  function handleCapabilityToggle(
    server: MatrixServerEntryDTO,
    capType: "tool" | "resource" | "prompt",
    item: MatrixCapabilityItemDTO
  ) {
    const matrix = matrixQuery.data;
    if (!matrix) return;
    if (item.locked_by_machine_ceiling) return;

    const targetKey = getCapabilityKey(capType, item);
    if (!targetKey) return;

    const nextAllowed = !item.agent_allowed;
    const optimisticServer = applyOptimisticCapabilityToggle(
      server,
      capType,
      targetKey,
      nextAllowed
    );
    const rules = buildRulesFromServerItems(optimisticServer);

    saveRulesMutation.mutate({
      serverId: server.server_id,
      rules,
      expectedPolicyVersion: matrix.policy_version,
      optimisticUpdate: () => optimisticServer,
    });
  }

  const effectiveRoleSlug = agentSlug ?? "";
  const isKnownStudioRole = Boolean(
    roleToolsQuery.data?.roles?.includes(effectiveRoleSlug)
  );

  const filteredBuiltin = useMemo(() => {
    const groups = roleToolsQuery.data?.groups;
    if (!groups) {
      return { projectResearch: [], systemConfig: [], allowedCount: 0, totalCount: 0 };
    }
    const q = builtinFilter.trim().toLowerCase();
    const matches = (tool: RoleToolEntry) => {
      const allowed = Boolean(tool.roles?.[effectiveRoleSlug]);
      if (builtinAccessFilter === "allowed" && !allowed) return false;
      if (builtinAccessFilter === "denied" && allowed) return false;
      if (!q) return true;
      return (
        tool.name.toLowerCase().includes(q) ||
        tool.full_name.toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q)
      );
    };

    const all = [
      ...(groups.project_research ?? []),
      ...(groups.system_config ?? []),
    ];
    const allowedCount = all.filter((t) =>
      Boolean(t.roles?.[effectiveRoleSlug])
    ).length;

    return {
      projectResearch: (groups.project_research ?? []).filter(matches),
      systemConfig: (groups.system_config ?? []).filter(matches),
      allowedCount,
      totalCount: all.length,
    };
  }, [roleToolsQuery.data, effectiveRoleSlug, builtinFilter, builtinAccessFilter]);

  const matrix = matrixQuery.data;

  return (
    <div className="space-y-6">
      {/* Built-in OpenResearchStudio Tools Matrix (always visible for role agents) */}
      {scopeType === "agent" && (
        <section
          aria-label="Built-in OpenResearchStudio Tools"
          className="space-y-3"
          data-testid="builtin-role-tools-matrix"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  Built-in OpenResearchStudio Tools
                </h3>
                <InfoTooltip
                  title="Role-Scoped Built-in Tools"
                  content="Every built-in studio__* tool is governed by the role's deny-by-default allowlist. Lead Researcher can run both research and Studio config tools; scoped roles remain least-privilege."
                  side="top"
                />
                {roleToolsQuery.data && (
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {filteredBuiltin.allowedCount}/{filteredBuiltin.totalCount}{" "}
                    allowed
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {effectiveRoleSlug && !isKnownStudioRole && roleToolsQuery.data
                  ? `Custom agent "${effectiveRoleSlug}" is deny-by-default for built-in studio__* tools. Use the 4 built-in roles for Studio workflows.`
                  : `Effective built-in access for ${effectiveRoleSlug || "this role"}.`}
              </p>
            </div>

            {roleToolsQuery.data && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={builtinFilter}
                    onChange={(e) => setBuiltinFilter(e.target.value)}
                    placeholder="Filter tools..."
                    aria-label="Filter built-in studio tools"
                    className="h-8 w-44 rounded-md border border-input bg-background pl-8 pr-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
                <div
                  role="group"
                  aria-label="Filter by access status"
                  className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-[11px]"
                >
                  {(
                    [
                      { id: "all", label: "All" },
                      { id: "allowed", label: "Allowed" },
                      { id: "denied", label: "Denied" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={builtinAccessFilter === opt.id}
                      onClick={() => setBuiltinAccessFilter(opt.id)}
                      className={cn(
                        "rounded px-2 py-1 font-medium transition-colors",
                        builtinAccessFilter === opt.id
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {roleToolsQuery.isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : roleToolsQuery.isError ? (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                Could not load built-in Studio tool permissions (
                {roleToolsQuery.error instanceof Error
                  ? roleToolsQuery.error.message
                  : "unavailable"}
                ).
              </span>
            </div>
          ) : (
            <div className="space-y-2.5">
              <BuiltinToolGroup
                title="Project & Research Tools"
                icon={<Sparkles className="h-3.5 w-3.5 text-primary" />}
                tools={filteredBuiltin.projectResearch}
                roleSlug={effectiveRoleSlug}
                open={researchOpen}
                onToggle={() => setResearchOpen((v) => !v)}
              />
              <BuiltinToolGroup
                title="Studio System Config Tools"
                icon={<Settings2 className="h-3.5 w-3.5 text-muted-foreground" />}
                tools={filteredBuiltin.systemConfig}
                roleSlug={effectiveRoleSlug}
                open={systemOpen}
                onToggle={() => setSystemOpen((v) => !v)}
              />
            </div>
          )}
        </section>
      )}

      {/* Upstream MCP Server Permissions */}
      <section aria-label="Upstream MCP Server Permissions" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-foreground">
              Upstream MCP Server Permissions
            </h3>
            <p className="text-xs text-muted-foreground">
              {scopeType === "machine"
                ? "Device ceiling rules cap all roles on this device."
                : "Deny-by-default for external MCP servers. Machine ceiling locks cannot be overridden by a role."}
            </p>
          </div>
          {matrix && (
            <span className="font-mono text-xs text-muted-foreground">
              policy v{matrix.policy_version}
            </span>
          )}
        </div>

        {matrixQuery.isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : matrixQuery.isError ? (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>
              {matrixQuery.error instanceof Error
                ? matrixQuery.error.message
                : "Failed to load permission matrix."}
            </span>
          </div>
        ) : !matrix || matrix.servers.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2.5 rounded-lg border border-dashed border-border p-7 text-center">
            <ShieldCheck className="h-6 w-6 text-muted-foreground" />
            <div className="space-y-1">
              <p className="text-sm font-medium">
                No upstream MCP servers configured
              </p>
              <p className="max-w-md text-xs text-muted-foreground">
                Built-in OpenResearchStudio tools above work right out of the
                box. Add external MCP servers only when you want extra tools
                behind this gateway.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <SafeLink
                to="/servers"
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
              >
                Open Upstream MCP Tools
              </SafeLink>
              <AgentPromptButton
                prompt={agentPrompts.addUpstreamServer()}
                label="Ask Agent to Add Server"
                size="xs"
                testId="matrix-empty-ask-agent-add-server"
              />
            </div>
          </div>
        ) : (
          <div className="space-y-2" data-testid="permission-matrix-accordion">
            {matrix.servers.map((server) => {
              const isExpanded = Boolean(expandedServers[server.server_id]);
              const derived = deriveServerMode(server);
              const isCeilingBlocked =
                scopeType === "agent" && server.machine_ceiling_blocked;
              const totalCapabilities =
                server.tools.length +
                server.resources.length +
                server.prompts.length;

              return (
                <div
                  key={server.server_id}
                  data-testid={`matrix-server-${server.server_slug}`}
                  className={cn(
                    "overflow-hidden rounded-lg border bg-card transition-colors",
                    isCeilingBlocked
                      ? "border-border/70 opacity-90"
                      : "border-border"
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => toggleExpanded(server.server_id)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                      )}
                      <span
                        className={cn(
                          "h-2 w-2 shrink-0 rounded-full",
                          server.health_state === "healthy"
                            ? "bg-status-healthy"
                            : server.health_state === "degraded"
                              ? "bg-status-degraded"
                              : server.health_state === "failed"
                                ? "bg-status-failed"
                                : "bg-muted-foreground/50"
                        )}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium">
                            {server.server_display_name}
                          </span>
                          <code className="font-mono text-xs text-muted-foreground">
                            {server.server_slug}
                          </code>
                          {!server.server_enabled && (
                            <Badge
                              variant="outline"
                              className="px-1.5 py-0 text-[10px]"
                            >
                              Disabled
                            </Badge>
                          )}
                          {isCeilingBlocked && (
                            <Badge
                              variant="outline"
                              className="border-amber-500/40 bg-amber-500/10 px-1.5 py-0 text-[10px] text-amber-700 dark:text-amber-300"
                              title="Denied by parent device ceiling"
                            >
                              <Lock className="h-3 w-3" />
                              Machine Ceiling
                            </Badge>
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          {derived.allowedTools}/{derived.totalTools} tools
                          {server.resources.length > 0
                            ? ` · ${server.allowed_resource_count}/${server.resources.length} resources`
                            : ""}
                          {server.prompts.length > 0
                            ? ` · ${server.allowed_prompt_count}/${server.prompts.length} prompts`
                            : ""}
                        </p>
                      </div>
                    </button>

                    <div
                      role="group"
                      aria-label={`Permission mode for ${server.server_display_name}`}
                      className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5"
                    >
                      <button
                        type="button"
                        disabled={isCeilingBlocked}
                        aria-pressed={derived.mode === "denied"}
                        onClick={() => handleModeChange(server, "denied")}
                        className={cn(
                          "rounded px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                          derived.mode === "denied"
                            ? "bg-destructive/15 text-destructive shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        Denied
                      </button>
                      <button
                        type="button"
                        disabled={isCeilingBlocked}
                        aria-pressed={derived.mode === "all_tools"}
                        onClick={() => handleModeChange(server, "all_tools")}
                        className={cn(
                          "rounded px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                          derived.mode === "all_tools"
                            ? "bg-status-healthy/15 text-status-healthy shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        All Tools
                      </button>
                      <button
                        type="button"
                        disabled={isCeilingBlocked}
                        aria-pressed={derived.mode === "custom"}
                        onClick={() => {
                          if (!isExpanded) toggleExpanded(server.server_id);
                        }}
                        className={cn(
                          "rounded px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                          derived.mode === "custom"
                            ? "bg-primary/15 text-primary shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        Custom {derived.allowedTools}/{derived.totalTools}
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="space-y-4 border-t border-border bg-muted/20 px-4 py-3">
                      {totalCapabilities === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          No tools, resources, or prompts discovered yet for
                          this server.
                        </p>
                      ) : null}

                      {server.tools.length > 0 && (
                        <CapabilitySection
                          title="Tools"
                          icon={<Wrench className="h-3.5 w-3.5" />}
                          capType="tool"
                          items={server.tools}
                          onToggle={(item) =>
                            handleCapabilityToggle(server, "tool", item)
                          }
                        />
                      )}

                      {server.resources.length > 0 && (
                        <CapabilitySection
                          title="Resources"
                          icon={<FileCode2 className="h-3.5 w-3.5" />}
                          capType="resource"
                          items={server.resources}
                          onToggle={(item) =>
                            handleCapabilityToggle(server, "resource", item)
                          }
                        />
                      )}

                      {server.prompts.length > 0 && (
                        <CapabilitySection
                          title="Prompts"
                          icon={<MessageSquare className="h-3.5 w-3.5" />}
                          capType="prompt"
                          items={server.prompts}
                          onToggle={(item) =>
                            handleCapabilityToggle(server, "prompt", item)
                          }
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function BuiltinToolGroup({
  title,
  icon,
  tools,
  roleSlug,
  open,
  onToggle,
}: {
  title: string;
  icon: React.ReactNode;
  tools: RoleToolEntry[];
  roleSlug: string;
  open: boolean;
  onToggle: () => void;
}) {
  const allowedCount = tools.filter((t) => Boolean(t.roles?.[roleSlug])).length;

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/30"
      >
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
          {open ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          )}
          {icon}
          <span>{title}</span>
          <span className="font-mono text-[11px] font-normal text-muted-foreground">
            ({allowedCount}/{tools.length} allowed)
          </span>
        </div>
      </button>

      {open && (
        <div className="border-t border-border">
          {tools.length === 0 ? (
            <p className="px-3.5 py-3 text-xs text-muted-foreground">
              No tools match the current filter.
            </p>
          ) : (
            <div className="divide-y divide-border/70">
              {tools.map((tool) => {
                const allowed = Boolean(tool.roles?.[roleSlug]);
                return (
                  <div
                    key={tool.full_name}
                    className="flex items-start justify-between gap-4 px-3.5 py-2 text-xs hover:bg-muted/20"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <code className="font-mono text-xs font-medium text-foreground">
                        {tool.full_name}
                      </code>
                      {tool.description && (
                        <p className="text-[11px] leading-snug text-muted-foreground">
                          {tool.description}
                        </p>
                      )}
                    </div>
                    {allowed ? (
                      <Badge
                        variant="healthy"
                        className="shrink-0 px-2 py-0 text-[10px]"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        Allowed
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="shrink-0 border-rose-500/30 bg-rose-500/5 px-2 py-0 text-[10px] text-rose-600 dark:text-rose-400"
                      >
                        <XCircle className="h-3 w-3" />
                        Denied
                      </Badge>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface CapabilitySectionProps {
  title: string;
  icon: React.ReactNode;
  capType: "tool" | "resource" | "prompt";
  items: MatrixCapabilityItemDTO[];
  onToggle: (item: MatrixCapabilityItemDTO) => void;
}

function CapabilitySection({
  title,
  icon,
  capType,
  items,
  onToggle,
}: CapabilitySectionProps) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {icon}
        <span>{title}</span>
        <span className="font-mono text-[11px]">({items.length})</span>
      </div>
      <div className="divide-y divide-border/70 rounded-md border border-border bg-card">
        {items.map((item) => {
          const key = getCapabilityKey(capType, item);
          const locked = item.locked_by_machine_ceiling;
          const checked = locked ? false : item.agent_allowed;

          return (
            <label
              key={key}
              className={cn(
                "flex items-start justify-between gap-3 px-3 py-2 text-xs",
                locked
                  ? "cursor-not-allowed bg-muted/30 opacity-75"
                  : "cursor-pointer hover:bg-muted/20"
              )}
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={locked}
                  aria-label={`Allow ${capType} ${key}`}
                  onChange={() => onToggle(item)}
                  className="mt-0.5 h-4 w-4 rounded border-input disabled:cursor-not-allowed"
                />
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <code className="font-mono text-xs font-medium text-foreground">
                      {key}
                    </code>
                    {item.is_aliased && item.exposed_name && (
                      <span className="font-mono text-[11px] text-muted-foreground">
                        → {item.exposed_name}
                      </span>
                    )}
                    {item.is_template && (
                      <Badge
                        variant="outline"
                        className="px-1.5 py-0 text-[10px]"
                      >
                        Template
                      </Badge>
                    )}
                  </div>
                  {item.description && (
                    <p className="line-clamp-2 text-[11px] text-muted-foreground">
                      {item.description}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {item.destructive_hint && (
                  <Badge
                    variant="failed"
                    className="px-1.5 py-0 text-[10px]"
                    title="Tool is annotated as destructive"
                  >
                    <AlertTriangle className="h-3 w-3" />
                    Destructive
                  </Badge>
                )}
                {item.read_only_hint && (
                  <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                    Read-only
                  </Badge>
                )}
                {locked && (
                  <span
                    className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300"
                    title="Locked by machine ceiling"
                    aria-label={`Locked by machine ceiling for ${key}`}
                  >
                    <Lock className="h-3 w-3" />
                    Locked
                  </span>
                )}
              </div>
            </label>
          );
        })}
      </div>
    </div>
  );
}

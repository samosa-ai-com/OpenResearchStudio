import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Info,
  Laptop,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { api, ApiClientError, type ApiSchemas } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { ConnectedAgentsPanel } from "@/features/clients/ConnectedAgentsPanel";
import {
  OS_HINT_LABELS,
  parseCidrInput,
  slugify,
  type MachineDTO,
  type OsHint,
} from "@/features/clients/utils";
import { SnippetViewer } from "./SnippetViewer";

export {
  SnippetDrawer,
  SnippetModal,
  type SnippetDrawerProps,
} from "./SnippetDrawer";
export { SnippetViewer, type SnippetViewerProps } from "./SnippetViewer";

type AgentListResponse = ApiSchemas["AgentListResponse"];

function getInitialAgentIdFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  return params.get("agent_id");
}

function RoleTooltipContent() {
  return (
    <div className="space-y-1.5">
      <div>
        <strong className="text-popover-foreground">Lead Researcher:</strong>{" "}
        Primary all-in-one role with full access to research workflows,
        datasets, skills, and Studio settings.
      </div>
      <div>
        <strong className="text-popover-foreground">
          Independent Reviewer:
        </strong>{" "}
        Read-focused peer-review role for auditing manuscripts, numbers, and
        adding comments.
      </div>
      <div>
        <strong className="text-popover-foreground">Advisory Q&amp;A:</strong>{" "}
        Read-only helper for answering questions over project context, papers,
        and memory.
      </div>
      <div>
        <strong className="text-popover-foreground">Data Curator:</strong>{" "}
        Focused role for dataset registration, schema inspection, and PHI/QC
        checks.
      </div>
    </div>
  );
}

export default function SnippetsPage() {
  const queryClient = useQueryClient();
  const initialUrlAgentId = useMemo(() => getInitialAgentIdFromUrl(), []);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(
    initialUrlAgentId
  );
  const [rolePickerOpen, setRolePickerOpen] = useState(
    Boolean(initialUrlAgentId)
  );

  // Remote device quick-registration form state
  const [registerOpen, setRegisterOpen] = useState(false);
  const [deviceName, setDeviceName] = useState("");
  const [deviceOsHint, setDeviceOsHint] = useState<OsHint>("macos");
  const [deviceCidrs, setDeviceCidrs] = useState("");
  const [registerError, setRegisterError] = useState<string | null>(null);

  const agentsQuery = useQuery({
    queryKey: ["agents", "snippets-page"],
    queryFn: () => api.get<AgentListResponse>("/api/v1/agents"),
  });

  const agents = useMemo(
    () => agentsQuery.data?.items ?? [],
    [agentsQuery.data?.items]
  );

  const machineOptions = useMemo(() => {
    const byId = new Map<
      string,
      { id: string; slug: string; display_name: string }
    >();
    for (const a of agents) {
      if (!byId.has(a.machine_id)) {
        byId.set(a.machine_id, {
          id: a.machine_id,
          slug: a.machine_slug,
          display_name: a.machine_display_name,
        });
      }
    }
    return Array.from(byId.values());
  }, [agents]);

  const registerDeviceMutation = useMutation({
    mutationFn: (payload: {
      display_name: string;
      slug: string;
      os_hint: OsHint;
      allowed_cidrs: string[] | null;
      enabled: boolean;
      scaffold_default_roles: boolean;
    }) => api.post<MachineDTO>("/api/v1/machines", payload),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      void queryClient.invalidateQueries({ queryKey: ["machines"] });
      void queryClient.invalidateQueries({ queryKey: ["all-tokens"] });
      const createdAgents = created.agents ?? [];
      const lead =
        createdAgents.find((a) => a.slug === "lead-researcher") ??
        createdAgents[0];
      if (lead) {
        setSelectedAgentId(lead.id);
      }
      setRegisterOpen(false);
      setDeviceName("");
      setDeviceCidrs("");
      setRegisterError(null);
      pushToast(
        `Registered ${created.display_name} with default research roles`
      );
    },
    onError: (err) => {
      setRegisterError(
        err instanceof Error ? err.message : "Failed to register remote device."
      );
    },
  });

  function handleRegisterDeviceSubmit(e: React.FormEvent) {
    e.preventDefault();
    setRegisterError(null);
    const displayName = deviceName.trim();
    const slug = slugify(displayName);
    if (!displayName || !slug) {
      setRegisterError("Enter a device name (e.g. MacBook Pro).");
      return;
    }
    const { cidrs, invalid } = parseCidrInput(deviceCidrs);
    if (invalid.length > 0) {
      setRegisterError(`Invalid CIDR notation: ${invalid.join(", ")}`);
      return;
    }
    registerDeviceMutation.mutate({
      display_name: displayName,
      slug,
      os_hint: deviceOsHint,
      allowed_cidrs: cidrs.length > 0 ? cidrs : null,
      enabled: true,
      scaffold_default_roles: true,
    });
  }

  function handleSelectMachine(machineId: string) {
    const machineAgents = agents.filter((a) => a.machine_id === machineId);
    const lead =
      machineAgents.find((a) => a.slug === "lead-researcher") ??
      machineAgents[0];
    if (lead) {
      setSelectedAgentId(lead.id);
    }
  }

  const leadAgent = useMemo(
    () => agents.find((a) => a.slug === "lead-researcher") ?? null,
    [agents]
  );

  const effectiveAgent = useMemo(() => {
    if (agents.length === 0) return null;
    if (selectedAgentId) {
      const matched = agents.find((a) => a.id === selectedAgentId);
      if (matched) return matched;
    }
    return leadAgent ?? agents[0];
  }, [agents, leadAgent, selectedAgentId]);

  const effectiveAgentId = effectiveAgent?.id ?? null;
  const isPrimaryLead = effectiveAgent?.slug === "lead-researcher";
  const hasMultipleAgents = agents.length > 1;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Connect Your Agent
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Generate a connection token, copy the self-setup prompt, or grab
          manual configs for Claude Code, Codex, Cursor, OpenCode, and
          Antigravity.
        </p>
      </div>

      {/* Single-Agent Setup Guidance */}
      <div className="flex items-start gap-2.5 rounded-xl border border-primary/25 bg-primary/5 px-4 py-3 text-sm text-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <p className="leading-relaxed">
          Most users only need <strong>one</strong> connection (
          <code className="rounded bg-background/80 px-1.5 py-0.5 font-mono text-xs">
            Lead Researcher
          </code>{" "}
          — full access to research, datasets, skills, and studio config).
          Specialized read-only roles are optional below.
        </p>
      </div>

      {/* Live Overview of All Configured Connections */}
      <ConnectedAgentsPanel
        onSelectDeviceRole={(_machineId, agentId) =>
          setSelectedAgentId(agentId)
        }
      />

      {agentsQuery.isLoading && (
        <div className="space-y-4" aria-busy="true">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      )}

      {agentsQuery.isError && (
        <Card className="border-destructive/40">
          <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5 text-sm text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {agentsQuery.error instanceof ApiClientError
                  ? agentsQuery.error.message
                  : "Failed to load agents."}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void agentsQuery.refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          </CardContent>
        </Card>
      )}

      {!agentsQuery.isLoading &&
        !agentsQuery.isError &&
        agents.length === 0 && (
          <Card>
            <CardContent className="flex flex-col items-center justify-center gap-2 py-12 text-center">
              <FileCode2 className="h-8 w-8 text-muted-foreground" />
              <p className="text-sm font-medium">No agents configured yet</p>
              <p className="max-w-md text-xs text-muted-foreground">
                Create a client device and agent in Access &amp; Roles or run
                the Setup Wizard to generate connection configs.
              </p>
            </CardContent>
          </Card>
        )}

      {effectiveAgent && effectiveAgentId && (
        <>
          {/* Compact Target Device & Role bar + Quick Remote Device Registration */}
          <div className="rounded-xl border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Laptop className="h-4 w-4 text-muted-foreground" />
                <span className="text-xs font-medium text-muted-foreground">
                  Target Device &amp; Role:
                </span>
                {machineOptions.length > 1 ? (
                  <select
                    aria-label="Target client device"
                    value={effectiveAgent.machine_id}
                    onChange={(e) => handleSelectMachine(e.target.value)}
                    className="h-8 rounded-md border border-input bg-background px-2.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    {machineOptions.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.display_name} ({m.slug})
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="font-medium text-foreground">
                    {effectiveAgent.machine_display_name}
                  </span>
                )}
                <span className="text-muted-foreground">/</span>
                <span className="font-semibold text-foreground">
                  {effectiveAgent.display_name}
                </span>
                <Badge
                  variant={isPrimaryLead ? "healthy" : "secondary"}
                  className="text-[11px]"
                >
                  {isPrimaryLead ? "Primary" : "Scoped"}
                </Badge>
              </div>

              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setRegisterError(null);
                  setRegisterOpen((v) => !v);
                }}
              >
                {registerOpen ? (
                  <>
                    <X className="h-3.5 w-3.5" />
                    Cancel
                  </>
                ) : (
                  <>
                    <Plus className="h-3.5 w-3.5" />
                    Register Remote Device
                  </>
                )}
              </Button>
            </div>

            {registerOpen && (
              <form
                onSubmit={handleRegisterDeviceSubmit}
                className="space-y-3 border-t border-border bg-muted/20 px-4 py-3.5"
              >
                <div className="flex items-start gap-2 text-xs text-muted-foreground">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                  <span>
                    Creating a separate device automatically scaffolds the 4
                    standard research roles and grants installed preset MCPs,
                    giving that remote computer its own Kill Switch, CIDR pin,
                    and remote-execution guardrails.
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <label
                      htmlFor="quick-device-name"
                      className="text-xs font-medium text-muted-foreground"
                    >
                      Device Name
                    </label>
                    <input
                      id="quick-device-name"
                      type="text"
                      value={deviceName}
                      onChange={(e) => setDeviceName(e.target.value)}
                      placeholder="MacBook Pro"
                      className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="quick-device-os"
                      className="text-xs font-medium text-muted-foreground"
                    >
                      OS Hint
                    </label>
                    <select
                      id="quick-device-os"
                      value={deviceOsHint}
                      onChange={(e) =>
                        setDeviceOsHint(e.target.value as OsHint)
                      }
                      className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                    >
                      {Object.entries(OS_HINT_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="quick-device-cidrs"
                      className="text-xs font-medium text-muted-foreground"
                    >
                      Allowed CIDRs (optional)
                    </label>
                    <input
                      id="quick-device-cidrs"
                      type="text"
                      value={deviceCidrs}
                      onChange={(e) => setDeviceCidrs(e.target.value)}
                      placeholder="100.64.0.0/10"
                      className="h-8 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                  </div>
                </div>

                {registerError && (
                  <p
                    role="alert"
                    className="flex items-start gap-1.5 text-xs text-destructive"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{registerError}</span>
                  </p>
                )}

                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setRegisterOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={registerDeviceMutation.isPending}
                  >
                    {registerDeviceMutation.isPending
                      ? "Registering..."
                      : "Create Remote Device"}
                  </Button>
                </div>
              </form>
            )}
          </div>

          <SnippetViewer agentId={effectiveAgentId} />

          {/* Optional Scoped Role Switcher */}
          {hasMultipleAgents && (
            <div className="rounded-xl border border-border bg-card">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-expanded={rolePickerOpen}
                    onClick={() => setRolePickerOpen((open) => !open)}
                    className="inline-flex items-center gap-2 text-sm font-medium text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                  >
                    {rolePickerOpen ? (
                      <ChevronDown className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    )}
                    <span>Need a read-only or scoped role instead?</span>
                  </button>
                  <InfoTooltip
                    title="Built-in Agent Roles"
                    content={<RoleTooltipContent />}
                    side="top"
                  />
                </div>
                <Badge
                  variant={isPrimaryLead ? "healthy" : "secondary"}
                  className="text-[11px]"
                >
                  Active: {effectiveAgent.display_name}
                </Badge>
              </div>

              {rolePickerOpen && (
                <div className="flex flex-col gap-3 border-t border-border bg-muted/20 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <p className="max-w-lg text-xs leading-relaxed text-muted-foreground">
                    Switch to another role only when you want a separate
                    least-privilege token (for example, an independent reviewer
                    or advisory Q&amp;A session). Changing roles updates Steps
                    1–3 above.
                  </p>
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="snippets-agent-select"
                      className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
                    >
                      <Laptop className="h-3.5 w-3.5" />
                      Role
                    </label>
                    <select
                      id="snippets-agent-select"
                      aria-label="Select agent"
                      value={effectiveAgentId}
                      onChange={(e) => setSelectedAgentId(e.target.value)}
                      className="h-9 min-w-[260px] rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {agents.map((agent) => (
                        <option key={agent.id} value={agent.id}>
                          {agent.display_name}
                          {agent.slug === "lead-researcher"
                            ? " — Primary"
                            : ""}{" "}
                          ({agent.machine_display_name})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

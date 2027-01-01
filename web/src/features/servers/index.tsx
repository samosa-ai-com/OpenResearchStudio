import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  FolderInput,
  Plus,
  RefreshCw,
  Search,
  Server,
  Wrench,
  X,
} from "lucide-react";
import { api, type ApiSchemas } from "@/lib/api";
import { moveAndSelect } from "@/lib/moveFocus";
import { sseStore, useSseEvent } from "@/lib/sse";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { agentPrompts } from "@/features/studio/agentPrompts";
import ImporterPage from "@/features/importer";
import ToolsPage from "@/features/tools";
import { LiveTesterPanel } from "./LiveTesterPanel";
import {
  RecommendedMcpGallery,
  type McpPresetDTO,
} from "./RecommendedMcpGallery";
import { ServerFormDrawer } from "./ServerFormDrawer";
import { ServersTable } from "./ServersTable";
import { StderrDrawer } from "./StderrDrawer";
import { useDialog } from "@/lib/useDialog";
import {
  extractApiValidationErrors,
  type ServerTestRequestDTO,
  type ServerTestResponseDTO,
  type UpstreamHealthState,
  type UpstreamServerDTO,
  type UpstreamTransport,
} from "./utils";

type UpstreamServerListResponse = ApiSchemas["UpstreamServerListResponse"];

export default function ServersPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab");
  const activeTab: "servers" | "playground" | "import" =
    rawTab === "playground" || rawTab === "import" ? rawTab : "servers";
  const initialCategory = searchParams.get("category") ?? "all";
  const playgroundServerId = searchParams.get("server") ?? "";

  const setActiveTab = (next: "servers" | "playground" | "import") => {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next === "servers") {
          params.delete("tab");
          params.delete("server");
        } else {
          params.set("tab", next);
          if (next !== "playground") params.delete("server");
        }
        return params;
      },
      { replace: true }
    );
  };

  const [searchQuery, setSearchQuery] = useState("");
  const [transportFilter, setTransportFilter] = useState<
    "all" | UpstreamTransport
  >("all");
  const [healthFilter, setHealthFilter] = useState<
    "all" | "healthy" | "issues" | "disabled"
  >("all");

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<UpstreamServerDTO | null>(
    null
  );
  const [initialPreset, setInitialPreset] = useState<McpPresetDTO | null>(null);
  const [stderrServer, setStderrServer] = useState<UpstreamServerDTO | null>(
    null
  );
  const [testingServer, setTestingServer] = useState<UpstreamServerDTO | null>(
    null
  );
  const testerDialogRef = useDialog({
    open: Boolean(testingServer),
    onClose: () => setTestingServer(null),
  });
  const [rowTestResult, setRowTestResult] =
    useState<ServerTestResponseDTO | null>(null);
  const [rowTestError, setRowTestError] = useState<string | null>(null);

  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [restartingIds, setRestartingIds] = useState<Record<string, boolean>>(
    {}
  );
  const [syncingIds, setSyncingIds] = useState<Record<string, boolean>>({});
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (sseStore.getConnectionState() === "idle") {
      sseStore.connect();
    }
  }, []);

  const serversQuery = useQuery({
    queryKey: ["servers"],
    queryFn: () => api.get<UpstreamServerListResponse>("/api/v1/servers"),
  });

  // Live SSE health updates patch the cached server list immediately
  useSseEvent("server.health", (event) => {
    queryClient.setQueryData<UpstreamServerListResponse>(
      ["servers"],
      (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          items: prev.items.map((srv) => {
            if (
              srv.id !== event.server_id &&
              srv.slug !== event.server_slug
            ) {
              return srv;
            }
            return {
              ...srv,
              runtime: {
                ...srv.runtime,
                health_state: event.state as UpstreamHealthState,
                breaker_state: event.breaker_state as
                  | "closed"
                  | "open"
                  | "half_open",
                crashes_in_window: event.crashes_in_window,
                last_error: event.last_error,
              },
            };
          }),
        };
      }
    );
  });

  const toggleMutation = useMutation({
    mutationFn: ({
      server,
      nextEnabled,
    }: {
      server: UpstreamServerDTO;
      nextEnabled: boolean;
    }) =>
      api.patch<UpstreamServerDTO>(`/api/v1/servers/${server.id}`, {
        enabled: nextEnabled,
      }),
    onMutate: async ({ server, nextEnabled }) => {
      setTogglingIds((prev) => ({ ...prev, [server.id]: true }));
      await queryClient.cancelQueries({ queryKey: ["servers"] });
      const previous = queryClient.getQueryData<UpstreamServerListResponse>([
        "servers",
      ]);

      queryClient.setQueryData<UpstreamServerListResponse>(
        ["servers"],
        (old) => {
          if (!old) return old;
          return {
            ...old,
            items: old.items.map((item) =>
              item.id === server.id
                ? {
                    ...item,
                    enabled: nextEnabled,
                    runtime: {
                      ...item.runtime,
                      health_state: nextEnabled ? "starting" : "disabled",
                    },
                  }
                : item
            ),
          };
        }
      );

      return { previous };
    },
    onError: (err, { server }, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["servers"], context.previous);
      }
      const parsed = extractApiValidationErrors(err);
      pushToast(
        `Failed to toggle ${server.display_name}: ${parsed.general}`,
        "destructive"
      );
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<UpstreamServerListResponse>(
        ["servers"],
        (old) => {
          if (!old) return old;
          return {
            ...old,
            items: old.items.map((item) =>
              item.id === updated.id ? updated : item
            ),
          };
        }
      );
      pushToast(
        `${updated.display_name} ${updated.enabled ? "enabled" : "disabled"}`
      );
    },
    onSettled: (_data, _err, { server }) => {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[server.id];
        return next;
      });
    },
  });

  const restartMutation = useMutation({
    mutationFn: (server: UpstreamServerDTO) =>
      api.post<UpstreamServerDTO>(`/api/v1/servers/${server.id}/restart`),
    onMutate: (server) => {
      setRestartingIds((prev) => ({ ...prev, [server.id]: true }));
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<UpstreamServerListResponse>(
        ["servers"],
        (old) => {
          if (!old) return old;
          return {
            ...old,
            items: old.items.map((item) =>
              item.id === updated.id ? updated : item
            ),
          };
        }
      );
      pushToast(`Restarted ${updated.display_name}`);
    },
    onError: (err, server) => {
      const parsed = extractApiValidationErrors(err);
      pushToast(
        `Restart failed for ${server.display_name}: ${parsed.general}`,
        "destructive"
      );
    },
    onSettled: (_data, _err, server) => {
      setRestartingIds((prev) => {
        const next = { ...prev };
        delete next[server.id];
        return next;
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (server: UpstreamServerDTO) =>
      api.delete(`/api/v1/servers/${server.id}`),
    onMutate: (server) => {
      setDeletingIds((prev) => ({ ...prev, [server.id]: true }));
    },
    onSuccess: (_data, server) => {
      void queryClient.invalidateQueries({ queryKey: ["servers"] });
      pushToast(`Removed ${server.display_name}`);
    },
    onError: (err, server) => {
      const parsed = extractApiValidationErrors(err);
      pushToast(
        `Delete failed for ${server.display_name}: ${parsed.general}`,
        "destructive"
      );
    },
    onSettled: (_data, _err, server) => {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[server.id];
        return next;
      });
    },
  });

  const syncMutation = useMutation({
    mutationFn: (server: UpstreamServerDTO) =>
      api.post<{
        tools_count: number;
        resources_count: number;
        prompts_count: number;
        ok: boolean;
        errors: string[];
      }>(`/api/v1/servers/${server.id}/sync`),
    onMutate: (server) => {
      setSyncingIds((prev) => ({ ...prev, [server.id]: true }));
    },
    onSuccess: (res, server) => {
      void queryClient.invalidateQueries({ queryKey: ["servers"] });
      void queryClient.invalidateQueries({ queryKey: ["tools"] });
      void queryClient.invalidateQueries({ queryKey: ["resources"] });
      void queryClient.invalidateQueries({ queryKey: ["prompts"] });
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      if (res.ok) {
        pushToast(
          `Synced ${server.display_name}: ${res.tools_count} tool(s)`
        );
      } else {
        pushToast(
          `Sync warning for ${server.display_name}: ${res.errors[0] ?? "partial error"}`,
          "destructive"
        );
      }
    },
    onError: (err, server) => {
      const parsed = extractApiValidationErrors(err);
      pushToast(
        `Sync failed for ${server.display_name}: ${parsed.general}`,
        "destructive"
      );
    },
    onSettled: (_data, _err, server) => {
      setSyncingIds((prev) => {
        const next = { ...prev };
        delete next[server.id];
        return next;
      });
    },
  });

  const syncAllMutation = useMutation({
    mutationFn: () =>
      api.post<{
        synced_count: number;
        failed_count: number;
        total_tools: number;
        total_resources: number;
        total_prompts: number;
      }>("/api/v1/servers/sync-all"),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["servers"] });
      void queryClient.invalidateQueries({ queryKey: ["tools"] });
      void queryClient.invalidateQueries({ queryKey: ["resources"] });
      void queryClient.invalidateQueries({ queryKey: ["prompts"] });
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      if (res.failed_count > 0) {
        pushToast(
          `Synced ${res.total_tools} tool(s) across ${res.synced_count} server(s) (${res.failed_count} failed)`,
          "destructive"
        );
      } else {
        pushToast(
          `Synced ${res.total_tools} tool(s) across ${res.synced_count} server(s)`
        );
      }
    },
    onError: (err) => {
      const parsed = extractApiValidationErrors(err);
      pushToast(`Sync all failed: ${parsed.general}`, "destructive");
    },
  });

  const rowTestMutation = useMutation({
    mutationFn: (payload: ServerTestRequestDTO) =>
      api.post<ServerTestResponseDTO>("/api/v1/servers/test", payload),
    onSuccess: (data) => {
      setRowTestError(null);
      setRowTestResult(data);
      if (data.ok) {
        void queryClient.invalidateQueries({ queryKey: ["servers"] });
        void queryClient.invalidateQueries({ queryKey: ["tools"] });
        void queryClient.invalidateQueries({ queryKey: ["resources"] });
        void queryClient.invalidateQueries({ queryKey: ["prompts"] });
      }
    },
    onError: (err) => {
      const parsed = extractApiValidationErrors(err);
      setRowTestResult(null);
      setRowTestError(parsed.general);
    },
  });

  function handleOpenRowTest(server: UpstreamServerDTO) {
    setTestingServer(server);
    setRowTestResult(null);
    setRowTestError(null);
    rowTestMutation.mutate({
      server_id: server.id,
      slug: server.slug,
      transport: server.transport,
      timeout_s: 20,
      try_upgrade_streamable_http: false,
    });
  }

  const allServers = useMemo(
    () => serversQuery.data?.items ?? [],
    [serversQuery.data]
  );

  const filteredServers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allServers.filter((srv) => {
      if (transportFilter !== "all" && srv.transport !== transportFilter) {
        return false;
      }
      if (healthFilter === "healthy" && srv.runtime?.health_state !== "healthy") {
        return false;
      }
      if (
        healthFilter === "issues" &&
        !["degraded", "failed", "restarting"].includes(srv.runtime?.health_state ?? "")
      ) {
        return false;
      }
      if (healthFilter === "disabled" && srv.enabled) {
        return false;
      }
      if (!q) return true;
      return (
        srv.display_name.toLowerCase().includes(q) ||
        srv.slug.toLowerCase().includes(q) ||
        (srv.tags ?? []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [allServers, searchQuery, transportFilter, healthFilter]);

  const healthyCount = allServers.filter(
    (s) => s.runtime?.health_state === "healthy"
  ).length;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-[260px] flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight">
              MCP Servers
            </h1>
            {allServers.length > 0 && (
              <Tag className="font-mono">
                {healthyCount}/{allServers.length} healthy
              </Tag>
            )}
          </div>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Manage upstream MCP connectors, inspect discovered tools, and import existing harness configs.
          </p>
        </div>

        {activeTab === "servers" && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => syncAllMutation.mutate()}
              disabled={syncAllMutation.isPending || allServers.every((s) => !s.enabled)}
              title="Rediscover tools, resources, and prompts on all enabled servers"
              className="gap-1.5"
              data-testid="sync-all-tools-btn"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  syncAllMutation.isPending ? "animate-spin" : ""
                }`}
              />
              {syncAllMutation.isPending ? "Syncing…" : "Sync All Tools"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Refresh server status"
              title="Refresh server status"
              onClick={() => void serversQuery.refetch()}
              disabled={serversQuery.isFetching}
              className="h-8 w-8"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  serversQuery.isFetching ? "animate-spin" : ""
                }`}
              />
            </Button>
            <AgentPromptButton
              prompt={agentPrompts.addUpstreamServer()}
              label="Ask Agent to Add Server"
              testId="ask-agent-add-server"
            />
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setEditingServer(null);
                setInitialPreset(null);
                setDrawerOpen(true);
              }}
              className="gap-1.5"
            >
              <Plus className="h-4 w-4" />
              Add Server
            </Button>
          </div>
        )}
      </div>

      {/* Unified 3-Tab Bar */}
      <div
        role="tablist"
        aria-label="MCP Servers views"
        onKeyDown={moveAndSelect}
        className="flex flex-wrap items-center gap-1 border-b border-border"
      >
        {(
          [
            { id: "servers", label: "Servers & Presets", Icon: Server },
            { id: "playground", label: "Tool Playground", Icon: Wrench },
            { id: "import", label: "Import Config", Icon: FolderInput },
          ] as const
        ).map(({ id, label, Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              id={`mcp-tab-${id}`}
              type="button"
              role="tab"
              tabIndex={isActive ? 0 : -1}
              aria-selected={isActive}
              aria-controls={`mcp-panel-${id}`}
              onClick={() => setActiveTab(id)}
              className={cn(
                "-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                isActive
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {label}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`mcp-panel-${activeTab}`}
        aria-labelledby={`mcp-tab-${activeTab}`}
      >
      {activeTab === "playground" ? (
        <ToolsPage
          embedded
          initialServerId={playgroundServerId}
          onServerFilterChange={(nextServerId) => {
            setSearchParams(
              (prev) => {
                const params = new URLSearchParams(prev);
                params.set("tab", "playground");
                if (nextServerId) {
                  params.set("server", nextServerId);
                } else {
                  params.delete("server");
                }
                return params;
              },
              { replace: true }
            );
          }}
        />
      ) : activeTab === "import" ? (
        <ImporterPage embedded />
      ) : (
        <div className="space-y-4">
          {/* Recommended Research & Data MCP Gallery */}
          <RecommendedMcpGallery
            initialCategory={initialCategory}
            onConfigurePreset={(preset) => {
              setEditingServer(null);
              setInitialPreset(preset);
              setDrawerOpen(true);
            }}
          />

          {/* Filters */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative min-w-[220px] max-w-md flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by name, slug, or tag..."
                aria-label="Filter servers"
                className="h-9 w-full rounded-md border border-input bg-card pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by health status"
                value={healthFilter}
                onChange={(e) =>
                  setHealthFilter(
                    e.target.value as "all" | "healthy" | "issues" | "disabled"
                  )
                }
                className="h-9 rounded-md border border-input bg-card px-2.5 text-xs outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="all">All statuses</option>
                <option value="healthy">Healthy</option>
                <option value="issues">Degraded / Failed</option>
                <option value="disabled">Disabled</option>
              </select>

              <div
                role="group"
                aria-label="Filter by transport"
                className="inline-flex rounded-lg border border-border bg-muted p-0.5 text-xs"
              >
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "stdio", label: "stdio" },
                    { id: "streamable_http", label: "Streamable HTTP" },
                    { id: "sse", label: "SSE" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTransportFilter(item.id)}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      transportFilter === item.id
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <InfoTooltip
                title="Transports, Circuit Breakers & Session Pools"
                content="stdio runs a local subprocess; Streamable HTTP is recommended for remote MCPs; SSE is legacy. Circuit breakers halt repeated crashes automatically, and Shared Pool reuses connections across callers."
                side="left"
              />
            </div>
          </div>

      {/* Main Content */}
      {serversQuery.isLoading ? (
        <Card>
          <CardContent className="space-y-3 p-5">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </CardContent>
        </Card>
      ) : serversQuery.isError ? (
        <Card className="border-danger-fill/40">
          <CardContent className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="flex items-center gap-3 text-status-failed">
              <AlertCircle className="h-5 w-5 shrink-0" />
              <div>
                <p className="text-sm font-medium">
                  Failed to load upstream servers
                </p>
                <p className="text-xs text-muted-foreground">
                  {extractApiValidationErrors(serversQuery.error).general}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void serversQuery.refetch()}
            >
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : allServers.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-14 text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
              <Server className="h-5 w-5" />
            </div>
            <h2 className="text-base font-semibold">No upstream servers yet</h2>
            <p className="mt-1 max-w-md text-sm text-muted-foreground">
              Add a local stdio MCP server or a remote Streamable HTTP / SSE
              endpoint to aggregate its tools behind the gateway, or ask your
              connected agent to prepare the exact config.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setEditingServer(null);
                  setDrawerOpen(true);
                }}
                className="gap-1.5"
              >
                <Plus className="h-4 w-4" />
                Add First Server
              </Button>
              <AgentPromptButton
                prompt={agentPrompts.addUpstreamServer()}
                label="Ask Agent to Add Server"
                testId="empty-ask-agent-add-server"
              />
            </div>
          </CardContent>
        </Card>
      ) : filteredServers.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-10 text-center">
            <p className="text-sm font-medium">
              No servers match your current filter.
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearchQuery("");
                setTransportFilter("all");
                setHealthFilter("all");
              }}
              className="mt-2"
            >
              Clear filters
            </Button>
          </CardContent>
        </Card>
      ) : (
        <ServersTable
          servers={filteredServers}
          togglingIds={togglingIds}
          restartingIds={restartingIds}
          deletingIds={deletingIds}
          syncingIds={syncingIds}
          onToggleEnabled={(server) =>
            toggleMutation.mutate({ server, nextEnabled: !server.enabled })
          }
          onRestart={(server) => restartMutation.mutate(server)}
          onSync={(server) => syncMutation.mutate(server)}
          onOpenStderr={(server) => setStderrServer(server)}
          onOpenTest={handleOpenRowTest}
          onInspectTools={(srv) =>
            setSearchParams({ tab: "playground", server: srv.id }, { replace: true })
          }
          onEdit={(server) => {
            setEditingServer(server);
            setDrawerOpen(true);
          }}
          onDelete={(server) => deleteMutation.mutate(server)}
        />
      )}
        </div>
      )}
      </div>

      {/* Add / Edit Slide-Over Drawer */}
      <ServerFormDrawer
        open={drawerOpen}
        editingServer={editingServer}
        initialPreset={initialPreset}
        onClose={() => {
          setDrawerOpen(false);
          setEditingServer(null);
          setInitialPreset(null);
        }}
      />

      {/* Stderr Drawer */}
      <StderrDrawer
        server={stderrServer}
        onClose={() => setStderrServer(null)}
      />

      {/* Row 4-Stage Live Tester Modal */}
      {testingServer && (
        <div
          ref={testerDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={`4-Stage Live Test for ${testingServer.display_name}`}
          className="focus:outline-none fixed inset-0 z-40 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTestingServer(null);
          }}
        >
          <div className="w-full max-w-2xl rounded-xl border border-border bg-card p-5 text-card-foreground shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold">
                  4-Stage Live Test — {testingServer.display_name}
                </h2>
                <p className="font-mono text-xs text-muted-foreground">
                  {testingServer.slug} ({testingServer.transport})
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setTestingServer(null)}
                aria-label="Close tester modal"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <LiveTesterPanel
              result={rowTestResult}
              isTesting={rowTestMutation.isPending}
              errorMessage={rowTestError}
              onRunTest={() => handleOpenRowTest(testingServer)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Eye,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { api, ApiClientError } from "@/lib/api";
import { Status } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { CatalogList } from "./CatalogList";
import { ToolDetailPanel } from "./ToolDetailPanel";
import type {
  AccessRuleBatchReplaceResponse,
  AccessRuleListResponse,
  AgentListResponse,
  CapabilityType,
  CatalogTab,
  PreviewSummaryDTO,
  PromptCatalogListResponse,
  ResourceCatalogListResponse,
  SelectedCatalogItem,
  ToolCatalogListResponse,
  UpstreamServerListResponse,
  VisibilityFilter,
} from "./types";
import { buildUpdatedServerRules, formatTokens } from "./utils";

export interface ToolsPageProps {
  embedded?: boolean;
  initialServerId?: string;
  onServerFilterChange?: (serverId: string) => void;
}

export default function ToolsPage({
  embedded = false,
  initialServerId = "",
  onServerFilterChange,
}: ToolsPageProps = {}) {
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<CatalogTab>("tools");
  const [serverFilter, setServerFilter] = useState<string>(initialServerId);

  useEffect(() => {
    if (embedded) {
      setServerFilter(initialServerId);
    }
  }, [embedded, initialServerId]);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [previewAgentId, setPreviewAgentId] = useState<string | null>(null);
  const [visibilityFilter, setVisibilityFilter] =
    useState<VisibilityFilter>("all");
  const [selected, setSelected] = useState<SelectedCatalogItem | null>(null);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [sortBy, setSortBy] = useState<
    "exposed_name" | "name" | "server_slug" | "estimated_tokens" | "last_seen_at"
  >("exposed_name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const serversQuery = useQuery({
    queryKey: ["servers"],
    queryFn: () => api.get<UpstreamServerListResponse>("/api/v1/servers"),
  });

  const agentsQuery = useQuery({
    queryKey: ["agents"],
    queryFn: () => api.get<AgentListResponse>("/api/v1/agents"),
  });

  const rulesQuery = useQuery({
    queryKey: ["rules", previewAgentId],
    enabled: Boolean(previewAgentId),
    queryFn: () =>
      api.get<AccessRuleListResponse>("/api/v1/rules", {
        query: {
          scope_type: "agent",
          scope_id: previewAgentId ?? undefined,
        },
      }),
  });

  const trimmedSearch = searchQuery.trim();
  const offset = (page - 1) * pageSize;

  useEffect(() => {
    setPage(1);
  }, [activeTab, serverFilter, trimmedSearch, previewAgentId, visibilityFilter, sortBy, sortDir, pageSize]);

  useEffect(() => {
    if (activeTab === "tools" && sortBy === "name") {
      setSortBy("exposed_name");
    } else if (activeTab === "resources" && sortBy === "estimated_tokens") {
      setSortBy("exposed_name");
    } else if (activeTab === "prompts" && (sortBy === "estimated_tokens" || sortBy === "name")) {
      setSortBy("exposed_name");
    }
  }, [activeTab, sortBy]);

  const toolsSortBy =
    sortBy === "server_slug" || sortBy === "estimated_tokens" || sortBy === "last_seen_at"
      ? sortBy
      : "exposed_name";
  const resourcesSortBy =
    sortBy === "server_slug" || sortBy === "name" || sortBy === "last_seen_at"
      ? sortBy
      : "exposed_uri";
  const promptsSortBy =
    sortBy === "server_slug" || sortBy === "last_seen_at"
      ? sortBy
      : "exposed_name";

  const toolsQuery = useQuery({
    queryKey: [
      "tools",
      serverFilter,
      trimmedSearch,
      previewAgentId,
      visibilityFilter,
      toolsSortBy,
      sortDir,
      pageSize,
      offset,
    ],
    enabled: activeTab === "tools",
    queryFn: () =>
      api.get<ToolCatalogListResponse>("/api/v1/tools", {
        query: {
          server_id: serverFilter || undefined,
          q: trimmedSearch || undefined,
          include_builtin: true,
          preview_agent_id: previewAgentId || undefined,
          visibility: previewAgentId ? visibilityFilter : undefined,
          sort_by: toolsSortBy,
          sort_dir: sortDir,
          limit: pageSize,
          offset,
        },
      }),
  });

  const resourcesQuery = useQuery({
    queryKey: [
      "resources",
      serverFilter,
      trimmedSearch,
      previewAgentId,
      visibilityFilter,
      resourcesSortBy,
      sortDir,
      pageSize,
      offset,
    ],
    enabled: activeTab === "resources",
    queryFn: () =>
      api.get<ResourceCatalogListResponse>("/api/v1/resources", {
        query: {
          server_id: serverFilter || undefined,
          q: trimmedSearch || undefined,
          preview_agent_id: previewAgentId || undefined,
          visibility: previewAgentId ? visibilityFilter : undefined,
          sort_by: resourcesSortBy,
          sort_dir: sortDir,
          limit: pageSize,
          offset,
        },
      }),
  });

  const promptsQuery = useQuery({
    queryKey: [
      "prompts",
      serverFilter,
      trimmedSearch,
      previewAgentId,
      visibilityFilter,
      promptsSortBy,
      sortDir,
      pageSize,
      offset,
    ],
    enabled: activeTab === "prompts",
    queryFn: () =>
      api.get<PromptCatalogListResponse>("/api/v1/prompts", {
        query: {
          server_id: serverFilter || undefined,
          q: trimmedSearch || undefined,
          preview_agent_id: previewAgentId || undefined,
          visibility: previewAgentId ? visibilityFilter : undefined,
          sort_by: promptsSortBy,
          sort_dir: sortDir,
          limit: pageSize,
          offset,
        },
      }),
  });

  const toggleRuleMutation = useMutation({
    mutationFn: async (vars: {
      agentId: string;
      serverId: string;
      capabilityType: CapabilityType;
      targetPattern: string;
      displayName: string;
      nextAllowed: boolean;
    }) => {
      const existingRules = rulesQuery.data?.items ?? [];
      const updatedServerRules = buildUpdatedServerRules(
        existingRules,
        vars.serverId,
        vars.capabilityType,
        vars.targetPattern,
        vars.nextAllowed
      );
      const expectedVersion =
        rulesQuery.data?.policy_version ??
        activePreviewSummary?.policy_version ??
        undefined;

      return api.put<AccessRuleBatchReplaceResponse>(
        `/api/v1/rules/agent/${vars.agentId}`,
        {
          server_id: vars.serverId,
          expected_policy_version: expectedVersion,
          rules: updatedServerRules,
        }
      );
    },
    onMutate: async (vars) => {
      const key = `${vars.capabilityType}:${vars.serverId}:${vars.targetPattern}`;
      setTogglingKey(key);

      await Promise.all([
        queryClient.cancelQueries({ queryKey: ["tools"] }),
        queryClient.cancelQueries({ queryKey: ["resources"] }),
        queryClient.cancelQueries({ queryKey: ["prompts"] }),
      ]);

      const previousTools = queryClient.getQueriesData<ToolCatalogListResponse>(
        { queryKey: ["tools"] }
      );
      const previousResources =
        queryClient.getQueriesData<ResourceCatalogListResponse>({
          queryKey: ["resources"],
        });
      const previousPrompts =
        queryClient.getQueriesData<PromptCatalogListResponse>({
          queryKey: ["prompts"],
        });

      if (vars.capabilityType === "tool") {
        queryClient.setQueriesData<ToolCatalogListResponse>(
          { queryKey: ["tools"] },
          (old) => {
            if (!old) return old;
            let delta = 0;
            const items = old.items.map((t) => {
              if (
                t.server_id === vars.serverId &&
                t.original_name === vars.targetPattern &&
                t.preview
              ) {
                const nextVisible =
                  !t.preview.locked_by_machine_ceiling && vars.nextAllowed;
                if (t.preview.visible !== nextVisible) {
                  delta += nextVisible ? 1 : -1;
                }
                return {
                  ...t,
                  preview: {
                    ...t.preview,
                    agent_allowed: vars.nextAllowed,
                    visible: nextVisible,
                  },
                };
              }
              return t;
            });
            return {
              ...old,
              items,
              preview_summary: old.preview_summary
                ? {
                    ...old.preview_summary,
                    visible_tools_count: Math.max(
                      0,
                      old.preview_summary.visible_tools_count + delta
                    ),
                  }
                : old.preview_summary,
            };
          }
        );
      } else if (vars.capabilityType === "resource") {
        queryClient.setQueriesData<ResourceCatalogListResponse>(
          { queryKey: ["resources"] },
          (old) => {
            if (!old) return old;
            return {
              ...old,
              items: old.items.map((r) =>
                r.server_id === vars.serverId &&
                r.original_uri === vars.targetPattern &&
                r.preview
                  ? {
                      ...r,
                      preview: {
                        ...r.preview,
                        agent_allowed: vars.nextAllowed,
                        visible:
                          !r.preview.locked_by_machine_ceiling &&
                          vars.nextAllowed,
                      },
                    }
                  : r
              ),
            };
          }
        );
      } else if (vars.capabilityType === "prompt") {
        queryClient.setQueriesData<PromptCatalogListResponse>(
          { queryKey: ["prompts"] },
          (old) => {
            if (!old) return old;
            return {
              ...old,
              items: old.items.map((p) =>
                p.server_id === vars.serverId &&
                p.original_name === vars.targetPattern &&
                p.preview
                  ? {
                      ...p,
                      preview: {
                        ...p.preview,
                        agent_allowed: vars.nextAllowed,
                        visible:
                          !p.preview.locked_by_machine_ceiling &&
                          vars.nextAllowed,
                      },
                    }
                  : p
              ),
            };
          }
        );
      }

      return { previousTools, previousResources, previousPrompts };
    },
    onError: (err, _vars, context) => {
      if (context) {
        for (const [qk, data] of context.previousTools) {
          queryClient.setQueryData(qk, data);
        }
        for (const [qk, data] of context.previousResources) {
          queryClient.setQueryData(qk, data);
        }
        for (const [qk, data] of context.previousPrompts) {
          queryClient.setQueryData(qk, data);
        }
      }
      const message =
        err instanceof ApiClientError
          ? err.message
          : "Failed to update agent rule";
      pushToast(message, "destructive");
    },
    onSuccess: (_data, vars) => {
      pushToast(
        `${vars.nextAllowed ? "Allowed" : "Denied"} ${vars.displayName}`
      );
      void queryClient.invalidateQueries({ queryKey: ["tools"] });
      void queryClient.invalidateQueries({ queryKey: ["resources"] });
      void queryClient.invalidateQueries({ queryKey: ["prompts"] });
      void queryClient.invalidateQueries({
        queryKey: ["rules", vars.agentId],
      });
    },
    onSettled: () => {
      setTogglingKey(null);
    },
  });

  const activeQuery =
    activeTab === "tools"
      ? toolsQuery
      : activeTab === "resources"
        ? resourcesQuery
        : promptsQuery;

  const activePreviewSummary: PreviewSummaryDTO | null =
    activeTab === "tools"
      ? (toolsQuery.data?.preview_summary ?? null)
      : activeTab === "resources"
        ? (resourcesQuery.data?.preview_summary ?? null)
        : (promptsQuery.data?.preview_summary ?? null);

  const selectedAgent = useMemo(
    () =>
      agentsQuery.data?.items.find((a) => a.id === previewAgentId) ?? null,
    [agentsQuery.data?.items, previewAgentId]
  );

  // Keep selected item refreshed with latest catalog data (e.g. after quick-toggle)
  const resolvedSelected = useMemo<SelectedCatalogItem | null>(() => {
    if (!selected) return null;
    if (selected.kind === "tool") {
      const updated = toolsQuery.data?.items.find(
        (t) => t.exposed_name === selected.item.exposed_name
      );
      return updated ? { kind: "tool", item: updated } : selected;
    }
    if (selected.kind === "resource") {
      const updated = resourcesQuery.data?.items.find(
        (r) => r.exposed_uri === selected.item.exposed_uri
      );
      return updated ? { kind: "resource", item: updated } : selected;
    }
    const updated = promptsQuery.data?.items.find(
      (p) => p.exposed_name === selected.item.exposed_name
    );
    return updated ? { kind: "prompt", item: updated } : selected;
  }, [
    selected,
    toolsQuery.data?.items,
    resourcesQuery.data?.items,
    promptsQuery.data?.items,
  ]);

  const syncCatalogMutation = useMutation({
    mutationFn: async () => {
      if (serverFilter && serverFilter !== "__builtin_studio__") {
        const res = await api.post<{
          slug: string;
          tools_count: number;
          resources_count: number;
          prompts_count: number;
          ok: boolean;
          errors: string[];
        }>(`/api/v1/servers/${encodeURIComponent(serverFilter)}/sync`);
        return {
          mode: "single" as const,
          synced_count: res.ok ? 1 : 0,
          failed_count: res.ok ? 0 : 1,
          total_tools: res.tools_count,
          total_resources: res.resources_count,
          total_prompts: res.prompts_count,
          errors: res.errors,
        };
      }
      const res = await api.post<{
        synced_count: number;
        failed_count: number;
        total_tools: number;
        total_resources: number;
        total_prompts: number;
        results: Array<{ slug: string; ok: boolean; errors: string[] }>;
      }>("/api/v1/servers/sync-all");
      return {
        mode: "all" as const,
        ...res,
        errors: res.results.flatMap((r) => (r.ok ? [] : r.errors.map((e) => `${r.slug}: ${e}`))),
      };
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["tools"] });
      void queryClient.invalidateQueries({ queryKey: ["resources"] });
      void queryClient.invalidateQueries({ queryKey: ["prompts"] });
      void queryClient.invalidateQueries({ queryKey: ["servers"] });
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      if (res.failed_count > 0) {
        pushToast(
          `Synced ${res.total_tools} tool(s) (${res.failed_count} server(s) had errors)`,
          "destructive"
        );
      } else {
        pushToast(
          `Synced ${res.total_tools} tool(s), ${res.total_resources} resource(s), ${res.total_prompts} prompt(s)`
        );
      }
    },
    onError: (err) => {
      pushToast(
        err instanceof ApiClientError ? err.message : "Failed to sync MCP catalog",
        "destructive"
      );
    },
  });

  const rawTools = toolsQuery.data?.items ?? [];
  const rawResources = resourcesQuery.data?.items ?? [];
  const rawPrompts = promptsQuery.data?.items ?? [];

  const totalItems =
    activeTab === "tools"
      ? (toolsQuery.data?.total ?? rawTools.length)
      : activeTab === "resources"
        ? (resourcesQuery.data?.total ?? rawResources.length)
        : (promptsQuery.data?.total ?? rawPrompts.length);

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(page, totalPages);

  const activeDataLoaded =
    activeTab === "tools"
      ? toolsQuery.data !== undefined
      : activeTab === "resources"
        ? resourcesQuery.data !== undefined
        : promptsQuery.data !== undefined;

  useEffect(() => {
    if (activeDataLoaded && page > totalPages) {
      setPage(totalPages);
    }
  }, [activeDataLoaded, page, totalPages]);

  const sliceIfNeeded = <T,>(items: T[]): T[] =>
    items.length > pageSize
      ? items.slice((safePage - 1) * pageSize, safePage * pageSize)
      : items;

  const tools = sliceIfNeeded(rawTools);
  const resources = sliceIfNeeded(rawResources);
  const prompts = sliceIfNeeded(rawPrompts);

  const activeCount =
    activeTab === "tools"
      ? tools.length
      : activeTab === "resources"
        ? resources.length
        : prompts.length;
  const startRow = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endRow =
    totalItems === 0
      ? 0
      : Math.min((safePage - 1) * pageSize + activeCount, totalItems);
  const useFlatList = sortBy === "estimated_tokens" || sortBy === "last_seen_at";

  const unsyncedEnabledServers = useMemo(() => {
    const items = serversQuery.data?.items ?? [];
    if (serverFilter === "__builtin_studio__") return [];
    const isEmpty = (s: UpstreamServerListResponse["items"][number]) =>
      (s.runtime?.tool_count ?? 0) +
        (s.runtime?.resource_count ?? 0) +
        (s.runtime?.prompt_count ?? 0) ===
      0;
    if (serverFilter) {
      return items.filter((s) => s.id === serverFilter && s.enabled && isEmpty(s));
    }
    return items.filter((s) => s.enabled && isEmpty(s));
  }, [serversQuery.data?.items, serverFilter]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        {!embedded ? (
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              Tools Browser &amp; Playground
            </h1>
            <p className="text-sm text-muted-foreground">
              Inspect discovered MCP capabilities, preview per-agent visibility,
              and test-invoke tools through the gateway.
            </p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Inspect discovered MCP capabilities, preview per-agent visibility, and test-invoke tools through the gateway.
          </p>
        )}

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label
            htmlFor="preview-agent-select"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
          >
            <Eye className="h-3.5 w-3.5" />
            Preview as Agent
          </label>
          <select
            id="preview-agent-select"
            aria-label="Preview as Agent"
            value={previewAgentId ?? ""}
            onChange={(e) => {
              const next = e.target.value || null;
              setPreviewAgentId(next);
              if (!next) {
                setVisibilityFilter("all");
              }
            }}
            className="h-9 rounded-md border border-border bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="">None (Admin View)</option>
            {(agentsQuery.data?.items ?? []).map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.machine_display_name} → {agent.display_name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {previewAgentId && (
        <div
          data-testid="preview-summary-bar"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-2.5 text-sm"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">Viewing as:</span>
            <span className="font-medium text-foreground">
              {activePreviewSummary
                ? `${activePreviewSummary.machine_display_name} → ${activePreviewSummary.agent_display_name}`
                : selectedAgent
                  ? `${selectedAgent.machine_display_name} → ${selectedAgent.display_name}`
                  : "—"}
            </span>
            {activePreviewSummary?.lazy_bm25_recommended && (
              <Status tone="warning">
                <Sparkles className="h-3 w-3" />
                Lazy BM25 recommended
              </Status>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-muted-foreground">
            <span>
              {activePreviewSummary
                ? `${activePreviewSummary.visible_tools_count} of ${activePreviewSummary.total_tools_count} tools visible`
                : "— tools visible"}
            </span>
            <span>·</span>
            <span>
              {activePreviewSummary
                ? `${formatTokens(activePreviewSummary.estimated_schema_tokens)} schema tokens`
                : "— schema tokens"}
            </span>
          </div>
          <p className="w-full text-xs text-muted-foreground">
            Live access controls active — toggling <strong>Allow</strong> /{" "}
            <strong>Deny</strong> on upstream tools updates this role&apos;s permissions immediately.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist" onKeyDown={moveAndSelect}
          aria-label="Capability type"
          className="inline-flex rounded-md border border-border bg-muted/40 p-0.5"
        >
          {(
            [
              { id: "tools", label: "Tools" },
              { id: "resources", label: "Resources" },
              { id: "prompts", label: "Prompts" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              role="tab"
              type="button"
              aria-selected={activeTab === tab.id}
              tabIndex={activeTab === tab.id ? 0 : -1}
              onClick={() => {
                setActiveTab(tab.id);
                setSelected(null);
              }}
              className={cn(
                "rounded px-3 py-1.5 text-xs font-medium transition-colors",
                activeTab === tab.id
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
          <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <input
              type="search"
              aria-label="Search catalog"
              placeholder="Search name, description, or server…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-9 w-full rounded-md border border-border bg-background pl-8 pr-8 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery("")}
                className="absolute right-2 top-2.5 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <select
            aria-label="Filter by server"
            value={serverFilter}
            onChange={(e) => {
              const next = e.target.value;
              setServerFilter(next);
              onServerFilterChange?.(next);
            }}
            className="h-9 rounded-md border border-border bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="">All servers</option>
            <option value="__builtin_studio__">OpenResearchStudio (Built-in)</option>
            {(serversQuery.data?.items ?? []).map((srv) => (
              <option key={srv.id} value={srv.id}>
                {srv.display_name} ({srv.slug})
              </option>
            ))}
          </select>

          <div className="inline-flex items-center gap-1">
            <select
              aria-label="Sort catalog"
              value={
                activeTab === "resources" && sortBy === "exposed_name"
                  ? "exposed_name"
                  : sortBy
              }
              onChange={(e) =>
                setSortBy(
                  e.target.value as
                    | "exposed_name"
                    | "name"
                    | "server_slug"
                    | "estimated_tokens"
                    | "last_seen_at"
                )
              }
              className="h-9 rounded-md border border-border bg-background px-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="exposed_name">
                {activeTab === "resources" ? "Sort: URI" : "Sort: Name"}
              </option>
              {activeTab === "resources" && (
                <option value="name">Sort: Title / Name</option>
              )}
              <option value="server_slug">Sort: Server</option>
              {activeTab === "tools" && (
                <option value="estimated_tokens">Sort: Schema Tokens</option>
              )}
              <option value="last_seen_at">Sort: Last Seen</option>
            </select>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Toggle sort direction"
              title={sortDir === "asc" ? "Ascending (click for descending)" : "Descending (click for ascending)"}
              onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
              className="h-9 w-9 shrink-0"
              data-testid="toggle-sort-dir-btn"
            >
              {sortDir === "asc" ? (
                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </Button>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => syncCatalogMutation.mutate()}
            disabled={syncCatalogMutation.isPending}
            className="h-9 gap-1.5 text-xs"
            data-testid="sync-catalog-btn"
          >
            <RefreshCw
              className={cn("h-3.5 w-3.5", syncCatalogMutation.isPending && "animate-spin")}
            />
            {syncCatalogMutation.isPending ? "Syncing…" : "Sync Catalog"}
          </Button>

          {previewAgentId && (
            <select
              aria-label="Filter by visibility"
              value={visibilityFilter}
              onChange={(e) =>
                setVisibilityFilter(e.target.value as VisibilityFilter)
              }
              className="h-9 rounded-md border border-border bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="all">All visibility</option>
              <option value="visible">Visible only</option>
              <option value="hidden">Hidden only</option>
            </select>
          )}
        </div>
      </div>

      {activeTab === "tools" &&
        unsyncedEnabledServers.length > 0 &&
        activeCount > 0 &&
        !activeQuery.isLoading && (
          <div
            data-testid="unsynced-servers-strip"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3.5 py-2 text-xs text-muted-foreground"
          >
            <span>
              {unsyncedEnabledServers.length} enabled on-demand MCP{" "}
              {unsyncedEnabledServers.length === 1 ? "server has" : "servers have"} not
              synced tools yet ({unsyncedEnabledServers.map((s) => s.display_name).join(", ")}).
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={syncCatalogMutation.isPending}
              onClick={() => syncCatalogMutation.mutate()}
              className="h-7 gap-1.5 text-xs"
            >
              <RefreshCw
                className={cn("h-3 w-3", syncCatalogMutation.isPending && "animate-spin")}
              />
              Sync Upstream Tools
            </Button>
          </div>
        )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-6">
          {activeQuery.isLoading ? (
            <Card>
              <CardContent className="space-y-3 p-4">
                <Skeleton className="h-5 w-1/3" />
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </CardContent>
            </Card>
          ) : activeQuery.isError ? (
            <Card>
              <CardContent className="flex items-center justify-between gap-3 p-4 text-sm text-status-failed">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>
                    {activeQuery.error instanceof Error
                      ? activeQuery.error.message
                      : "Failed to load catalog."}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void activeQuery.refetch()}
                >
                  Retry
                </Button>
              </CardContent>
            </Card>
          ) : activeCount === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground">
                {unsyncedEnabledServers.length > 0 && !trimmedSearch ? (
                  <>
                    <p>
                      {serverFilter && unsyncedEnabledServers.length === 1
                        ? `${unsyncedEnabledServers[0].display_name} has not synced its ${activeTab} catalog yet (on-demand startup).`
                        : "On-demand MCP server(s) haven't synced their tool catalog yet."}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => syncCatalogMutation.mutate()}
                      disabled={syncCatalogMutation.isPending}
                      className="gap-1.5"
                      data-testid="empty-sync-catalog-btn"
                    >
                      <RefreshCw
                        className={cn(
                          "h-3.5 w-3.5",
                          syncCatalogMutation.isPending && "animate-spin"
                        )}
                      />
                      {syncCatalogMutation.isPending
                        ? "Discovering…"
                        : "Discover & Sync Tools"}
                    </Button>
                  </>
                ) : (
                  <p>No {activeTab} match your current filters.</p>
                )}
              </CardContent>
            </Card>
          ) : (
            <>
              <CatalogList
                activeTab={activeTab}
                tools={tools}
                resources={resources}
                prompts={prompts}
                flatList={useFlatList}
                selected={resolvedSelected}
                onSelect={setSelected}
                previewAgentId={previewAgentId}
                togglingKey={togglingKey}
                onToggleRule={(params) => {
                  if (!previewAgentId) return;
                  toggleRuleMutation.mutate({
                    agentId: previewAgentId,
                    ...params,
                  });
                }}
              />

              <div
                data-testid="catalog-pagination-bar"
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground"
              >
                <div className="flex items-center gap-2">
                  <span className="tabular-nums">
                    Showing {startRow}–{endRow} of {totalItems}
                  </span>
                  <select
                    aria-label="Items per page"
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(1);
                    }}
                    className="h-7 rounded-md border border-input bg-background px-1.5 text-xs text-foreground"
                  >
                    {[10, 25, 50].map((sz) => (
                      <option key={sz} value={sz}>
                        {sz} / page
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 px-2 text-xs"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    Prev
                  </Button>
                  <span className="px-1 font-mono tabular-nums">
                    {safePage}/{totalPages}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 px-2 text-xs"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="lg:col-span-6 lg:sticky lg:top-4 lg:self-start">
          <ToolDetailPanel
            selected={resolvedSelected}
            previewAgentId={previewAgentId}
          />
        </div>
      </div>
    </div>
  );
}

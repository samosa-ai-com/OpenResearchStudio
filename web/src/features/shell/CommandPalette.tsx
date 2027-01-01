import { useEffect, useState } from "react";
import { useMatch, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Command } from "cmdk";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import {
  Activity,
  BookOpen,
  Bot,
  Brain,
  Compass,
  Database,
  FileCode2,
  FileText,
  FolderGit2,
  FolderInput,
  GitBranch,
  Inbox,
  Laptop,
  Palette,
  PenTool,
  RotateCw,
  ScrollText,
  Search,
  Send,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import { Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { studioApi, type ProjectSummary } from "@/features/studio/studioApi";
import { ApiClientError, api, type ApiSchemas } from "@/lib/api";
import { humanizeStage } from "@/lib/labels";
import { hasOpenModal, useDialog } from "@/lib/useDialog";
import { formatShortcut, isPrimaryModEvent } from "@/lib/shortcuts";

type UpstreamServerListResponse = ApiSchemas["UpstreamServerListResponse"];
type ToolCatalogListResponse = ApiSchemas["ToolCatalogListResponse"];
type MachineListResponse = ApiSchemas["MachineListResponse"];
type AgentListResponse = ApiSchemas["AgentListResponse"];

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  enabled: boolean;
}

/**
 * Every typed word has to appear as typed. The built-in matching also accepts letters scattered over
 * the text, so "settings" would find any project with a long enough name before the Settings page.
 */
function matchTypedWords(value: string, search: string): number {
  const text = value.toLowerCase();
  let score = 1;
  for (const word of search.toLowerCase().split(/\s+/).filter(Boolean)) {
    const at = text.indexOf(word);
    if (at < 0) return 0;
    const startsWord = at === 0 || !/[a-z0-9]/.test(text[at - 1]);
    score = Math.min(score, (startsWord ? 1 : 0.5) / (1 + at / 100));
  }
  return score;
}

export function CommandPalette({ open, onOpenChange, enabled }: CommandPaletteProps) {
  const navigate = useNavigate();
  const projectMatch = useMatch("/projects/:slug/*");
  const activeSlug = projectMatch?.params?.slug ?? null;
  const queryClient = useQueryClient();
  const [restartingId, setRestartingId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  useEffect(() => {
    if (!open) setSearch("");
  }, [open]);
  const hasQuery = search.trim().length > 0;

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (isPrimaryModEvent(event) && event.key.toLowerCase() === "k") {
        if (enabled && (open || !hasOpenModal())) {
          event.preventDefault();
          onOpenChange(!open);
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [enabled, open, onOpenChange]);

  const dialogRef = useDialog({ open, onClose: () => onOpenChange(false) });

  const projectsQuery = useQuery({
    queryKey: ["cmdk", "projects"],
    queryFn: () => studioApi.get<{ projects: ProjectSummary[] }>("/projects?light=true"),
    enabled: enabled && open,
    staleTime: 15_000,
  });

  const serversQuery = useQuery({
    queryKey: ["cmdk", "servers"],
    queryFn: () => api.get<UpstreamServerListResponse>("/api/v1/servers"),
    enabled: enabled && open,
    staleTime: 15_000,
  });

  const toolsQuery = useQuery({
    queryKey: ["cmdk", "tools"],
    queryFn: () =>
      api.get<ToolCatalogListResponse>("/api/v1/tools", {
        query: { limit: 100 },
      }),
    enabled: enabled && open,
    staleTime: 15_000,
  });

  const machinesQuery = useQuery({
    queryKey: ["cmdk", "machines"],
    queryFn: () => api.get<MachineListResponse>("/api/v1/machines"),
    enabled: enabled && open,
    staleTime: 15_000,
  });

  const agentsQuery = useQuery({
    queryKey: ["cmdk", "agents"],
    queryFn: () => api.get<AgentListResponse>("/api/v1/agents"),
    enabled: enabled && open,
    staleTime: 15_000,
  });

  if (!open) return null;

  function goTo(path: string) {
    onOpenChange(false);
    navigate(path);
  }

  async function handleRestartServer(serverId: string, slug: string) {
    if (restartingId) return;
    setRestartingId(serverId);
    try {
      await api.post(`/api/v1/servers/${encodeURIComponent(serverId)}/restart`);
      pushToast(`Restarted ${slug}`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["overview"] }),
        queryClient.invalidateQueries({ queryKey: ["cmdk", "servers"] }),
        queryClient.invalidateQueries({ queryKey: ["servers"] }),
      ]);
      onOpenChange(false);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : `Failed to restart ${slug}`;
      pushToast(msg, "destructive");
    } finally {
      setRestartingId(null);
    }
  }

  const projects = projectsQuery.data?.projects ?? [];
  const servers = serversQuery.data?.items ?? [];
  const tools = toolsQuery.data?.items ?? [];
  const machines = machinesQuery.data?.items ?? [];
  const agents = agentsQuery.data?.items ?? [];

  const headingClass =
    "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-muted-foreground";

  const itemClass =
    "flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-sm text-foreground aria-selected:bg-accent aria-selected:text-accent-foreground data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground";

  const studioActions = [
    { label: "Research Projects", path: "/", keywords: "home dashboard studies", Icon: FolderGit2 },
    { label: "Action Inbox", path: "/inbox", keywords: "requests human handoff upload antibot paywall secret", Icon: Inbox },
    { label: "Data Organizer", path: "/data", keywords: "datasets upload discover phi", Icon: Database },
    { label: "Skills & Memory Hub", path: "/hub", keywords: "skills memory second brain", Icon: Sparkles },
    { label: "Author Voice Profile", path: "/hub?tab=voice", keywords: "voice style stylometry writing edits", Icon: PenTool },
    { label: "Connect Agent", path: "/snippets", keywords: "snippet token harness claude codex cursor", Icon: FileCode2 },
    { label: "Access & Roles", path: "/clients", keywords: "clients devices rbac permissions", Icon: ShieldCheck },
    { label: "MCP Servers", path: "/servers", keywords: "mcp servers upstream tools presets", Icon: Server },
    { label: "Gateway Status", path: "/gateway", keywords: "health dashboard overview metrics", Icon: Activity },
    { label: "Tool Playground", path: "/servers?tab=playground", keywords: "tools catalog mcp search schemas", Icon: Wrench },
    { label: "Import Config", path: "/servers?tab=import", keywords: "import claude desktop json mcp", Icon: FolderInput },
    { label: "Setup Wizard", path: "/setup", keywords: "onboarding wizard install fields agent", Icon: Compass },
    { label: "Logs & Audit", path: "/logs", keywords: "stderr audit trail logs", Icon: ScrollText },
    { label: "Settings", path: "/settings", keywords: "preferences presets air defaults", Icon: Settings },
    { label: "Appearance", path: "/settings?tab=appearance", keywords: "theme dark light colors graphite slate", Icon: Palette },
  ];

  const activeProjectLinks = activeSlug
    ? [
        { label: "Data Organizer", path: `/projects/${encodeURIComponent(activeSlug)}/data`, Icon: Database },
        { label: "Files & Comments", path: `/projects/${encodeURIComponent(activeSlug)}/files`, Icon: FileText },
        { label: "Pipeline & Gates", path: `/projects/${encodeURIComponent(activeSlug)}/pipeline`, Icon: GitBranch },
        { label: "Literature", path: `/projects/${encodeURIComponent(activeSlug)}/literature`, Icon: BookOpen },
        { label: "Memory (Second Brain)", path: `/projects/${encodeURIComponent(activeSlug)}/memory`, Icon: Brain },
        { label: "Submission", path: `/projects/${encodeURIComponent(activeSlug)}/submission`, Icon: Send },
      ]
    : [];

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="focus:outline-none fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[14vh] backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={() => onOpenChange(false)}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <Command
          label="Global Command Palette"
          filter={matchTypedWords}
          className="flex flex-col"
        >
          <div className="flex items-center gap-2 border-b border-border px-3">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
            <Command.Input
              data-autofocus
              value={search}
              onValueChange={setSearch}
              placeholder="Jump to project, studio page, server, tool, or device..."
              className="h-11 w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
            <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
              ESC
            </kbd>
          </div>

          <Command.List className="max-h-[400px] overflow-y-auto p-2">
            {(projectsQuery.isError ||
              serversQuery.isError ||
              toolsQuery.isError ||
              machinesQuery.isError ||
              agentsQuery.isError) && (
              <div className="mb-2">
                <QueryErrorState
                  compact
                  title="Some search sources failed to load"
                  error={
                    projectsQuery.error ??
                    serversQuery.error ??
                    toolsQuery.error ??
                    machinesQuery.error ??
                    agentsQuery.error
                  }
                  onRetry={() => {
                    if (projectsQuery.isError) void projectsQuery.refetch();
                    if (serversQuery.isError) void serversQuery.refetch();
                    if (toolsQuery.isError) void toolsQuery.refetch();
                    if (machinesQuery.isError) void machinesQuery.refetch();
                    if (agentsQuery.isError) void agentsQuery.refetch();
                  }}
                />
              </div>
            )}
            <Command.Empty className="py-8 text-center text-sm text-muted-foreground">
              No matching projects, pages, servers, tools, or devices.
            </Command.Empty>

            {(projects.length > 0 || activeProjectLinks.length > 0) && (
              <Command.Group heading="Research Projects" className={headingClass}>
                {activeProjectLinks.map(({ label, path, Icon }) => (
                  <Command.Item
                    key={path}
                    value={`active project ${activeSlug} ${label}`}
                    onSelect={() => goTo(path)}
                    className={itemClass}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Icon className="h-4 w-4 shrink-0 text-primary" />
                      <span className="truncate">{label}</span>
                      <code className="truncate rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                        {activeSlug}
                      </code>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">Current</span>
                  </Command.Item>
                ))}
                {(hasQuery ? projects : projects.slice(0, 5)).map((p) => (
                  <Command.Item
                    key={p.id}
                    value={`project ${p.name} ${p.slug} ${p.current_phase} ${p.description}`}
                    onSelect={() => goTo(`/projects/${encodeURIComponent(p.slug)}/pipeline`)}
                    className={itemClass}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <FolderGit2 className="h-4 w-4 shrink-0 text-primary" />
                      <span className="truncate">{p.name}</span>
                      <code className="truncate rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                        {p.slug}
                      </code>
                    </span>
                    <Tag className="shrink-0">
                      {humanizeStage(p.current_phase)}
                    </Tag>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            <Command.Group heading="Actions" className={headingClass}>
              {(hasQuery ? studioActions : studioActions.slice(0, 6)).map(({ label, path, keywords, Icon }) => (
                <Command.Item
                  key={path}
                  value={`action ${label} ${keywords}`}
                  onSelect={() => goTo(path)}
                  className={itemClass}
                >
                  <span className="flex items-center gap-2">
                    <Icon className="h-4 w-4 text-primary" />
                    <span>{label}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">{path}</span>
                </Command.Item>
              ))}
            </Command.Group>

            {hasQuery && servers.length > 0 && (
              <Command.Group heading="Upstream Servers" className={headingClass}>
                {servers.map((server) => (
                  <Command.Item
                    key={server.id}
                    value={`server ${server.display_name} ${server.slug} ${server.transport}`}
                    onSelect={() => goTo("/servers")}
                    className={itemClass}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Server className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{server.display_name}</span>
                      <code className="truncate rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                        {server.slug}
                      </code>
                    </span>
                    <Status
                      tone={
                        server.runtime.health_state === "healthy"
                          ? "success"
                          : server.runtime.health_state === "degraded" ||
                              server.runtime.health_state === "restarting"
                            ? "warning"
                            : server.runtime.health_state === "failed"
                              ? "danger"
                              : "neutral"
                      } className="capitalize"
                    >
                      {server.runtime.health_state}
                    </Status>
                  </Command.Item>
                ))}
                {servers.map((server) => (
                  <Command.Item
                    key={`restart-${server.id}`}
                    value={`restart server ${server.display_name} ${server.slug}`}
                    onSelect={() => handleRestartServer(server.id, server.slug)}
                    className={itemClass}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <RotateCw className="h-4 w-4 shrink-0 text-status-restarting" />
                      <span className="truncate">
                        Restart <code className="font-mono">{server.slug}</code>
                      </span>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {restartingId === server.id ? "Restarting..." : "Action"}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {hasQuery && tools.length > 0 && (
              <Command.Group heading="Tools" className={headingClass}>
                {tools.slice(0, 30).map((tool) => (
                  <Command.Item
                    key={tool.full_namespaced_name}
                    value={`tool ${tool.exposed_name} ${tool.original_name} ${tool.server_slug}`}
                    onSelect={() =>
                      goTo(
                        `/servers?tab=playground&server=${encodeURIComponent(tool.server_id)}`
                      )
                    }
                    className={itemClass}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Wrench className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <code className="truncate text-xs">{tool.exposed_name}</code>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {tool.server_slug}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {hasQuery && machines.length > 0 && (
              <Command.Group heading="Client Devices" className={headingClass}>
                {machines.map((machine) => (
                  <Command.Item
                    key={machine.id}
                    value={`device machine ${machine.display_name} ${machine.slug}`}
                    onSelect={() => goTo("/clients")}
                    className={itemClass}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Laptop className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{machine.display_name}</span>
                      <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                        {machine.slug}
                      </code>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {machine.agent_count} agents
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {hasQuery && agents.length > 0 && (
              <Command.Group heading="Agents" className={headingClass}>
                {agents.map((agent) => (
                  <Command.Item
                    key={agent.id}
                    value={`agent ${agent.display_name} ${agent.slug} ${agent.machine_slug} ${agent.client_type}`}
                    onSelect={() => goTo("/clients")}
                    className={itemClass}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Bot className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{agent.display_name}</span>
                      <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                        {agent.machine_slug}/{agent.slug}
                      </code>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {agent.effective_tool_count} tools
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
          </Command.List>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <span><kbd className="rounded border border-border bg-background px-1 font-mono">{formatShortcut("K")}</kbd> Search</span>
            <span><kbd className="rounded border border-border bg-background px-1 font-mono">{formatShortcut("B")}</kbd> Sidebar</span>
            <span>In Files: <kbd className="rounded border border-border bg-background px-1 font-mono">{formatShortcut("P")}</kbd> Open file</span>
            <span><kbd className="rounded border border-border bg-background px-1 font-mono">{formatShortcut("S")}</kbd> Save</span>
            <span><kbd className="rounded border border-border bg-background px-1 font-mono">{formatShortcut("Enter")}</kbd> Submit comment</span>
          </div>
        </Command>
      </div>
    </div>
  );
}

import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { LoadError, SearchBox } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/status";
import { agentPrompts } from "@/features/studio/agentPrompts";
import { api } from "@/lib/api";
import { sseStore, useSseEvent } from "@/lib/sse";
import { useDialog } from "@/lib/useDialog";
import { ConnectionTest } from "./ConnectionTest";
import {
  presetsQuery,
  updateServer,
  type McpPresetDTO,
  type ServerListResponse,
} from "./queries";
import { ServerForm } from "./ServerForm";
import { ServerRow } from "./ServerList";
import { StderrDrawer } from "./StderrDrawer";
import { Suggestions } from "./Suggestions";
import {
  extractApiValidationErrors,
  formatLatencyMs,
  TRANSPORT_LABELS,
  type ServerTestResponseDTO,
  type UpstreamHealthState,
  type UpstreamServerDTO,
} from "./utils";

/** Fewer than this and the list is its own overview. */
const SEARCH_FROM = 6;

export default function ServersPage() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<{
    server: UpstreamServerDTO | null;
    preset: McpPresetDTO | null;
  } | null>(null);
  const [logOf, setLogOf] = useState<UpstreamServerDTO | null>(null);
  const [testing, setTesting] = useState<UpstreamServerDTO | null>(null);

  const serversQ = useQuery({
    queryKey: ["servers"],
    queryFn: () => api.get<ServerListResponse>("/api/v1/servers"),
  });
  const presetsQ = useQuery(presetsQuery);

  useEffect(() => {
    if (sseStore.getConnectionState() === "idle") sseStore.connect();
  }, []);
  useSseEvent("server.health", (event) => {
    updateServer(
      queryClient,
      (s) => s.id === event.server_id || s.slug === event.server_slug,
      (s) => ({
        ...s,
        runtime: {
          ...s.runtime,
          health_state: event.state as UpstreamHealthState,
          breaker_state: event.breaker_state as "closed" | "open" | "half_open",
          crashes_in_window: event.crashes_in_window,
          last_error: event.last_error,
        },
      })
    );
  });

  const testM = useMutation({
    mutationFn: (server: UpstreamServerDTO) =>
      api.post<ServerTestResponseDTO>("/api/v1/servers/test", {
        server_id: server.id,
        slug: server.slug,
        transport: server.transport,
        timeout_s: 20,
        try_upgrade_streamable_http: false,
      }),
  });
  const test = (server: UpstreamServerDTO) => {
    setTesting(server);
    testM.mutate(server);
  };

  const servers = serversQ.data?.items ?? [];
  const presets = presetsQ.data?.presets ?? [];
  const aboutOf = (server: UpstreamServerDTO) =>
    presets.find((preset) => preset.slug === server.slug)?.description;
  const query = search.trim().toLowerCase();
  const shown = servers.filter((server) =>
    [server.display_name, server.slug, ...(server.tags ?? []), aboutOf(server)]
      .join(" ")
      .toLowerCase()
      .includes(query)
  );

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">Upstream Tools</h1>
          <p className="text-sm text-muted-foreground">
            Servers that give your agents more tools, such as paper search or databases.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.addUpstreamServer()}
            label="Ask agent to add one"
            testId="ask-agent-add-server"
          />
          <Button type="button" onClick={() => setForm({ server: null, preset: null })}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add server
          </Button>
        </div>
      </div>

      {serversQ.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : serversQ.isError ? (
        <LoadError
          what="the servers"
          error={serversQ.error}
          onRetry={() => void serversQ.refetch()}
        />
      ) : servers.length > 0 ? (
        <section aria-label="Your servers" className="space-y-3">
          {servers.length >= SEARCH_FROM && (
            <SearchBox value={search} onChange={setSearch} label="Search your servers" />
          )}
          {shown.length > 0 ? (
            <ul className="divide-y divide-border border-y border-border">
              {shown.map((server) => (
                <ServerRow
                  key={server.id}
                  server={server}
                  description={aboutOf(server)}
                  onTest={test}
                  onLog={setLogOf}
                  onEdit={(s) => setForm({ server: s, preset: null })}
                />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Nothing matches "{search.trim()}".</p>
          )}
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">You have not added any yet.</p>
      )}

      <Suggestions
        presets={presets}
        startSubject={searchParams.get("category") ?? "all"}
        onSetUp={(preset) => setForm({ server: null, preset })}
      />

      {form && (
        <ServerForm server={form.server} preset={form.preset} onClose={() => setForm(null)} />
      )}
      <StderrDrawer server={logOf} onClose={() => setLogOf(null)} />
      {testing && (
        <TestDialog server={testing} onClose={() => setTesting(null)}>
          <ConnectionTest
            result={testM.data ?? null}
            isTesting={testM.isPending}
            error={testM.isError ? extractApiValidationErrors(testM.error).general : null}
            onRun={() => test(testing)}
          />
        </TestDialog>
      )}
    </div>
  );
}

function TestDialog({
  server,
  onClose,
  children,
}: {
  server: UpstreamServerDTO;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialogRef = useDialog({ open: true, onClose });
  const { p95_latency_ms: latency, active_sessions: sessions } = server.runtime ?? {};
  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="test-title"
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs focus:outline-none"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="max-h-full w-full max-w-xl space-y-4 overflow-y-auto rounded-xl border border-border bg-card p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 id="test-title" className="text-base font-semibold">
              Test {server.display_name}
            </h2>
            <div className="flex flex-wrap items-center gap-x-2">
              <Tag>{TRANSPORT_LABELS[server.transport]}</Tag>
              <Tag className="font-mono">{server.namespace_prefix || `${server.slug}__`}</Tag>
              {typeof latency === "number" && <Tag>answers in {formatLatencyMs(latency)}</Tag>}
              {sessions ? <Tag>{sessions} in use</Tag> : null}
            </div>
          </div>
          <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}

import { useCallback, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass, Status } from "@/components/ui/status";
import { SafeLink } from "@/features/clients/SafeLink";
import { agentPrompts } from "@/features/studio/agentPrompts";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import { api, type ApiSchemas } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { useSseEvent, type ClientConnectedEvent } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { describeAddress, isThisComputer } from "./addresses";
import { ManualSetup, type RouteStyle } from "./ManualSetup";

type Snippets = ApiSchemas["AgentSnippetsResponseDTO"];
type NewToken = ApiSchemas["ClientTokenCreateResponse"];

const WORKS_FOR = [
  { value: "1", label: "1 day" },
  { value: "30", label: "30 days" },
  { value: "", label: "Until I revoke it" },
];

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.75rem_1fr] gap-x-3">
      <span
        aria-hidden="true"
        className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground"
      >
        {number}
      </span>
      <div className="min-w-0 space-y-3">
        <h2 className="text-base font-semibold leading-7">{title}</h2>
        {children}
      </div>
    </li>
  );
}

function CreateToken({
  agentId,
  onCreated,
}: {
  agentId: string;
  onCreated: (token: string) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [days, setDays] = useState("1");
  const [copied, setCopied] = useState(false);
  const createM = useMutation({
    mutationFn: () =>
      api.post<NewToken>(`/api/v1/agents/${encodeURIComponent(agentId)}/tokens`, {
        label: name.trim() || "my-agent",
        ttl_days: days ? Number(days) : null,
      }),
    onSuccess: (res) => {
      onCreated(res.token);
      for (const key of ["agent-tokens", "all-tokens", "agents", "machines"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });

  if (createM.data) {
    const { token, token_record } = createM.data;
    return (
      <div data-testid="minted-token-panel" className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <code
            data-testid="generated-token-value"
            className="min-w-0 flex-1 select-all overflow-x-auto rounded-md border border-border bg-muted/60 px-3 py-2 font-mono text-xs"
          >
            {token}
          </code>
          <Button
            type="button"
            onClick={() =>
              void copyToClipboard(token, { label: "Token" }).then((res) => {
                if (!res.ok) return;
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              })
            }
          >
            {copied ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Copy className="h-4 w-4" aria-hidden="true" />
            )}
            {copied ? "Copied" : "Copy token"}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          Copy it now, it is not shown again.
          {token_record.expires_at &&
            ` It works until ${new Date(token_record.expires_at).toLocaleDateString()}.`}{" "}
          <TextButton onClick={() => createM.reset()}>Create another</TextButton>
        </p>
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        createM.mutate();
      }}
      className="space-y-2"
    >
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Name" className="w-56">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., cursor-laptop"
          />
        </Field>
        <Field label="Works for" className="w-44">
          <select value={days} onChange={(e) => setDays(e.target.value)} className={selectClass}>
            {WORKS_FOR.map((choice) => (
              <option key={choice.label} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </Field>
        <Button type="submit" disabled={createM.isPending}>
          {createM.isPending ? "Creating..." : "Create token"}
        </Button>
      </div>
      {createM.isError && (
        <p role="alert" className="text-sm text-danger">
          {createM.error.message}
        </p>
      )}
    </form>
  );
}

/** Two steps to connect an agent as one role. Give it `key={agentId}`, so another role starts over. */
export function ConnectSteps({ agentId }: { agentId: string }) {
  const [address, setAddress] = useState<string | null>(null);
  const [route, setRoute] = useState<RouteStyle>("unified");
  const [token, setToken] = useState("");
  const [connected, setConnected] = useState<ClientConnectedEvent | null>(null);

  useSseEvent(
    "client.connected",
    useCallback(
      (event: ClientConnectedEvent) => {
        if (event.agent_id === agentId) setConnected(event);
      },
      [agentId]
    )
  );

  const snippetsQ = useQuery({
    queryKey: ["agent-snippets", agentId, address, route],
    queryFn: () =>
      api.get<Snippets>(`/api/v1/agents/${encodeURIComponent(agentId)}/snippets`, {
        query: { ...(address ? { base_url: address } : {}), route_style: route },
      }),
    placeholderData: (previous) => previous,
  });
  const reachQ = useQuery({
    queryKey: ["auth", "status"],
    queryFn: () => api.get<ApiSchemas["AuthStatusResponse"]>("/api/v1/auth/status"),
    retry: false,
    staleTime: 15_000,
  });
  const data = snippetsQ.data;

  if (snippetsQ.isError) {
    return (
      <LoadError
        what="the setup steps"
        error={snippetsQ.error}
        onRetry={() => void snippetsQ.refetch()}
      />
    );
  }
  if (!data) return <Skeleton className="h-64 w-full" />;

  const current = address ?? data.base_url;
  const known = data.candidate_base_urls.some((c) => c.url === current);
  const here = isThisComputer(current);
  const unreachable =
    current.startsWith("http://") && !here && reachQ.data?.lan_mode_enabled === false;
  const secret = token.trim();
  const message = (withToken?: string) =>
    agentPrompts.selfConfigureHarness(data.endpoint_url, data.agent_display_name, Boolean(secret), {
      token: withToken,
      isLoopbackUrl: here,
    });

  return (
    <div className="space-y-8">
      <ol className="space-y-8">
        <Step number={1} title="Create a token">
          <CreateToken agentId={agentId} onCreated={setToken} />
        </Step>
        <Step number={2} title="Paste this message into your agent">
          <p className="text-sm text-muted-foreground">
            The agent sets itself up. It works with Claude Code, Codex, Cursor, OpenCode and others.
          </p>
          <Field label="Where does the agent run?" className="max-w-md">
            <select
              value={current}
              onChange={(e) => setAddress(e.target.value)}
              className={selectClass}
            >
              {!known && <option value={current}>At {current}</option>}
              {data.candidate_base_urls.map((candidate) => (
                <option key={candidate.url} value={candidate.url}>
                  {describeAddress(candidate)}
                </option>
              ))}
            </select>
          </Field>
          {unreachable && (
            <p className="text-sm text-warning">
              Other computers cannot reach the studio yet. Open it for them in{" "}
              <SafeLink to="/settings?tab=network" className={cn(factLinkClass, "font-medium")}>
                Settings
              </SafeLink>
              .
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <AgentPromptButton
              prompt={message()}
              label="Copy message"
              testId="copy-self-setup-prompt"
              variant="secondary"
            />
            {secret && (
              <AgentPromptButton
                prompt={message(secret)}
                label="Copy message with token"
                testId="copy-self-setup-prompt-with-token"
                variant="outline"
              />
            )}
            {connected && (
              <Status tone="success">
                Connected{connected.client_name ? `: ${connected.client_name}` : ""}
              </Status>
            )}
          </div>
        </Step>
      </ol>

      <Fold title="Set it up by hand" hint="Cursor, Claude, Codex, OpenCode">
        <ManualSetup
          data={data}
          token={token}
          onToken={setToken}
          onAddress={setAddress}
          route={route}
          onRoute={setRoute}
        />
      </Fold>
    </div>
  );
}

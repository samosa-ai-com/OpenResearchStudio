import { useCallback, useEffect, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { ConnectSteps } from "@/components/snippets/ConnectSteps";
import { isThisComputer } from "@/components/snippets/addresses";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { Status } from "@/components/ui/status";
import { sortRoles } from "@/features/clients/roles";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import { api } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import {
  sseStore,
  useSseEvent,
  type ClientConnectedEvent,
} from "@/lib/sse";
import { AGENT_OPTIONS } from "../constants";
import type { AgentListResponse } from "../types";
import { StepActions } from "./StepActions";

export function AgentStep({
  titleRef,
  onBack,
  onNext,
}: {
  titleRef: RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onNext: () => void;
}) {
  const [agentId, setAgentId] = useState("claude-code");
  const [connectedEvent, setConnectedEvent] =
    useState<ClientConnectedEvent | null>(null);

  const agentsQuery = useQuery({
    queryKey: ["agents"],
    queryFn: () => api.get<AgentListResponse>("/api/v1/agents"),
    retry: false,
  });

  useEffect(() => {
    sseStore.connect({ topics: ["client.connected", "server.health"] });
    return () => {
      sseStore.disconnect();
    };
  }, []);

  useSseEvent(
    "client.connected",
    useCallback((event: ClientConnectedEvent) => {
      setConnectedEvent(event);
    }, [])
  );

  const agents = agentsQuery.data?.items ?? [];
  const localAgents = agents.filter((agent) => agent.machine_slug === "local");
  const role = sortRoles(localAgents.length > 0 ? localAgents : agents)[0] ?? null;
  const here =
    typeof window !== "undefined" && isThisComputer(window.location.origin);
  const command = `ors setup-agent ${agentId} --verify`;
  const hasSeenAgent = agents.some((agent) => Boolean(agent.last_seen_at));

  const roleContent = agentsQuery.isLoading ? (
    <Skeleton className="h-64 w-full" />
  ) : agentsQuery.isError ? (
    <LoadError
      what="the roles"
      error={agentsQuery.error}
      onRetry={() => void agentsQuery.refetch()}
    />
  ) : role ? (
    <ConnectSteps key={role.id} agentId={role.id} />
  ) : null;

  return (
    <div className="space-y-6">
      <h2
        ref={titleRef}
        tabIndex={-1}
        className="text-lg font-semibold focus:outline-none"
      >
        Connect your agent
      </h2>

      {here ? (
        <div className="space-y-4">
          <Field label="Which agent do you use?" className="max-w-xs">
            <select
              value={agentId}
              onChange={(e) => setAgentId(e.target.value)}
              className={selectClass}
            >
              {AGENT_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>

          <p className="text-sm">Run this in a terminal on this computer:</p>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
            <code className="break-all font-mono text-sm">{command}</code>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                void copyToClipboard(command, { label: "the command" })
              }
            >
              Copy command
            </Button>
          </div>

          <p className="text-sm text-muted-foreground">
            It gives your agent its own access and keeps the other servers it has.
          </p>

          <Fold title="Without a terminal" hint="copy a message for your agent">
            {roleContent}
          </Fold>
        </div>
      ) : (
        roleContent
      )}

      <div role="status">
        {connectedEvent ? (
          <Status tone="success">
            Connected
            {connectedEvent.client_name ? `: ${connectedEvent.client_name}` : ""}
          </Status>
        ) : hasSeenAgent ? (
          <Status tone="success">An agent is connected</Status>
        ) : (
          <p className="text-sm text-muted-foreground">Waiting for your agent...</p>
        )}
      </div>

      <StepActions onBack={onBack} nextLabel="Continue" onNext={onNext} />
    </div>
  );
}

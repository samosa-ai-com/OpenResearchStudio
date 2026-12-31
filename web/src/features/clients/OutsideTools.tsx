import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { agentPrompts } from "@/features/studio/agentPrompts";
import { selectClass } from "@/features/studio/pipeline/Field";
import { ApiClientError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { SafeLink } from "./SafeLink";
import {
  applyOptimisticCapabilityToggle,
  applyOptimisticServerMode,
  buildRulesForMode,
  buildRulesFromServerItems,
  deriveServerMode,
  getCapabilityKey,
  type AccessRuleBatchReplaceRequest,
  type AccessRuleBatchReplaceResponse,
  type MatrixCapabilityItemDTO,
  type MatrixServerEntryDTO,
  type PermissionMatrixResponseDTO,
  type ServerPermissionMode,
} from "./utils";

type CapabilityKind = "tool" | "resource" | "prompt";

const KINDS: { kind: CapabilityKind; list: "tools" | "resources" | "prompts"; title: string }[] = [
  { kind: "tool", list: "tools", title: "Tools" },
  { kind: "resource", list: "resources", title: "Files and data" },
  { kind: "prompt", list: "prompts", title: "Ready-made prompts" },
];

/**
 * Which tools from other servers may be used. For a role these are its own rules; for a device they
 * are a limit that none of its roles can get around.
 */
export function OutsideTools({
  scopeType,
  scopeId,
}: {
  scopeType: "agent" | "machine";
  scopeId: string;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["rules-matrix", scopeType, scopeId] as const;
  const [opened, setOpened] = useState<string | null>(null);

  const matrixQ = useQuery({
    queryKey,
    queryFn: () =>
      api.get<PermissionMatrixResponseDTO>("/api/v1/rules/matrix", {
        query: { scope_type: scopeType, scope_id: scopeId },
      }),
  });
  const matrix = matrixQ.data;

  // The list shows the change at once and takes it back if saving fails.
  const saveM = useMutation({
    mutationFn: ({ next, mode }: { next: MatrixServerEntryDTO; mode?: "denied" | "all_tools" }) => {
      const body: AccessRuleBatchReplaceRequest = {
        expected_policy_version: matrix?.policy_version ?? 0,
        server_id: next.server_id,
        rules: mode ? buildRulesForMode(next.server_id, mode) : buildRulesFromServerItems(next),
      };
      return api.put<AccessRuleBatchReplaceResponse>(`/api/v1/rules/${scopeType}/${scopeId}`, body);
    },
    onMutate: async ({ next }) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<PermissionMatrixResponseDTO>(queryKey);
      if (previous) {
        queryClient.setQueryData<PermissionMatrixResponseDTO>(queryKey, {
          ...previous,
          servers: previous.servers.map((s) => (s.server_id === next.server_id ? next : s)),
        });
      }
      return { previous };
    },
    onSuccess: (res) => {
      queryClient.setQueryData<PermissionMatrixResponseDTO>(
        queryKey,
        (now) => now && { ...now, policy_version: res.policy_version }
      );
      for (const key of ["rules-matrix", "agents", "machines"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      pushToast("Saved");
    },
    onError: (err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
      if (err instanceof ApiClientError && err.status === 409) {
        void queryClient.invalidateQueries({ queryKey });
        pushToast("Someone else changed this. Here is the latest; try again.", "destructive");
        return;
      }
      pushToast(err instanceof Error ? err.message : "Could not save the change", "destructive");
    },
  });

  if (matrixQ.isLoading) return <Skeleton className="h-24 w-full" />;
  if (matrixQ.isError) {
    return (
      <LoadError
        what="the outside tools"
        error={matrixQ.error}
        onRetry={() => void matrixQ.refetch()}
      />
    );
  }
  if (!matrix?.servers?.length) {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
        <span>
          None added yet.{" "}
          <SafeLink to="/servers" className={cn(factLinkClass, "text-foreground")}>
            Add some in Upstream Tools
          </SafeLink>
        </span>
        <AgentPromptButton
          prompt={agentPrompts.addUpstreamServer()}
          label="Ask Agent to Add Server"
          size="xs"
          testId="matrix-empty-ask-agent-add-server"
        />
      </div>
    );
  }

  return (
    <ul className="divide-y divide-border border-y border-border" data-testid="outside-tools">
      {matrix.servers.map((server) => (
        <ServerRow
          key={server.server_id}
          server={server}
          blockedByDevice={scopeType === "agent" && server.machine_ceiling_blocked}
          open={opened === server.server_id}
          onOpen={() =>
            setOpened((was) => (was === server.server_id ? null : server.server_id))
          }
          onMode={(mode) => saveM.mutate({ next: applyOptimisticServerMode(server, mode), mode })}
          onToggle={(kind, item) => {
            const key = getCapabilityKey(kind, item);
            if (!key || item.locked_by_machine_ceiling) return;
            saveM.mutate({
              next: applyOptimisticCapabilityToggle(server, kind, key, !item.agent_allowed),
            });
          }}
        />
      ))}
    </ul>
  );
}

function ServerRow({
  server,
  blockedByDevice,
  open,
  onOpen,
  onMode,
  onToggle,
}: {
  server: MatrixServerEntryDTO;
  blockedByDevice: boolean;
  open: boolean;
  onOpen: () => void;
  onMode: (mode: "denied" | "all_tools") => void;
  onToggle: (kind: CapabilityKind, item: MatrixCapabilityItemDTO) => void;
}) {
  const name = server.server_display_name;
  const { mode, allowedAllCaps, totalAllCaps } = deriveServerMode(server);
  const listId = `outside-${server.server_id}`;
  const choices: { value: ServerPermissionMode; label: string }[] = [
    { value: "denied", label: "Blocked" },
    { value: "all_tools", label: "Everything" },
    // Not a choice of its own: it is what ticking single tools leads to.
    ...(mode === "custom"
      ? [{ value: mode, label: `Only ${allowedAllCaps} of ${totalAllCaps}` }]
      : []),
  ];

  return (
    <li data-testid={`matrix-server-${server.server_slug}`} className="py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-40 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-sm font-medium">{name}</span>
          {!server.server_enabled && <Status tone="neutral">Switched off</Status>}
          {blockedByDevice && (
            <Status tone="warning">
              <Lock className="h-3 w-3" aria-hidden="true" />
              Blocked for this device
            </Status>
          )}
        </div>
        {totalAllCaps > 0 && (
          <TextButton aria-expanded={open} aria-controls={listId} onClick={onOpen}>
            {open ? "Close" : "Choose tools"}
            <span className="sr-only"> of {name}</span>
          </TextButton>
        )}
        <select
          aria-label={`What may be used from ${name}`}
          value={mode}
          disabled={blockedByDevice}
          onChange={(e) => {
            if (e.target.value !== "custom") onMode(e.target.value as "denied" | "all_tools");
          }}
          className={cn(selectClass, "w-36 disabled:cursor-not-allowed disabled:opacity-60")}
        >
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </div>
      {open && (
        <div id={listId} className="mt-3 space-y-4 md:pl-4">
          {KINDS.map(({ kind, list, title }) =>
            server[list].length === 0 ? null : (
              <fieldset key={kind}>
                <legend className="text-xs font-semibold text-muted-foreground">{title}</legend>
                <ul>
                  {server[list].map((item) => (
                    <CapabilityRow
                      key={getCapabilityKey(kind, item)}
                      kind={kind}
                      item={item}
                      onToggle={() => onToggle(kind, item)}
                    />
                  ))}
                </ul>
              </fieldset>
            )
          )}
        </div>
      )}
    </li>
  );
}

function CapabilityRow({
  kind,
  item,
  onToggle,
}: {
  kind: CapabilityKind;
  item: MatrixCapabilityItemDTO;
  onToggle: () => void;
}) {
  const key = getCapabilityKey(kind, item);
  const locked = item.locked_by_machine_ceiling;
  return (
    <li>
      <label
        className={cn(
          "flex items-start gap-3 rounded-md px-2 py-2 text-sm",
          locked ? "cursor-not-allowed" : "cursor-pointer hover:bg-muted/50"
        )}
      >
        <input
          type="checkbox"
          checked={!locked && item.agent_allowed}
          disabled={locked}
          aria-label={`Allow ${kind} ${key}`}
          onChange={onToggle}
          className="mt-1 h-4 w-4 shrink-0 accent-primary disabled:cursor-not-allowed"
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-3">
            <code className="break-all font-mono text-xs font-medium">{key}</code>
            {item.is_aliased && item.exposed_name && (
              <Tag className="font-mono">shown to agents as {item.exposed_name}</Tag>
            )}
            {item.destructive_hint && (
              <Status tone="danger">Can delete or overwrite</Status>
            )}
            {locked && (
              <Status tone="warning">
                <Lock className="h-3 w-3" aria-hidden="true" />
                Blocked for this device
              </Status>
            )}
          </span>
          {item.description && (
            <span className="line-clamp-2 text-muted-foreground">{item.description}</span>
          )}
        </span>
      </label>
    </li>
  );
}

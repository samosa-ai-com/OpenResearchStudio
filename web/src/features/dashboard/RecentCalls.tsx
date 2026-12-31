import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Status, Tag, factLinkClass } from "@/components/ui/status";
import { formatRelativeTime } from "@/features/clients/utils";
import { useSseEvent } from "@/lib/sse";
import { cn } from "@/lib/utils";
import {
  callActorLabel,
  callProblem,
  callServerName,
  fullLocalTime,
  toolDisplayName,
  type AuditLogDTO,
  type OverviewTopologyDTO,
} from "./helpers";

export function RecentCalls({
  initialCalls,
  topology,
}: {
  initialCalls: AuditLogDTO[];
  topology: OverviewTopologyDTO;
}) {
  const [liveCalls, setLiveCalls] = useState<AuditLogDTO[]>([]);

  useEffect(() => {
    setLiveCalls([]);
  }, [initialCalls]);

  const handleAuditEvent = useCallback((payload: Record<string, unknown>) => {
    // Skip in-flight starts and old synthetic notes; only completed calls belong here.
    if (payload.phase === "started" || payload.source === "human_inbox") {
      return;
    }
    const entry: AuditLogDTO = {
      id: typeof payload.id === "number" ? payload.id : Date.now(),
      ts: typeof payload.ts === "string" ? payload.ts : new Date().toISOString(),
      actor_type: (payload.actor_type as AuditLogDTO["actor_type"]) ?? "agent",
      agent_display_name:
        typeof payload.agent_display_name === "string"
          ? payload.agent_display_name
          : null,
      agent_id: typeof payload.agent_id === "string" ? payload.agent_id : null,
      machine_display_name:
        typeof payload.machine_display_name === "string"
          ? payload.machine_display_name
          : null,
      machine_id:
        typeof payload.machine_id === "string" ? payload.machine_id : null,
      mcp_method:
        typeof payload.mcp_method === "string"
          ? payload.mcp_method
          : "tools/call",
      server_slug:
        typeof payload.server_slug === "string" ? payload.server_slug : null,
      tool_name:
        typeof payload.tool_name === "string" ? payload.tool_name : null,
      status: (payload.status as AuditLogDTO["status"]) ?? "ok",
      duration_ms:
        typeof payload.duration_ms === "number" ? payload.duration_ms : 0,
      error_code:
        typeof payload.error_code === "string" ? payload.error_code : null,
      redacted_args:
        typeof payload.redacted_args === "string"
          ? payload.redacted_args
          : null,
      token_prefix:
        typeof payload.token_prefix === "string" ? payload.token_prefix : null,
      client_ip:
        typeof payload.client_ip === "string" ? payload.client_ip : null,
    };

    setLiveCalls((prev) => {
      const deduped = prev.filter((item) => item.id !== entry.id);
      return [entry, ...deduped].slice(0, 25);
    });
  }, []);

  useSseEvent("audit.entry", handleAuditEvent);

  const seenIds = new Set<number>();
  const mergedCalls: AuditLogDTO[] = [];
  for (const item of [...liveCalls, ...initialCalls]) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    mergedCalls.push(item);
    if (mergedCalls.length >= 6) break;
  }

  return (
    <section aria-label="Recent calls" className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-medium">Recent calls</h2>
        {mergedCalls.length > 0 && (
          <Link to="/logs" className={cn(factLinkClass, "text-sm")}>
            All calls
          </Link>
        )}
      </div>
      {mergedCalls.length === 0 ? (
        <p className="text-sm text-muted-foreground">No calls yet.</p>
      ) : (
        <ul className="divide-y divide-border">
          {mergedCalls.map((call) => {
            const problem = callProblem(call.status);
            const serverName = callServerName(topology, call.server_slug);
            return (
              <li
                key={call.id}
                className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <code className="break-all font-mono text-sm text-foreground">
                      {toolDisplayName(call)}
                    </code>
                    {problem && (
                      <Status tone={problem.tone}>{problem.label}</Status>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                    {serverName && <Tag>{serverName}</Tag>}
                    <Tag>{callActorLabel(call)}</Tag>
                  </div>
                </div>
                <time
                  dateTime={call.ts}
                  title={fullLocalTime(call.ts)}
                  className="shrink-0 text-sm text-muted-foreground"
                >
                  {formatRelativeTime(call.ts)}
                </time>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

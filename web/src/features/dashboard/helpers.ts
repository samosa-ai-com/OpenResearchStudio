import type { StatusTone } from "@/components/ui/status";
import type { ApiSchemas } from "@/lib/api";
import { plural } from "@/lib/labels";

export type OverviewResponseDTO = ApiSchemas["OverviewResponseDTO"];
export type AttentionItemDTO = ApiSchemas["AttentionItemDTO"];
export type AuditLogDTO = ApiSchemas["AuditLogDTO"];
export type OverviewTopologyDTO = ApiSchemas["OverviewTopologyDTO"];
export type OverviewServerDTO = ApiSchemas["OverviewServerDTO"];
export type OverviewAgentDTO = ApiSchemas["OverviewAgentDTO"];
export type OverviewMachineDTO = ApiSchemas["OverviewMachineDTO"];
export type SparklineBucketDTO = ApiSchemas["SparklineBucketDTO"];

export interface AttentionRow {
  key: string;
  targetType: string;
  targetId: string;
  name: string;
  tone: StatusTone;
  text: string;
  note: string | null;
  canRestart: boolean;
  linkTo: string | null;
  linkLabel: string | null;
}

export function finiteNumber(value: number | undefined | null): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function findAgent(
  topology: OverviewTopologyDTO,
  id: string
): OverviewAgentDTO | undefined {
  for (const machine of topology.machines ?? []) {
    const found = (machine.agents ?? []).find((agent) => agent.id === id);
    if (found) return found;
  }
  return undefined;
}

function countAgents(topology: OverviewTopologyDTO): number {
  return (topology.machines ?? []).reduce(
    (total, machine) => total + (machine.agents?.length ?? 0),
    0
  );
}

export function buildAttentionRows(
  items: AttentionItemDTO[],
  topology: OverviewTopologyDTO
): AttentionRow[] {
  const servers = topology.servers ?? [];
  const queuedServers = new Set(
    items.filter((item) => item.target_type === "server").map((item) => item.target_id)
  );
  const derived: AttentionItemDTO[] = servers
    .filter(
      (server) =>
        server.enabled &&
        (server.health_state === "failed" || server.health_state === "degraded") &&
        !queuedServers.has(server.id)
    )
    .map((server) => {
      const severity: AttentionItemDTO["severity"] =
        server.health_state === "failed" ? "error" : "warning";
      return {
        kind: `server_${server.health_state}`,
        severity,
        title: server.display_name,
        message: "",
        target_type: "server",
        target_id: server.id,
        action_hint: "",
      };
    });

  return [...items, ...derived].map((item, index) => {
    const server =
      item.target_type === "server"
        ? servers.find((entry) => entry.id === item.target_id)
        : undefined;
    const agent =
      item.target_type === "agent" ? findAgent(topology, item.target_id) : undefined;
    const name = server?.display_name ?? agent?.display_name ?? item.title;

    let tone: StatusTone;
    let text: string;
    let note: string | null = null;
    switch (item.kind) {
      case "server_failed":
        tone = "danger";
        text = `${name} is not working`;
        break;
      case "server_degraded":
        tone = "warning";
        text = `${name} is unstable`;
        break;
      case "server_restarting":
        tone = "info";
        text = `${name} is restarting`;
        break;
      case "lazy_discovery_recommended":
        tone = "warning";
        text = `${name} gets many tools at once`;
        note =
          "It works better when it searches for them. Choose that in the settings of the role.";
        break;
      default:
        tone =
          item.severity === "error"
            ? "danger"
            : item.severity === "warning"
              ? "warning"
              : "info";
        text = item.title;
        note = item.message.trim() ? item.message : null;
    }

    const linkTo =
      item.target_type === "server"
        ? "/servers"
        : item.target_type === "agent"
          ? "/clients"
          : null;
    const linkLabel =
      item.target_type === "server"
        ? "Open Upstream Tools"
        : item.target_type === "agent"
          ? "Open Access & Roles"
          : null;

    return {
      key: `${item.target_type}-${item.target_id}-${item.kind}-${index}`,
      targetType: item.target_type,
      targetId: item.target_id,
      name,
      tone,
      text,
      note,
      canRestart: item.target_type === "server" && item.kind !== "server_restarting",
      linkTo,
      linkLabel,
    };
  });
}

export function daySummary(kpis: OverviewResponseDTO["kpis"] | undefined): {
  text: string;
  hasCalls: boolean;
} {
  const calls = finiteNumber(kpis?.calls_24h);
  if (calls === undefined || calls === 0) {
    return { text: "No calls yet", hasCalls: false };
  }
  const parts = [plural(calls, "call")];
  const failed = finiteNumber(kpis?.errors_24h);
  if (failed !== undefined && failed > 0) parts.push(`${failed} failed`);
  const refused = finiteNumber(kpis?.denied_24h);
  if (refused !== undefined && refused > 0) parts.push(`${refused} refused`);
  return { text: parts.join(", "), hasCalls: true };
}

export function serverSummaryText(
  kpis: OverviewResponseDTO["kpis"] | undefined
): string | null {
  const enabled = finiteNumber(kpis?.upstreams_enabled);
  const healthy = finiteNumber(kpis?.upstreams_healthy);
  if (enabled === undefined || healthy === undefined) return null;
  const running = healthy === 0 ? "none running" : `${healthy} running`;
  return `${plural(enabled, "server")} on, ${running}`;
}

export function connectionsText(
  kpis: OverviewResponseDTO["kpis"] | undefined
): string | null {
  const active = finiteNumber(kpis?.active_sessions);
  if (active === undefined || active === 0) return null;
  return plural(active, "open connection");
}

export function devicesRolesText(
  kpis: OverviewResponseDTO["kpis"] | undefined
): string | null {
  const parts: string[] = [];
  const devices = finiteNumber(kpis?.machines_total);
  if (devices !== undefined) parts.push(plural(devices, "device"));
  const roles = finiteNumber(kpis?.agents_total);
  if (roles !== undefined) parts.push(plural(roles, "role"));
  return parts.length > 0 ? parts.join(", ") : null;
}

export function whoCanUseHint(
  kpis: OverviewResponseDTO["kpis"] | undefined,
  topology: OverviewTopologyDTO
): string {
  const roles = finiteNumber(kpis?.agents_total) ?? countAgents(topology);
  const servers = (topology.servers ?? []).filter((server) => server.enabled).length;
  return `${plural(roles, "role")}, ${plural(servers, "server")}`;
}

export function roleServersText(
  agentId: string,
  topology: OverviewTopologyDTO
): string {
  const enabledServers = new Map(
    (topology.servers ?? [])
      .filter((server) => server.enabled)
      .map((server) => [server.id, server])
  );
  const labels: string[] = [];
  for (const edge of topology.edges ?? []) {
    if (edge.agent_id !== agentId) continue;
    const server = enabledServers.get(edge.server_id);
    if (!server) continue;
    labels.push(
      `${server.display_name} (${plural(edge.allowed_tool_count, "tool")})`
    );
  }
  return labels.length > 0 ? labels.join(", ") : "No servers";
}

export function callServerName(
  topology: OverviewTopologyDTO,
  slug: string | null | undefined
): string | null {
  if (!slug) return null;
  const server = (topology.servers ?? []).find((entry) => entry.slug === slug);
  return server?.display_name ?? slug;
}

export function toolDisplayName(call: AuditLogDTO): string {
  if (!call.tool_name) return call.mcp_method;
  if (call.server_slug && call.tool_name.startsWith(`${call.server_slug}__`)) {
    return call.tool_name.slice(call.server_slug.length + 2);
  }
  return call.tool_name;
}

export function callActorLabel(call: AuditLogDTO): string {
  if (call.actor_type === "admin_playground") return "You, in Tools Catalog";
  if (call.actor_type === "agent") {
    const agent = call.agent_display_name?.trim();
    const machine = call.machine_display_name?.trim();
    if (agent && machine) return `${agent} on ${machine}`;
    if (agent) return agent;
    if (machine) return machine;
    return "An agent";
  }
  return call.actor_type.replace(/_/g, " ");
}

export function callProblem(
  status: AuditLogDTO["status"]
): { tone: "warning" | "danger"; label: string } | null {
  switch (status) {
    case "denied":
      return { tone: "warning", label: "Refused" };
    case "timeout":
      return { tone: "danger", label: "Took too long" };
    case "error":
      return { tone: "danger", label: "Failed" };
    default:
      return null;
  }
}

export function fullLocalTime(ts: string): string {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? ts : date.toLocaleString();
}

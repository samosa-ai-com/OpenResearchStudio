import { ApiClientError, type ApiSchemas } from "@/lib/api";
import type {
  ClientConnectedEvent,
  PolicyChangedEvent,
  ServerHealthEvent,
  ServerStderrEvent,
  SystemResyncEvent,
} from "@/lib/sse";

export type AuditLogDTO = ApiSchemas["AuditLogDTO"];
export type AuditLogListResponse = ApiSchemas["AuditLogListResponse"];
export type AuditStatus = ApiSchemas["AuditStatus"];
export type UpstreamServerDTO = ApiSchemas["UpstreamServerDTO"];
export type UpstreamServerListResponse = ApiSchemas["UpstreamServerListResponse"];

export type TerminalEventKind =
  | "stderr"
  | "health"
  | "client"
  | "policy"
  | "resync";

export interface TerminalLogEntry {
  id: string;
  ts: string;
  kind: TerminalEventKind;
  serverSlug: string | null;
  message: string;
}

export interface AuditFilters {
  q: string;
  server_slug: string;
  status: "" | AuditStatus;
  mcp_method: string;
  since: string;
  until: string;
}

export const INITIAL_FILTERS: AuditFilters = {
  q: "",
  server_slug: "",
  status: "",
  mcp_method: "",
  since: "",
  until: "",
};

export function toIsoStartOrNull(dateStr: string): string | undefined {
  if (!dateStr) return undefined;
  return dateStr.includes("T") ? dateStr : `${dateStr}T00:00:00Z`;
}

export function toIsoEndOrNull(dateStr: string): string | undefined {
  if (!dateStr) return undefined;
  return dateStr.includes("T") ? dateStr : `${dateStr}T23:59:59Z`;
}

export function formatTimestamp(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return ts;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function formatTimeOnly(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return ts;
  return date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function fullLocalTime(ts: string): string {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? ts : date.toLocaleString();
}

export function shortToolName(toolName: string | null | undefined): string {
  if (!toolName) return "";
  const separator = toolName.indexOf("__");
  return separator >= 0 ? toolName.slice(separator + 2) : toolName;
}

export function callActorLabel(call: AuditLogDTO): string {
  if (call.actor_type === "admin_playground") return "You, in Tools Catalog";
  const agent = call.agent_display_name?.trim();
  const machine = call.machine_display_name?.trim();
  if (agent && machine) return `${agent} on ${machine}`;
  if (agent) return agent;
  if (machine) return machine;
  return call.actor_type.replace(/_/g, " ");
}

export function callProblem(
  status: AuditStatus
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

export function formatDuration(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms)} ms`;
}

export function serverLabel(
  servers: UpstreamServerDTO[],
  slug: string | null | undefined
): string | null {
  if (!slug) return null;
  const server = servers.find((entry) => entry.slug === slug);
  return server?.display_name ?? slug;
}

export function callDetailRows(
  entry: AuditLogDTO
): Array<{ label: string; value: string }> {
  const rows: Array<{ label: string; value: string | null | undefined }> = [
    { label: "Method", value: entry.mcp_method },
    { label: "Tool", value: entry.tool_name },
    { label: "Server", value: entry.server_slug },
    {
      label: "Kind of caller",
      value: entry.actor_type ? entry.actor_type.replace(/_/g, " ") : null,
    },
    {
      label: "Device",
      value: entry.machine_display_name ?? entry.machine_id,
    },
    { label: "Role", value: entry.agent_display_name ?? entry.agent_id },
    { label: "Token starts with", value: entry.token_prefix },
    { label: "Address", value: entry.client_ip },
    { label: "Time (UTC)", value: entry.ts },
    { label: "Number", value: String(entry.id) },
  ];
  return rows.filter(
    (row): row is { label: string; value: string } => Boolean(row.value)
  );
}

export function prettyFormatRedactedArgs(raw: string | null | undefined): {
  text: string;
  isJson: boolean;
} {
  if (!raw || raw.trim().length === 0) {
    return { text: "", isJson: false };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return {
      text: JSON.stringify(parsed, null, 2),
      isJson: true,
    };
  } catch {
    return { text: raw, isJson: false };
  }
}

export function liveKindLabel(kind: TerminalEventKind): string {
  switch (kind) {
    case "stderr":
      return "output";
    case "health":
      return "health";
    case "client":
      return "connected";
    case "policy":
      return "rules";
    case "resync":
      return "reconnected";
  }
}

export function liveKindTextClass(kind: TerminalEventKind): string {
  switch (kind) {
    case "stderr":
      return "text-terminal-foreground";
    case "health":
      return "text-warning";
    case "client":
      return "text-success";
    case "policy":
      return "text-info";
    case "resync":
      return "text-danger";
  }
}

export function normalizeStderrEvent(
  event: ServerStderrEvent,
  seqId: string
): TerminalLogEntry {
  return {
    id: seqId,
    ts: event.ts,
    kind: "stderr",
    serverSlug: event.server_slug || null,
    message: event.line,
  };
}

export function normalizeHealthEvent(
  event: ServerHealthEvent,
  seqId: string
): TerminalLogEntry {
  const errorSuffix = event.last_error ? `, ${event.last_error}` : "";
  return {
    id: seqId,
    ts: event.ts,
    kind: "health",
    serverSlug: event.server_slug || null,
    message: `${event.previous_state} → ${event.state}${errorSuffix}`,
  };
}

export function normalizeClientEvent(
  event: ClientConnectedEvent,
  seqId: string
): TerminalLogEntry {
  return {
    id: seqId,
    ts: event.ts,
    kind: "client",
    serverSlug: null,
    message: `${event.client_name} ${event.client_version} connected as ${event.agent_slug} on ${event.machine_slug}`,
  };
}

export function normalizePolicyEvent(
  event: PolicyChangedEvent,
  seqId: string
): TerminalLogEntry {
  return {
    id: seqId,
    ts: event.ts,
    kind: "policy",
    serverSlug: null,
    message: `Access rules changed: ${event.reason}`,
  };
}

export function normalizeResyncEvent(
  event: SystemResyncEvent,
  seqId: string
): TerminalLogEntry {
  return {
    id: seqId,
    ts: event.ts,
    kind: "resync",
    serverSlug: null,
    message: `Some lines may be missing: ${event.reason}`,
  };
}

export async function downloadFileFromApi(
  url: string,
  fallbackFilename: string
): Promise<void> {
  const response = await fetch(url, {
    method: "GET",
    credentials: "include",
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new ApiClientError(
      response.status,
      `HTTP_${response.status}`,
      text || `Download failed with status ${response.status}`
    );
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const filename = match?.[1] ?? fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

import { formatTimestamp, shortToolName } from "./utils";

export interface DiagnosticIncident {
  id: string;
  ts: string;
  severity: "info" | "warning" | "error" | "critical" | string;
  category: string;
  title: string;
  message: string;
  project_slug?: string | null;
  actor?: string | null;
  server_slug?: string | null;
  tool_name?: string | null;
  error_code?: string | null;
  duration_ms?: number | null;
  redacted_args?: string | null;
  suggested_fix?: string;
  source?: string;
}

export interface DiagnosticsSummary {
  total_incidents: number;
  counts_by_severity: {
    critical: number;
    error: number;
    warning: number;
    info: number;
  };
  behavioral_flags: number;
  counts_by_category: Record<string, number>;
  top_error_codes: Array<{ code: string; count: number }>;
  recent_incidents: DiagnosticIncident[];
  diagnostics_dir: string;
  global_incidents_path: string;
  global_events_path: string;
  summary_markdown_path: string;
  project_slug?: string | null;
  project_log_path?: string | null;
  debug_prompt: string;
}

export interface ProblemGroup {
  key: string;
  category: string;
  severity: string;
  title: string;
  message: string;
  project_slug: string | null;
  actor: string | null;
  tool_name: string | null;
  error_code: string | null;
  duration_ms: number | null;
  suggested_fix: string;
  redacted_args: string | null;
  count: number;
  times: string[];
  ts: string;
}

export const PROBLEM_KINDS: Array<{ value: string; label: string }> = [
  { value: "behavioral_issue", label: "The agent did something odd" },
  { value: "bug_report", label: "Something is broken" },
  { value: "missing_feature", label: "Something is missing" },
  { value: "reproducibility_blocker", label: "A result cannot be repeated" },
];

export const PROBLEM_SEVERITIES: Array<{ value: string; label: string }> = [
  { value: "info", label: "Just a note" },
  { value: "warning", label: "It gets in the way" },
  { value: "error", label: "Something fails" },
  { value: "critical", label: "It blocks my work" },
];

export function problemTitle(incident: DiagnosticIncident): string {
  const rawTool = incident.tool_name?.trim();
  const tool = rawTool ? shortToolName(rawTool) : "";
  switch (incident.category) {
    case "access_denied":
      return tool ? `${tool} was refused` : incident.title;
    case "mcp_error":
      return tool ? `${tool} failed` : incident.title;
    case "slow_tool_call":
      if (!tool) return incident.title;
      if (typeof incident.duration_ms === "number") {
        return `${tool} took ${Math.round(incident.duration_ms / 1000)} s`;
      }
      return `${tool} was slow`;
    case "behavioral_loop":
      return tool ? `An agent repeats the same call: ${tool}` : incident.title;
    case "behavioral_gate_retry":
      return "An agent keeps trying a gate that is not signed";
    case "http_error":
      return incident.title.includes("HTTP 4")
        ? "The studio refused a request"
        : "The studio failed";
    default:
      return incident.title;
  }
}

function timestampValue(ts: string): number {
  const value = Date.parse(ts);
  return Number.isNaN(value) ? 0 : value;
}

export function groupProblems(incidents: DiagnosticIncident[]): ProblemGroup[] {
  const ordered = [...incidents].sort(
    (a, b) => timestampValue(b.ts) - timestampValue(a.ts)
  );
  const groups = new Map<string, ProblemGroup>();
  for (const incident of ordered) {
    const key = JSON.stringify([
      incident.category,
      incident.title,
      incident.message,
      incident.tool_name ?? null,
      incident.project_slug ?? null,
    ]);
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      existing.times.push(incident.ts);
      continue;
    }
    groups.set(key, {
      key,
      category: incident.category,
      severity: incident.severity,
      title: problemTitle(incident),
      message: incident.message,
      project_slug: incident.project_slug ?? null,
      actor: incident.actor ?? null,
      tool_name: incident.tool_name ?? null,
      error_code: incident.error_code ?? null,
      duration_ms:
        typeof incident.duration_ms === "number" ? incident.duration_ms : null,
      suggested_fix: incident.suggested_fix ?? "",
      redacted_args: incident.redacted_args ?? null,
      count: 1,
      times: [incident.ts],
      ts: incident.ts,
    });
  }
  return Array.from(groups.values());
}

export function problemTimesLabel(times: string[]): string {
  const shown = times.slice(0, 5).map(formatTimestamp);
  const more = times.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.join(", ");
}

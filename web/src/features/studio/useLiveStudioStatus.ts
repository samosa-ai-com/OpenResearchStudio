import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSseEvent } from "@/lib/sse";
import { plural } from "@/lib/labels";
import { studioApi } from "./studioApi";

export type LiveStudioState = "running" | "active" | "attention" | "idle";

export interface InFlightCall {
  call_id: string;
  mcp_method: string;
  server_slug: string | null;
  tool_name: string | null;
  action_label: string;
  target_tab: string;
  project_ref: string | null;
  project_slug: string | null;
  project_name: string | null;
  agent_id: string | null;
  agent_slug: string;
  agent_display_name: string;
  machine_display_name: string;
  token_prefix: string | null;
  started_at: string;
  elapsed_ms: number;
}

export interface ActiveAgentInfo {
  agent_id: string | null;
  agent_slug: string;
  agent_display_name: string;
  machine_display_name: string;
  token_prefix: string | null;
  status: "running" | "active";
  last_seen_at: string;
  last_action: string;
  last_tool: string | null;
  project_slug: string | null;
  project_name: string | null;
  calls_last_5m: number;
}

export interface LiveActiveProject {
  id: string;
  slug: string;
  name: string;
  current_phase: string;
  workflow_status: string;
  suggested_tab: "files" | "data" | "pipeline" | "literature" | "submission";
  pending_gates_count: number;
}

export interface OngoingTaskInfo {
  id: string;
  title: string;
  owner: string;
  phase: string;
  status: string;
  updated_at: string;
  project_id: string;
  project_slug: string;
  project_name: string;
}

export interface PendingGateAttention {
  gate_key: string;
  title: string;
  status?: string;
  project_id: string;
  project_slug: string;
  project_name: string;
}

export interface PendingPivotAttention {
  id: string;
  project_id: string;
  project_slug: string;
  project_name: string;
  title: string;
  impact_class: string;
  revision_type: string;
  created_at: string;
}

export interface OpenCommentsByProject {
  project_slug: string;
  project_name: string;
  open_count: number;
  blocker_count: number;
}

export interface RecentActivityItem {
  call_id: string;
  mcp_method: string | null;
  server_slug: string | null;
  tool_name: string | null;
  action_label: string;
  target_tab: string;
  project_ref: string | null;
  project_slug: string | null;
  project_name: string | null;
  agent_display_name: string;
  machine_display_name: string;
  status: string;
  duration_ms: number;
  error_code: string | null;
  ts: string;
}

export interface OpenHumanRequestAttention {
  id: string;
  kind: string;
  title: string;
  priority: string;
  project_id: string | null;
  project_slug: string | null;
  project_name: string | null;
  created_at: string;
}

export interface LiveStudioStatusResponse {
  state: LiveStudioState;
  updated_at: string;
  in_flight: InFlightCall[];
  active_agents: ActiveAgentInfo[];
  active_project: LiveActiveProject | null;
  ongoing_tasks: OngoingTaskInfo[];
  attention: {
    pending_gates: PendingGateAttention[];
    pending_gates_count?: number;
    pending_pivots?: PendingPivotAttention[];
    pending_pivots_count?: number;
    pending_human_tasks_count?: number;
    blocked_tasks_count?: number;
    open_comments: number;
    blocker_comments_count?: number;
    open_comments_by_project?: OpenCommentsByProject[];
    unreviewed_high_phi_count?: number;
    failed_batches_count?: number;
    phase_drift_projects_count?: number;
    proposed_memories: number;
    open_human_requests?: OpenHumanRequestAttention[];
    open_human_requests_count?: number;
    open_paywall_count?: number;
    open_templates_count?: number;
    total_actionable_count?: number;
  };
  recent_activity: RecentActivityItem[];
}

export function formatRelativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return "";
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return "";
  const diffS = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffS < 5) return "just now";
  if (diffS < 60) return `${diffS}s ago`;
  const diffM = Math.floor(diffS / 60);
  if (diffM < 60) return `${diffM}m ago`;
  const diffH = Math.floor(diffM / 60);
  if (diffH < 24) return `${diffH}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatElapsedMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const remS = Math.floor(s % 60);
  return `${m}m ${remS}s`;
}

export function targetHrefForActivity(item: {
  project_slug: string | null;
  target_tab?: string | null;
}): string {
  if (item.project_slug) {
    const tab = item.target_tab;
    if (tab && ["files", "data", "pipeline", "literature", "submission"].includes(tab)) {
      return `/projects/${encodeURIComponent(item.project_slug)}/${tab}`;
    }
    return `/projects/${encodeURIComponent(item.project_slug)}/files`;
  }
  if (item.target_tab === "hub") return "/hub";
  if (item.target_tab === "inbox") return "/inbox";
  return "/logs";
}

export interface WaitingItem {
  key: "requests" | "gates" | "pivots" | "tasks" | "media" | "alerts";
  label: string;
  count: number;
  href: string;
}

/**
 * What is waiting for the person, split the way the inbox tabs are. The header, the sidebar and the
 * Projects page all read this, so they always show the same number as the inbox.
 */
export function waitingForYou(status: LiveStudioStatusResponse | undefined): {
  total: number;
  items: WaitingItem[];
} {
  const a = status?.attention;
  if (!a) return { total: 0, items: [] };
  const counts: Array<[WaitingItem["key"], number, string, string?]> = [
    ["requests", a.open_human_requests_count ?? a.open_human_requests?.length ?? 0, "request"],
    ["gates", a.pending_gates_count ?? a.pending_gates.length, "gate"],
    ["pivots", a.pending_pivots_count ?? 0, "study pivot"],
    ["tasks", a.pending_human_tasks_count ?? 0, "task"],
    [
      "media",
      (a.open_paywall_count ?? 0) + (a.open_templates_count ?? 0),
      "PDF or template",
      "PDFs or templates",
    ],
    [
      "alerts",
      (a.blocker_comments_count ?? 0) +
        (a.unreviewed_high_phi_count ?? 0) +
        (a.failed_batches_count ?? 0) +
        (a.phase_drift_projects_count ?? 0),
      "alert",
    ],
  ];
  const items = counts
    .filter(([, count]) => count > 0)
    .map(([key, count, one, many]) => ({
      key,
      count,
      label: plural(count, one, many),
      href: `/inbox?tab=${key}`,
    }));
  const sum = items.reduce((n, item) => n + item.count, 0);
  return { total: a.total_actionable_count ?? sum, items };
}

export interface ProjectLiveState {
  tone: "info" | "success" | "warning" | "neutral";
  heading: string;
  /** Absent when there is nothing to add; the caller then shows the project's phase. */
  detail?: string;
}

/** The state of the most recently active project from its own calls, agents and gates, never from other projects. */
export function activeProjectState(status: LiveStudioStatusResponse): ProjectLiveState | null {
  const project = status.active_project;
  if (!project) return null;
  const call = status.in_flight.find((c) => c.project_slug === project.slug);
  if (call) return { tone: "info", heading: "Agent working", detail: call.action_label };
  if (status.active_agents.some((agent) => agent.project_slug === project.slug)) {
    return { tone: "success", heading: "Agent active" };
  }
  if (project.pending_gates_count > 0) {
    return {
      tone: "warning",
      heading: "Needs your review",
      detail: `${plural(project.pending_gates_count, "gate")} awaiting approval`,
    };
  }
  return { tone: "neutral", heading: "Recent project" };
}

export function useLiveStudioStatus(enabled = true) {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ["studio", "live-status"],
    enabled,
    queryFn: () => studioApi.get<LiveStudioStatusResponse>("/live-status"),
    staleTime: 1000,
    refetchInterval: (q) => (q.state.data?.state === "running" ? 1500 : 12000),
    retry: 1,
  });

  const handleAuditEvent = useCallback(
    (payload: Record<string, unknown> | null) => {
      if (!enabled) return;
      if (payload && payload.source === "human_inbox") {
        void queryClient.invalidateQueries({ queryKey: ["studio", "human-requests"] });
      }
      void queryClient.invalidateQueries({ queryKey: ["studio", "live-status"] });
      if (payload && payload.phase === "finished") {
        void queryClient.invalidateQueries({ queryKey: ["studio", "projects"] });
      }
    },
    [enabled, queryClient],
  );

  const handleStudioChanged = useCallback(() => {
    if (!enabled) return;
    void queryClient.invalidateQueries({ queryKey: ["studio", "live-status"] });
    void queryClient.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    void queryClient.invalidateQueries({ queryKey: ["studio", "tasks"] });
    void queryClient.invalidateQueries({ queryKey: ["studio", "projects"] });
    void queryClient.invalidateQueries({ queryKey: ["studio", "project"] });
    void queryClient.invalidateQueries({ queryKey: ["studio", "comments"] });
  }, [enabled, queryClient]);

  const handleClientConnected = useCallback(() => {
    if (!enabled) return;
    void queryClient.invalidateQueries({ queryKey: ["studio", "live-status"] });
  }, [enabled, queryClient]);

  useSseEvent("audit.entry", handleAuditEvent);
  useSseEvent("studio.changed", handleStudioChanged);
  useSseEvent("client.connected", handleClientConnected);

  return query;
}

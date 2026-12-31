import { Link } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Brain,
  CheckCircle2,
  Inbox,
  Loader2,
  MessageSquare,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { humanizeGate, humanizeStage } from "@/lib/labels";
import {
  formatElapsedMs,
  formatRelativeTime,
  targetHrefForActivity,
  useLiveStudioStatus,
} from "./useLiveStudioStatus";

export function LiveStatusBanner() {
  const { data } = useLiveStudioStatus(true);

  if (!data) return null;

  const tone = data.state;
  const activeProj = data.active_project;
  const firstInFlight = data.in_flight[0];
  const firstActiveAgent = data.active_agents[0];

  const badgeLabel =
    tone === "running"
      ? "Agent Running"
      : tone === "active"
        ? "Agent Active"
        : tone === "attention"
          ? "Needs Attention"
          : "Agents Idle";

  const openReqs = data.attention.open_human_requests ?? [];
  const openReqsCnt = data.attention.open_human_requests_count ?? openReqs.length;
  const pendingGatesCnt = data.attention.pending_gates_count ?? data.attention.pending_gates.length;
  const pendingPivotsCnt = data.attention.pending_pivots_count ?? 0;
  const pendingHumanTasksCnt = data.attention.pending_human_tasks_count ?? 0;
  const alertsCnt =
    (data.attention.blocker_comments_count ?? 0) +
    (data.attention.unreviewed_high_phi_count ?? 0) +
    (data.attention.failed_batches_count ?? 0) +
    (data.attention.phase_drift_projects_count ?? 0);
  const commentsByProj = data.attention.open_comments_by_project ?? [];
  const commentsHref =
    (data.attention.blocker_comments_count ?? 0) > 0
      ? "/inbox?tab=alerts"
      : commentsByProj.length > 0
        ? `/projects/${encodeURIComponent(commentsByProj[0].project_slug)}/files`
        : "/inbox?tab=alerts";

  const headline = firstInFlight
    ? `${firstInFlight.agent_display_name}: ${firstInFlight.action_label}`
    : firstActiveAgent
      ? `${firstActiveAgent.agent_display_name} active ${formatRelativeTime(firstActiveAgent.last_seen_at)}`
      : openReqsCnt > 0
        ? `${openReqsCnt} Action Inbox request(s) waiting on you`
        : pendingPivotsCnt > 0
          ? `${pendingPivotsCnt} study pivot proposal(s) awaiting decision`
          : pendingGatesCnt > 0
            ? `${pendingGatesCnt} approval gate(s) awaiting sign-off`
            : pendingHumanTasksCnt > 0
              ? `${pendingHumanTasksCnt} task(s) waiting on you`
              : alertsCnt > 0
                ? `${alertsCnt} alert(s) waiting for review`
                : "No agent is currently running an MCP call";

  return (
    <section
      aria-label="Live activity and mission status"
      data-testid="live-status-banner"
      className={cn(
        "grid gap-4 rounded-xl border bg-card px-4 py-3.5 lg:grid-cols-12",
        tone === "running" && "border-primary/40",
        tone === "active" && "border-emerald-500/35",
        tone === "attention" && "border-amber-500/35",
        tone === "idle" && "border-border"
      )}
    >
      {/* Left: Live Status, Active Project & Attention */}
      <div className="flex flex-col justify-between gap-2.5 lg:col-span-6">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={
                tone === "running"
                  ? "default"
                  : tone === "active"
                    ? "healthy"
                    : tone === "attention"
                      ? "degraded"
                      : "secondary"
              }
              className="gap-1.5"
            >
              {tone === "running" ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <Activity className="h-3 w-3" aria-hidden="true" />
              )}
              <span>{badgeLabel}</span>
            </Badge>
            <span className="text-sm font-medium text-foreground">{headline}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {activeProj ? (
              <>
                <span>Active project:</span>
                <Link
                  to={`/projects/${encodeURIComponent(activeProj.slug)}/${activeProj.suggested_tab}`}
                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                >
                  <span>{activeProj.name}</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
                <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                  {humanizeStage(activeProj.current_phase)}
                </Badge>
              </>
            ) : (
              <span>Create a project to start tracking MCP agent activity.</span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {openReqs.slice(0, 2).map((req) => (
            <Link
              key={req.id}
              to={`/inbox?id=${encodeURIComponent(req.id)}`}
              className="inline-flex max-w-[260px] items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-500/25 dark:text-amber-300"
            >
              <Inbox className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{req.title}</span>
            </Link>
          ))}
          {(data.attention.open_paywall_count ?? 0) > 0 && (
            <Link
              to="/inbox?tab=media"
              className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-medium text-sky-700 hover:bg-sky-500/20 dark:text-sky-300 tabular-nums"
            >
              <span>{data.attention.open_paywall_count} paywalled PDF(s)</span>
            </Link>
          )}
          {(data.attention.open_templates_count ?? 0) > 0 && (
            <Link
              to="/inbox?tab=media"
              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300 tabular-nums"
            >
              <span>{data.attention.open_templates_count} template(s)</span>
            </Link>
          )}
          {pendingPivotsCnt > 0 && (
            <Link
              to="/inbox?tab=pivots"
              className="inline-flex items-center gap-1 rounded-full border border-orange-500/40 bg-orange-500/10 px-2.5 py-0.5 text-[11px] font-medium text-orange-700 hover:bg-orange-500/20 dark:text-orange-300 tabular-nums"
            >
              <span>{pendingPivotsCnt} pivot(s)</span>
            </Link>
          )}
          {data.attention.pending_gates.slice(0, 2).map((g) => (
            <Link
              key={`${g.project_id}-${g.gate_key}`}
              to={`/projects/${encodeURIComponent(g.project_slug)}/pipeline?gate=${encodeURIComponent(g.gate_key)}`}
              className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-400"
            >
              <ShieldAlert className="h-3 w-3" aria-hidden="true" />
              <span>{humanizeGate(g.gate_key, true)} pending</span>
            </Link>
          ))}
          {pendingGatesCnt > data.attention.pending_gates.length && (
            <Link
              to="/inbox?tab=gates"
              className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-400 tabular-nums"
            >
              <ShieldAlert className="h-3 w-3" aria-hidden="true" />
              <span>{pendingGatesCnt} gate(s) awaiting action</span>
            </Link>
          )}
          {pendingHumanTasksCnt > 0 && (
            <Link
              to="/inbox?tab=tasks"
              className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent tabular-nums"
            >
              <span>{pendingHumanTasksCnt} task(s) for you</span>
            </Link>
          )}
          {alertsCnt > 0 && (
            <Link
              to="/inbox?tab=alerts"
              className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-300 tabular-nums"
            >
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              <span>{alertsCnt} alert(s)</span>
            </Link>
          )}
          {data.attention.open_comments > 0 && (
            <Link
              to={commentsHref}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent tabular-nums"
            >
              <MessageSquare className="h-3 w-3 text-primary" aria-hidden="true" />
              <span>{data.attention.open_comments} open comment(s)</span>
            </Link>
          )}
          {data.attention.proposed_memories > 0 && (
            <Link
              to="/hub?tab=memory"
              className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent tabular-nums"
            >
              <Brain className="h-3 w-3 text-primary" aria-hidden="true" />
              <span>{data.attention.proposed_memories} proposed memory</span>
            </Link>
          )}
        </div>
      </div>

      {/* Right: Compact Recent MCP Activity Feed */}
      <div className="border-t border-border pt-3 lg:col-span-6 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
        <div className="mb-1.5 flex items-center justify-between text-[11px]">
          <span className="font-semibold uppercase tracking-wider text-muted-foreground">
            Recent MCP Activity
          </span>
          <Link to="/logs" className="font-medium text-primary hover:underline">
            Full Audit →
          </Link>
        </div>
        {data.recent_activity.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">
            No tool calls recorded yet. Activity appears here live as connected agents work.
          </p>
        ) : (
          <div className="space-y-0.5">
            {data.recent_activity.slice(0, 4).map((item) => (
              <Link
                key={item.call_id}
                to={targetHrefForActivity(item)}
                className="flex items-center justify-between gap-2 rounded px-1.5 py-1 text-xs transition-colors hover:bg-muted/60"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {item.status === "ok" ? (
                    <CheckCircle2
                      className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400"
                      aria-hidden="true"
                    />
                  ) : item.status === "denied" ? (
                    <AlertTriangle
                      className="h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400"
                      aria-hidden="true"
                    />
                  ) : (
                    <XCircle
                      className="h-3 w-3 shrink-0 text-rose-600 dark:text-rose-400"
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate font-medium text-foreground">{item.action_label}</span>
                  <span className="hidden shrink-0 truncate text-[11px] text-muted-foreground sm:inline">
                    · {item.agent_display_name}
                  </span>
                </div>
                <span className="shrink-0 text-[10.5px] text-muted-foreground tabular-nums">
                  {formatElapsedMs(item.duration_ms)} · {formatRelativeTime(item.ts)}
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

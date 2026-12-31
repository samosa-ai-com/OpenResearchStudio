import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Loader2, XCircle } from "lucide-react";
import { factLinkClass, Status } from "@/components/ui/status";
import { plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import {
  formatElapsedMs,
  formatRelativeTime,
  targetHrefForActivity,
  useLiveStudioStatus,
  waitingForYou,
} from "./useLiveStudioStatus";
import { WaitingBreakdown } from "./WaitingForYou";

export function LiveStatusBanner() {
  const { data } = useLiveStudioStatus(true);

  if (!data) return null;

  const { total } = waitingForYou(data);
  const call = data.in_flight[0];
  const agent = data.active_agents[0];
  const mostUrgent = data.attention.open_human_requests?.[0];

  return (
    <section
      aria-label="What is waiting for you and recent agent activity"
      data-testid="live-status-banner"
      className="grid grid-cols-1 gap-4 rounded-xl border border-border bg-card px-4 py-3.5 lg:grid-cols-12"
    >
      <div className="space-y-3 lg:col-span-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-foreground">
            {total > 0 ? `${plural(total, "thing")} waiting for you` : "Nothing is waiting for you"}
          </h2>
          {total > 0 && (
            <Link
              to="/inbox"
              className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Open inbox
            </Link>
          )}
        </div>
        {mostUrgent && (
          <p className="flex min-w-0 items-baseline gap-1.5 text-sm text-muted-foreground">
            <span className="shrink-0">Most urgent:</span>
            <Link
              to={`/inbox?id=${encodeURIComponent(mostUrgent.id)}`}
              title={mostUrgent.title}
              className={cn(factLinkClass, "font-medium text-foreground")}
            >
              <span className="truncate">{mostUrgent.title}</span>
            </Link>
          </p>
        )}
        <WaitingBreakdown status={data} />
        {call ? (
          <Status tone="info">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            {call.agent_display_name}: {call.action_label}
          </Status>
        ) : agent ? (
          <Status tone="success">
            {agent.agent_display_name} active {formatRelativeTime(agent.last_seen_at)}
          </Status>
        ) : (
          <Status>
            {data.active_project
              ? "No agent is working right now"
              : "Create a project, and what your agents do will show up here"}
          </Status>
        )}
      </div>

      {/* Recent MCP activity */}
      <div className="border-t border-border pt-3 lg:col-span-6 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
        <div className="mb-1.5 flex items-center justify-between text-xs">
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
                      className="h-3 w-3 shrink-0 text-success"
                      aria-hidden="true"
                    />
                  ) : item.status === "denied" ? (
                    <AlertTriangle
                      className="h-3 w-3 shrink-0 text-warning"
                      aria-hidden="true"
                    />
                  ) : (
                    <XCircle
                      className="h-3 w-3 shrink-0 text-danger"
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate font-medium text-foreground">{item.action_label}</span>
                  <span className="hidden shrink-0 truncate text-xs text-muted-foreground sm:inline">
                    · {item.agent_display_name}
                  </span>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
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

import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import { OscilloscopePulse } from "@/components/visuals/OscilloscopePulse";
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

export interface LiveStatusBannerProps {
  variant?: "full" | "slim" | "rail";
  showWaiting?: boolean;
  showActivity?: boolean;
  hostSummary?: ReactNode;
  className?: string;
}

export function LiveStatusBanner({
  variant = "full",
  showWaiting = true,
  showActivity = true,
  hostSummary,
  className,
}: LiveStatusBannerProps) {
  const { data } = useLiveStudioStatus(showWaiting || showActivity);

  if (!showWaiting && !showActivity && !hostSummary) return null;

  if (!data) {
    if (hostSummary && (variant === "slim" || variant === "rail")) {
      return (
        <section
          aria-label="Host resources summary"
          data-testid="live-status-banner"
          data-variant={variant}
          className={cn(
            variant === "slim"
              ? "flex flex-wrap items-center justify-end gap-3 rounded-lg border border-border bg-card px-3.5 py-2 text-xs text-muted-foreground"
              : "flex flex-col gap-3",
            className
          )}
        >
          {hostSummary}
        </section>
      );
    }
    return null;
  }

  const { total } = waitingForYou(data);
  const call = data.in_flight[0];
  const agent = data.active_agents[0];
  const mostUrgent = data.attention.open_human_requests?.[0];
  const latestActivity = data.recent_activity[0];

  const renderStatusIcon = (status: string) => {
    if (status === "ok") {
      return <CheckCircle2 className="h-3 w-3 shrink-0 text-success" aria-hidden="true" />;
    }
    if (status === "denied") {
      return <AlertTriangle className="h-3 w-3 shrink-0 text-warning" aria-hidden="true" />;
    }
    return <XCircle className="h-3 w-3 shrink-0 text-danger" aria-hidden="true" />;
  };

  if (variant === "slim") {
    return (
      <section
        aria-label="What is waiting for you and recent agent activity"
        data-testid="live-status-banner"
        data-variant="slim"
        className={cn(
          "flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg border border-border bg-card px-3.5 py-2 text-xs",
          className
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {showWaiting && (
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  "h-2 w-2 shrink-0 rounded-full",
                  total > 0 ? "bg-warning-fill" : "bg-success-fill"
                )}
                aria-hidden="true"
              />
              <span className="shrink-0 font-semibold text-foreground tabular-nums">
                {total > 0 ? `${plural(total, "thing")} waiting` : "All clear"}
              </span>
              {total > 0 && (
                <Link
                  to="/inbox"
                  className="shrink-0 rounded border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
                >
                  Inbox
                </Link>
              )}
              {mostUrgent && (
                <Link
                  to={`/inbox?id=${encodeURIComponent(mostUrgent.id)}`}
                  title={mostUrgent.title}
                  className={cn(
                    factLinkClass,
                    "hidden max-w-[240px] truncate text-muted-foreground hover:text-foreground xl:inline"
                  )}
                >
                  {mostUrgent.title}
                </Link>
              )}
              {call ? (
                <Status tone="info" className="hidden md:inline-flex">
                  <OscilloscopePulse className="h-3 w-4 text-primary" />
                  <span className="max-w-[180px] truncate">
                    {call.agent_display_name}: {call.action_label}
                  </span>
                </Status>
              ) : agent ? (
                <Status tone="success" className="hidden md:inline-flex">
                  {agent.agent_display_name} · {formatRelativeTime(agent.last_seen_at)}
                </Status>
              ) : null}
            </div>
          )}

          {showWaiting && showActivity && (
            <span className="hidden h-4 w-px bg-border sm:inline-block" aria-hidden="true" />
          )}

          {showActivity && (
            <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
              {latestActivity ? (
                <Link
                  to={targetHrefForActivity(latestActivity)}
                  className="flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 transition-colors hover:bg-muted/60 hover:text-foreground"
                >
                  {renderStatusIcon(latestActivity.status)}
                  <span className="max-w-[200px] truncate font-medium text-foreground">
                    {latestActivity.action_label}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {formatRelativeTime(latestActivity.ts)}
                  </span>
                </Link>
              ) : (
                <span>No MCP activity yet</span>
              )}
              <Link to="/logs" className="shrink-0 font-medium text-primary hover:underline">
                Audit →
              </Link>
            </div>
          )}
        </div>

        {hostSummary && (
          <div className="flex min-w-0 shrink-0 items-center gap-3 text-muted-foreground">
            {hostSummary}
          </div>
        )}
      </section>
    );
  }

  if (variant === "rail") {
    return (
      <section
        aria-label="What is waiting for you and recent agent activity"
        data-testid="live-status-banner"
        data-variant="rail"
        className={cn("flex flex-col gap-3", className)}
      >
        {showWaiting && (
          <div className="space-y-3 rounded-xl border border-border bg-card p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                {total > 0 ? `${plural(total, "thing")} waiting` : "Nothing waiting"}
              </h2>
              {total > 0 && (
                <Link
                  to="/inbox"
                  className="inline-flex h-7 items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Open inbox
                </Link>
              )}
            </div>
            {mostUrgent && (
              <p className="min-w-0 text-xs text-muted-foreground">
                <span className="mr-1">Most urgent:</span>
                <Link
                  to={`/inbox?id=${encodeURIComponent(mostUrgent.id)}`}
                  title={mostUrgent.title}
                  className={cn(factLinkClass, "font-medium text-foreground")}
                >
                  <span className="line-clamp-2">{mostUrgent.title}</span>
                </Link>
              </p>
            )}
            <WaitingBreakdown status={data} />
            {call ? (
              <Status tone="info">
                <OscilloscopePulse className="h-3 w-4 text-primary" />
                {call.agent_display_name}: {call.action_label}
              </Status>
            ) : agent ? (
              <Status tone="success">
                {agent.agent_display_name} active {formatRelativeTime(agent.last_seen_at)}
              </Status>
            ) : (
              <Status>
                {data.active_project
                  ? "Ready"
                  : "Create a project to see agent activity"}
              </Status>
            )}
          </div>
        )}

        {showActivity && (
          <div className="rounded-xl border border-border bg-card p-3.5">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold uppercase tracking-wider text-muted-foreground">
                Recent MCP Activity
              </span>
              <Link to="/logs" className="font-medium text-primary hover:underline">
                Full Audit →
              </Link>
            </div>
            {data.recent_activity.length === 0 ? (
              <p className="py-1.5 text-xs text-muted-foreground">
                No tool calls recorded yet.
              </p>
            ) : (
              <div className="space-y-1">
                {data.recent_activity.slice(0, 5).map((item) => (
                  <Link
                    key={item.call_id}
                    to={targetHrefForActivity(item)}
                    className="flex items-center justify-between gap-2 rounded px-1.5 py-1 text-xs transition-colors hover:bg-muted/60"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      {renderStatusIcon(item.status)}
                      <span className="truncate font-medium text-foreground">
                        {item.action_label}
                      </span>
                    </div>
                    <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                      {formatRelativeTime(item.ts)}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}

        {hostSummary}
      </section>
    );
  }

  return (
    <section
      aria-label="What is waiting for you and recent agent activity"
      data-testid="live-status-banner"
      data-variant="full"
      className={cn(
        "grid grid-cols-1 gap-4 rounded-xl border border-border bg-card px-4 py-3.5 lg:grid-cols-12",
        className
      )}
    >
      {showWaiting && (
        <div className={cn("space-y-3", showActivity ? "lg:col-span-6" : "lg:col-span-12")}>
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
              <OscilloscopePulse className="h-3 w-4 text-primary" />
              {call.agent_display_name}: {call.action_label}
            </Status>
          ) : agent ? (
            <Status tone="success">
              {agent.agent_display_name} active {formatRelativeTime(agent.last_seen_at)}
            </Status>
          ) : (
            <Status>
              {data.active_project
                ? "Ready"
                : "Create a project, and what your agents do will show up here"}
            </Status>
          )}
        </div>
      )}

      {showActivity && (
        <div
          className={cn(
            showWaiting
              ? "border-t border-border pt-3 lg:col-span-6 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0"
              : "lg:col-span-12"
          )}
        >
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
                    {renderStatusIcon(item.status)}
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
      )}
    </section>
  );
}

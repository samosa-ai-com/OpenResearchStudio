import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Loader2,
  XCircle,
} from "lucide-react";
import { Status, Tag } from "@/components/ui/status";
import { useDialog } from "@/lib/useDialog";
import { cn } from "@/lib/utils";
import { humanizeStage, plural } from "@/lib/labels";
import {
  formatElapsedMs,
  formatRelativeTime,
  targetHrefForActivity,
  useLiveStudioStatus,
  waitingForYou,
  type LiveStudioStatusResponse,
} from "@/features/studio/useLiveStudioStatus";
import { WaitingBreakdown } from "@/features/studio/WaitingForYou";

function getPillSummary(data: LiveStudioStatusResponse | undefined): {
  tone: "running" | "active" | "attention" | "idle";
  label: string;
  secondary?: string;
} {
  if (!data) {
    return { tone: "idle", label: "No agent working" };
  }
  if (data.state === "running" && data.in_flight.length > 0) {
    const first = data.in_flight[0];
    const extra = data.in_flight.length > 1 ? ` +${data.in_flight.length - 1}` : "";
    return {
      tone: "running",
      label: `${first.agent_display_name} · ${first.action_label}${extra}`,
      secondary: formatElapsedMs(first.elapsed_ms),
    };
  }
  if (data.state === "active" && data.active_agents.length > 0) {
    if (data.active_agents.length > 1) {
      return {
        tone: "active",
        label: `${data.active_agents.length} agents active`,
        secondary: formatRelativeTime(data.active_agents[0].last_seen_at),
      };
    }
    const ag = data.active_agents[0];
    return {
      tone: "active",
      label: `${ag.agent_display_name} · ${formatRelativeTime(ag.last_seen_at)}`,
    };
  }
  const { total } = waitingForYou(data);
  if (total > 0) {
    return { tone: "attention", label: `${total} waiting for you` };
  }
  return { tone: "idle", label: "No agent working" };
}

export function LiveStatusWidget({ enabled }: { enabled: boolean }) {
  const { data } = useLiveStudioStatus(enabled);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useDialog({ open, onClose: () => setOpen(false), modal: false });
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 52, left: 16 });

  const pill = getPillSummary(data);
  const waiting = waitingForYou(data).total;

  useEffect(() => {
    if (!open) return;
    const updatePos = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const popW = Math.min(420, window.innerWidth - 32);
      const left = Math.max(16, Math.min(rect.left, window.innerWidth - popW - 16));
      setPos({ top: rect.bottom + 8, left });
    };
    updatePos();

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        triggerRef.current &&
        !triggerRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("resize", updatePos);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("resize", updatePos);
    };
  }, [open, popoverRef]);

  if (!enabled) return null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${pill.label}. Show live status`}
        data-testid="live-status-pill"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "inline-flex h-8 min-w-0 max-w-[340px] items-center gap-2 rounded-md border border-border px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          open && "bg-accent"
        )}
      >
        {pill.tone === "running" ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-primary" aria-hidden="true" />
        ) : (
          <span
            className={cn(
              "h-1.5 w-1.5 shrink-0 rounded-full",
              pill.tone === "active" && "bg-success-fill",
              pill.tone === "attention" && "bg-warning-fill",
              pill.tone === "idle" && "bg-muted-foreground/60"
            )}
          />
        )}
        <span className="truncate">{pill.label}</span>
        {pill.secondary && (
          <span className="hidden shrink-0 truncate text-xs text-muted-foreground tabular-nums xl:inline">
            · {pill.secondary}
          </span>
        )}
        <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            tabIndex={-1}
            role="dialog"
            aria-label="Live agent activity and status"
            data-testid="live-status-popover"
            style={{ top: pos.top, left: pos.left }}
            className="focus:outline-none fixed z-50 w-[420px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-border bg-muted/30 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <Activity className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span className="text-xs font-semibold">Live Agent &amp; Studio Status</span>
              </div>
            </div>

            <div className="ors-scroll max-h-[72vh] divide-y divide-border overflow-y-auto">
              {/* Active MCP Agents */}
              <div className="space-y-2 p-3.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Active MCP Agents
                </div>
                {data && data.in_flight.length > 0 ? (
                  <div className="space-y-1.5">
                    {data.in_flight.map((call) => (
                      <Link
                        key={call.call_id}
                        to={targetHrefForActivity(call)}
                        onClick={() => setOpen(false)}
                        className="flex items-start justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 p-2 text-xs transition-colors hover:bg-primary/10"
                      >
                        <div className="flex min-w-0 items-start gap-2">
                          <Loader2
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-primary"
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <div className="truncate font-medium text-foreground">
                              {call.action_label}
                            </div>
                            <div className="truncate text-xs text-muted-foreground">
                              {call.agent_display_name} · {call.machine_display_name}
                              {call.project_name ? ` · ${call.project_name}` : ""}
                            </div>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-xs text-primary tabular-nums">
                          {formatElapsedMs(call.elapsed_ms)}
                        </span>
                      </Link>
                    ))}
                  </div>
                ) : data && data.active_agents.length > 0 ? (
                  <div className="space-y-1.5">
                    {data.active_agents.map((ag, idx) => (
                      <div
                        key={ag.agent_id ?? `${ag.agent_slug}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-medium text-foreground">
                            <span className="h-1.5 w-1.5 rounded-full bg-success-fill" />
                            <span className="truncate">{ag.agent_display_name}</span>
                          </div>
                          <div className="truncate text-xs text-muted-foreground">
                            {ag.last_action} · {plural(ag.calls_last_5m, "call")} / 5m
                          </div>
                        </div>
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                          {formatRelativeTime(ag.last_seen_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No agent is actively calling MCP right now. Connect Claude Code, Codex, Cursor, OpenCode, or Antigravity via{" "}
                    <Link
                      to="/snippets"
                      onClick={() => setOpen(false)}
                      className="text-primary hover:underline"
                    >
                      Connect Agent
                    </Link>
                    .
                  </p>
                )}
              </div>

              {/* Waiting for you + non-urgent comments & memory proposals */}
              {data &&
                (waiting > 0 ||
                  (data.attention.open_comments ?? 0) > 0 ||
                  (data.attention.proposed_memories ?? 0) > 0) && (
                <div className="space-y-2.5 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      {waiting > 0
                        ? `${plural(waiting, "thing")} waiting for you`
                        : "Comments & memory proposals"}
                    </span>
                    <Link
                      to="/inbox"
                      onClick={() => setOpen(false)}
                      className="inline-flex h-7 items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Open inbox
                    </Link>
                  </div>
                  <WaitingBreakdown status={data} onNavigate={() => setOpen(false)} />
                </div>
              )}

              {/* Recent project */}
              {data?.active_project && (
                <div className="space-y-2 p-3.5">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Recent Project
                    </div>
                    <Link
                      to={`/projects/${encodeURIComponent(data.active_project.slug)}/${data.active_project.suggested_tab}`}
                      onClick={() => setOpen(false)}
                      className="block truncate text-sm font-semibold text-foreground hover:text-primary hover:underline"
                    >
                      {data.active_project.name}
                    </Link>
                    <Tag>{humanizeStage(data.active_project.current_phase)}</Tag>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { key: "data", label: "Data" },
                        { key: "files", label: "Files" },
                        { key: "pipeline", label: "Pipeline" },
                        { key: "literature", label: "Lit" },
                        { key: "submission", label: "Submit" },
                      ] as const
                    ).map(({ key, label }) => (
                      <Link
                        key={key}
                        to={`/projects/${encodeURIComponent(data.active_project!.slug)}/${key}`}
                        onClick={() => setOpen(false)}
                        className="inline-flex h-6 items-center rounded-md border border-border bg-background px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        {label}
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {/* Ongoing tasks */}
              {data && data.ongoing_tasks.length > 0 && (
                <div className="space-y-1.5 p-3.5">
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Ongoing Tasks
                  </div>
                  <div className="space-y-0.5">
                    {data.ongoing_tasks.slice(0, 4).map((t) => (
                      <Link
                        key={t.id}
                        to={`/projects/${encodeURIComponent(t.project_slug)}/pipeline`}
                        onClick={() => setOpen(false)}
                        className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1 text-xs hover:bg-muted/60"
                      >
                        <span className="truncate text-foreground">{t.title}</span>
                        {t.status === "blocked" ? (
                          <Status tone="danger" className="shrink-0">Blocked</Status>
                        ) : (
                          <Tag className="shrink-0">{humanizeStage(t.phase)}</Tag>
                        )}
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {/* Recent MCP Activity */}
              <div className="space-y-1.5 p-3.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Recent MCP Activity
                </div>
                {data && data.recent_activity.length > 0 ? (
                  <div className="space-y-0.5">
                    {data.recent_activity.slice(0, 8).map((item) => (
                      <Link
                        key={item.call_id}
                        to={targetHrefForActivity(item)}
                        onClick={() => setOpen(false)}
                        className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1.5 text-xs transition-colors hover:bg-muted/60"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {item.status === "ok" ? (
                            <CheckCircle2
                              className="h-3.5 w-3.5 shrink-0 text-success"
                              aria-hidden="true"
                            />
                          ) : item.status === "denied" ? (
                            <AlertTriangle
                              className="h-3.5 w-3.5 shrink-0 text-warning"
                              aria-hidden="true"
                            />
                          ) : (
                            <XCircle
                              className="h-3.5 w-3.5 shrink-0 text-danger"
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="truncate font-medium text-foreground">
                              {item.action_label}
                            </div>
                            <div className="truncate text-xs text-muted-foreground">
                              {item.agent_display_name}
                              {item.project_name ? ` · ${item.project_name}` : ""}
                            </div>
                          </div>
                        </div>
                        <div className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                          <div>{formatElapsedMs(item.duration_ms)}</div>
                          <div>{formatRelativeTime(item.ts)}</div>
                        </div>
                      </Link>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">No MCP tool calls recorded yet.</p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-border bg-muted/25 px-4 py-2 text-xs">
              <Link
                to="/logs"
                onClick={() => setOpen(false)}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                Open Full Logs &amp; Audit
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
              <span className="text-xs text-muted-foreground">Live SSE synced</span>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Brain,
  CheckCircle2,
  Database,
  FileText,
  GitBranch,
  Inbox,
  Loader2,
  MessageSquare,
  Send,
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
  type LiveStudioStatusResponse,
} from "@/features/studio/useLiveStudioStatus";

function getPillSummary(data: LiveStudioStatusResponse | undefined): {
  tone: "running" | "active" | "attention" | "idle";
  label: string;
  secondary?: string;
} {
  if (!data) {
    return { tone: "idle", label: "Agents Idle" };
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
  if (data.state === "attention") {
    const reqsCnt = data.attention.open_human_requests_count ?? data.attention.open_human_requests?.length ?? 0;
    if (reqsCnt > 0) {
      return {
        tone: "attention",
        label: `Needs Input · ${reqsCnt} request${reqsCnt === 1 ? "" : "s"}`,
      };
    }
    const pvCnt = data.attention.pending_pivots_count ?? 0;
    if (pvCnt > 0) {
      return {
        tone: "attention",
        label: `${pvCnt} study pivot${pvCnt === 1 ? "" : "s"} awaiting decision`,
      };
    }
    const gCnt = data.attention.pending_gates_count ?? data.attention.pending_gates.length;
    if (gCnt > 0) {
      if (data.attention.pending_gates.length > 0) {
        const g = data.attention.pending_gates[0];
        return {
          tone: "attention",
          label: `${humanizeGate(g.gate_key, true)} awaiting approval`,
        };
      }
      return {
        tone: "attention",
        label: `${gCnt} gate${gCnt === 1 ? "" : "s"} awaiting action`,
      };
    }
    const htCnt = data.attention.pending_human_tasks_count ?? 0;
    if (htCnt > 0) {
      return {
        tone: "attention",
        label: `${htCnt} task${htCnt === 1 ? "" : "s"} waiting on you`,
      };
    }
    const pw = data.attention.open_paywall_count ?? 0;
    if (pw > 0) {
      return {
        tone: "attention",
        label: `${pw} paywalled paper${pw === 1 ? "" : "s"} queued`,
      };
    }
    const tp = data.attention.open_templates_count ?? 0;
    if (tp > 0) {
      return {
        tone: "attention",
        label: `${tp} journal template${tp === 1 ? "" : "s"} needed`,
      };
    }
    const alertsCnt =
      (data.attention.blocker_comments_count ?? 0) +
      (data.attention.unreviewed_high_phi_count ?? 0) +
      (data.attention.failed_batches_count ?? 0) +
      (data.attention.phase_drift_projects_count ?? 0);
    if (alertsCnt > 0) {
      return {
        tone: "attention",
        label: `${alertsCnt} alert${alertsCnt === 1 ? "" : "s"} to review`,
      };
    }
    if (data.attention.open_comments > 0) {
      return {
        tone: "attention",
        label: `${data.attention.open_comments} open comment${data.attention.open_comments === 1 ? "" : "s"}`,
      };
    }
    if (data.attention.proposed_memories > 0) {
      return {
        tone: "attention",
        label: `${data.attention.proposed_memories} memory proposal${data.attention.proposed_memories === 1 ? "" : "s"}`,
      };
    }
  }
  return {
    tone: "idle",
    label: "Agents Idle",
    secondary: data.active_project?.name,
  };
}

const PROJECT_SHORTCUTS = [
  { key: "data", label: "Data", Icon: Database },
  { key: "files", label: "Files", Icon: FileText },
  { key: "pipeline", label: "Pipeline", Icon: GitBranch },
  { key: "literature", label: "Lit", Icon: BookOpen },
  { key: "submission", label: "Submit", Icon: Send },
] as const;

export function LiveStatusWidget({ enabled }: { enabled: boolean }) {
  const { data } = useLiveStudioStatus(enabled);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 52, left: 16 });

  const pill = getPillSummary(data);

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

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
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
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("resize", updatePos);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("resize", updatePos);
    };
  }, [open]);

  if (!enabled) return null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-label="Live agent and studio status"
        data-testid="live-status-pill"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "inline-flex h-7 max-w-[340px] items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          pill.tone === "running" &&
            "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15",
          pill.tone === "active" &&
            "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-400",
          pill.tone === "attention" &&
            "border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-400",
          pill.tone === "idle" &&
            "border-border bg-background/80 text-muted-foreground hover:bg-muted hover:text-foreground"
        )}
      >
        {pill.tone === "running" ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" />
        ) : (
          <span
            className={cn(
              "h-1.5 w-1.5 shrink-0 rounded-full",
              pill.tone === "active" && "bg-emerald-500",
              pill.tone === "attention" && "bg-amber-500",
              pill.tone === "idle" && "bg-muted-foreground/60"
            )}
          />
        )}
        <span className="truncate">{pill.label}</span>
        {pill.secondary && (
          <span className="hidden shrink-0 truncate text-[10.5px] opacity-75 tabular-nums xl:inline">
            · {pill.secondary}
          </span>
        )}
      </button>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Live agent activity and status"
            data-testid="live-status-popover"
            style={{ top: pos.top, left: pos.left }}
            className="fixed z-50 w-[420px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-border bg-muted/30 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <Activity className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span className="text-xs font-semibold">Live Agent &amp; Studio Status</span>
              </div>
              <Badge
                variant={
                  pill.tone === "running"
                    ? "default"
                    : pill.tone === "active"
                      ? "healthy"
                      : pill.tone === "attention"
                        ? "degraded"
                        : "secondary"
                }
                className="text-[10px] capitalize"
              >
                {data?.state ?? "idle"}
              </Badge>
            </div>

            <div className="ors-scroll max-h-[72vh] divide-y divide-border overflow-y-auto">
              {/* Active MCP Agents */}
              <div className="space-y-2 p-3.5">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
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
                            <div className="truncate text-[11px] text-muted-foreground">
                              {call.agent_display_name} · {call.machine_display_name}
                              {call.project_name ? ` · ${call.project_name}` : ""}
                            </div>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-[10.5px] text-primary tabular-nums">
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
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            <span className="truncate">{ag.agent_display_name}</span>
                          </div>
                          <div className="truncate text-[11px] text-muted-foreground">
                            {ag.last_action} · {ag.calls_last_5m} call(s) / 5m
                          </div>
                        </div>
                        <span className="shrink-0 text-[10.5px] text-muted-foreground tabular-nums">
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

              {/* Active Project */}
              {data?.active_project && (
                <div className="space-y-2 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Active Project
                    </span>
                    <Badge variant="outline" className="px-1.5 py-0 text-[10px] capitalize">
                      {data.active_project.current_phase.replace(/_/g, " ")}
                    </Badge>
                  </div>
                  <Link
                    to={`/projects/${encodeURIComponent(data.active_project.slug)}/${data.active_project.suggested_tab}`}
                    onClick={() => setOpen(false)}
                    className="block truncate text-sm font-semibold text-foreground hover:text-primary hover:underline"
                  >
                    {data.active_project.name}
                  </Link>
                  <div className="flex flex-wrap gap-1.5">
                    {PROJECT_SHORTCUTS.map(({ key, label, Icon }) => (
                      <Link
                        key={key}
                        to={`/projects/${encodeURIComponent(data.active_project!.slug)}/${key}`}
                        onClick={() => setOpen(false)}
                        className="inline-flex h-6 items-center gap-1 rounded border border-border bg-background px-2 text-[11px] font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-accent"
                      >
                        <Icon className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                        <span>{label}</span>
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {/* Ongoing Tasks & Attention */}
              {data &&
                ((data.attention.open_human_requests_count ?? data.attention.open_human_requests?.length ?? 0) > 0 ||
                    (data.attention.pending_pivots_count ?? 0) > 0 ||
                    (data.attention.pending_human_tasks_count ?? 0) > 0 ||
                    (data.attention.open_paywall_count ?? 0) > 0 ||
                    (data.attention.open_templates_count ?? 0) > 0 ||
                    (data.attention.blocker_comments_count ?? 0) +
                      (data.attention.unreviewed_high_phi_count ?? 0) +
                      (data.attention.failed_batches_count ?? 0) +
                      (data.attention.phase_drift_projects_count ?? 0) >
                      0 ||
                    (data.attention.pending_gates_count ?? 0) > 0 ||
                    data.attention.pending_gates.length > 0 ||
                    data.attention.open_comments > 0 ||
                    data.attention.proposed_memories > 0 ||
                    data.ongoing_tasks.length > 0) && (
                  <div className="space-y-2.5 p-3.5">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Ongoing Tasks &amp; Attention
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {(data.attention.open_human_requests ?? []).slice(0, 3).map((req) => (
                        <Link
                          key={req.id}
                          to={`/inbox?id=${encodeURIComponent(req.id)}`}
                          onClick={() => setOpen(false)}
                          className="inline-flex max-w-full items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 hover:bg-amber-500/25 dark:text-amber-300"
                        >
                          <Inbox className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{req.title}</span>
                        </Link>
                      ))}
                      {(data.attention.pending_pivots_count ?? 0) > 0 && (
                        <Link
                          to="/inbox?tab=pivots"
                          onClick={() => setOpen(false)}
                          className="inline-flex items-center gap-1 rounded-full border border-orange-500/40 bg-orange-500/10 px-2 py-0.5 text-[10.5px] font-medium text-orange-700 hover:bg-orange-500/20 dark:text-orange-300 tabular-nums"
                        >
                          <span>{data.attention.pending_pivots_count} pivot(s)</span>
                        </Link>
                      )}
                      {(data.attention.pending_human_tasks_count ?? 0) > 0 && (
                        <Link
                          to="/inbox?tab=tasks"
                          onClick={() => setOpen(false)}
                          className="inline-flex items-center gap-1 rounded-full border border-indigo-500/40 bg-indigo-500/10 px-2 py-0.5 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-300 tabular-nums"
                        >
                          <span>{data.attention.pending_human_tasks_count} task(s) for you</span>
                        </Link>
                      )}
                      {(data.attention.open_paywall_count ?? 0) > 0 && (
                        <Link
                          to="/inbox?tab=media"
                          onClick={() => setOpen(false)}
                          className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10.5px] font-medium text-sky-700 hover:bg-sky-500/20 dark:text-sky-300 tabular-nums"
                        >
                          <span>{data.attention.open_paywall_count} paywalled PDF(s)</span>
                        </Link>
                      )}
                      {(data.attention.open_templates_count ?? 0) > 0 && (
                        <Link
                          to="/inbox?tab=media"
                          onClick={() => setOpen(false)}
                          className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300 tabular-nums"
                        >
                          <span>{data.attention.open_templates_count} template(s) needed</span>
                        </Link>
                      )}
                      {(() => {
                        const alertsCnt =
                          (data.attention.blocker_comments_count ?? 0) +
                          (data.attention.unreviewed_high_phi_count ?? 0) +
                          (data.attention.failed_batches_count ?? 0) +
                          (data.attention.phase_drift_projects_count ?? 0);
                        return alertsCnt > 0 ? (
                          <Link
                            to="/inbox?tab=alerts"
                            onClick={() => setOpen(false)}
                            className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-300 tabular-nums"
                          >
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            <span>{alertsCnt} alert(s)</span>
                          </Link>
                        ) : null;
                      })()}
                      {data.attention.pending_gates.slice(0, 3).map((g) => (
                        <Link
                          key={`${g.project_id}-${g.gate_key}`}
                          to={`/projects/${encodeURIComponent(g.project_slug)}/pipeline?gate=${encodeURIComponent(g.gate_key)}`}
                          onClick={() => setOpen(false)}
                          className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-400"
                        >
                          <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                          <span>{humanizeGate(g.gate_key, true)}</span>
                        </Link>
                      ))}
                      {(data.attention.pending_gates_count ?? 0) > data.attention.pending_gates.length && (
                        <Link
                          to="/inbox?tab=gates"
                          onClick={() => setOpen(false)}
                          className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-400 tabular-nums"
                        >
                          <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                          <span>{data.attention.pending_gates_count} gate(s)</span>
                        </Link>
                      )}
                      {data.attention.open_comments > 0 && (
                        <Link
                          to={
                            (data.attention.blocker_comments_count ?? 0) > 0
                              ? "/inbox?tab=alerts"
                              : (data.attention.open_comments_by_project ?? []).length > 0
                                ? `/projects/${encodeURIComponent(data.attention.open_comments_by_project![0].project_slug)}/files`
                                : "/inbox?tab=alerts"
                          }
                          onClick={() => setOpen(false)}
                          className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[10.5px] font-medium text-foreground hover:bg-accent tabular-nums"
                        >
                          <MessageSquare className="h-3 w-3 text-primary" aria-hidden="true" />
                          <span>{data.attention.open_comments} open comment(s)</span>
                        </Link>
                      )}
                      {data.attention.proposed_memories > 0 && (
                        <Link
                          to="/hub?tab=memory"
                          onClick={() => setOpen(false)}
                          className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[10.5px] font-medium text-foreground hover:bg-accent tabular-nums"
                        >
                          <Brain className="h-3 w-3 text-primary" aria-hidden="true" />
                          <span>{data.attention.proposed_memories} proposed memory</span>
                        </Link>
                      )}
                    </div>

                    {data.ongoing_tasks.length > 0 && (
                      <div className="space-y-1">
                        {data.ongoing_tasks.slice(0, 4).map((t) => (
                          <Link
                            key={t.id}
                            to={`/projects/${encodeURIComponent(t.project_slug)}/pipeline`}
                            onClick={() => setOpen(false)}
                            className="flex items-center justify-between gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted/60"
                          >
                            <span className="truncate text-foreground">{t.title}</span>
                            <Badge variant={t.status === "blocked" ? "failed" : "outline"} className="shrink-0 px-1.5 py-0 text-[9.5px]">
                              {t.owner} · {humanizeStage(t.phase)}
                            </Badge>
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                )}

              {/* Recent MCP Activity */}
              <div className="space-y-1.5 p-3.5">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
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
                              className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                              aria-hidden="true"
                            />
                          ) : item.status === "denied" ? (
                            <AlertTriangle
                              className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400"
                              aria-hidden="true"
                            />
                          ) : (
                            <XCircle
                              className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400"
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="truncate font-medium text-foreground">
                              {item.action_label}
                            </div>
                            <div className="truncate text-[10.5px] text-muted-foreground">
                              {item.agent_display_name}
                              {item.project_name ? ` · ${item.project_name}` : ""}
                            </div>
                          </div>
                        </div>
                        <div className="shrink-0 text-right text-[10.5px] text-muted-foreground tabular-nums">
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
              <span className="text-[10.5px] text-muted-foreground">Live SSE synced</span>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

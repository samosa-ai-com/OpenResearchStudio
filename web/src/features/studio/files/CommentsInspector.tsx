import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  MessageSquarePlus,
  RotateCcw,
  X,
} from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { formatShortcut, isPrimaryModEvent } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import type { CommentItem } from "../studioApi";
import { getBaseName } from "./fileTreeUtils";

interface CommentsInspectorProps {
  slug: string;
  selectedPath: string;
  allComments: CommentItem[];
  pendingPin: { x_pct: number; y_pct: number } | null;
  pendingLineAnchor: number | null;
  activeCommentId: string | null;
  submitting: boolean;
  onClearAnchors: () => void;
  onSubmitComment: (payload: { body: string; severity: string }) => Promise<void>;
  onReply: (id: string, body: string) => Promise<void>;
  onToggleStatus: (id: string, nextStatus: "open" | "resolved") => Promise<void>;
  onJumpToComment: (comment: CommentItem) => void;
}

type ScopeMode = "file" | "all";
type StatusFilter = "all" | "open" | "resolved";

export function CommentsInspector({
  slug,
  selectedPath,
  allComments,
  pendingPin,
  pendingLineAnchor,
  activeCommentId,
  submitting,
  onClearAnchors,
  onSubmitComment,
  onReply,
  onToggleStatus,
  onJumpToComment,
}: CommentsInspectorProps) {
  const [scope, setScope] = useState<ScopeMode>("file");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [body, setBody] = useState("");
  const [severity, setSeverity] = useState("note");
  const [replyMap, setReplyMap] = useState<Record<string, string>>({});
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (activeCommentId && cardRefs.current[activeCommentId]) {
      cardRefs.current[activeCommentId]?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }
  }, [activeCommentId]);

  const fileComments = allComments.filter((c) => c.artifact_path === selectedPath);
  const imagePinNumber = new Map<string, number>();
  fileComments
    .filter((c) => typeof c.anchor?.x_pct === "number")
    .forEach((c, idx) => imagePinNumber.set(c.id, idx + 1));

  const visible = (scope === "file" ? fileComments : allComments).filter((c) => {
    if (statusFilter === "open") return c.status !== "resolved";
    if (statusFilter === "resolved") return c.status === "resolved";
    return true;
  });

  const handleSubmit = async () => {
    if (!selectedPath || !body.trim() || submitting) return;
    await onSubmitComment({ body: body.trim(), severity });
    setBody("");
  };

  return (
    <aside
      className="flex h-full w-[320px] shrink-0 flex-col border-l border-border bg-card/70"
      aria-label="Anchored comments inspector"
    >
      {/* Inspector Header */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
        <div className="flex items-center gap-1.5">
          <MessageSquarePlus className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span className="text-[11px] font-semibold tracking-wider text-muted-foreground">
            COMMENTS
          </span>
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
            {fileComments.length}
          </span>
          <InfoTooltip
            title="SHA-256 Anchor Tracking"
            side="left"
            content="Each thread hashes the artifact at pin time. When the file changes, Studio flags stale anchors automatically so reviewers verify context before resolving."
          />
        </div>
        <AgentPromptButton
          prompt={agentPrompts.addComment(slug, selectedPath || undefined)}
          label="Add via Agent"
          size="xs"
          variant="ghost"
        />
      </div>

      {/* Scope & Status Filter */}
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border px-3 py-2">
        <div className="grid grid-cols-2 rounded-md border border-border bg-muted/40 p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setScope("file")}
            className={cn(
              "rounded py-0.5 font-medium transition-colors tabular-nums",
              scope === "file"
                ? "bg-background text-foreground shadow-2xs"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            This File ({fileComments.length})
          </button>
          <button
            type="button"
            onClick={() => setScope("all")}
            className={cn(
              "rounded py-0.5 font-medium transition-colors tabular-nums",
              scope === "all"
                ? "bg-background text-foreground shadow-2xs"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            All Files ({allComments.length})
          </button>
        </div>

        <div className="flex items-center gap-1">
          {(["all", "open", "resolved"] as StatusFilter[]).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={cn(
                "rounded-full px-2 py-0.5 text-[10.5px] font-medium capitalize transition-colors",
                statusFilter === st
                  ? "bg-primary/12 text-primary"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {/* Pin Composer */}
      <div className="shrink-0 space-y-2 border-b border-border bg-muted/20 p-3">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            {pendingPin ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-[10.5px] font-medium text-primary tabular-nums">
                Pin: {pendingPin.x_pct}%, {pendingPin.y_pct}%
                <button
                  type="button"
                  aria-label="Clear pin"
                  onClick={onClearAnchors}
                  className="hover:text-foreground"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ) : pendingLineAnchor ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-[10.5px] font-medium text-primary tabular-nums">
                Line {pendingLineAnchor}
                <button
                  type="button"
                  aria-label="Clear line anchor"
                  onClick={onClearAnchors}
                  className="hover:text-foreground"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ) : (
              <span className="text-[11px] text-muted-foreground">
                New anchored note
              </span>
            )}
          </div>
          <select
            aria-label="Comment severity"
            value={severity}
            onChange={(e) => setSeverity(e.target.value)}
            className="h-6 rounded border border-input bg-background px-1.5 text-[10.5px] text-foreground outline-none"
          >
            <option value="note">note</option>
            <option value="suggestion">suggestion</option>
            <option value="blocker">blocker</option>
          </select>
        </div>

        <Input
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && isPrimaryModEvent(e)) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder={`Add anchored comment (${formatShortcut("Enter")})...`}
          className="h-8 text-xs"
          data-testid="comment-body-input"
        />
        <Button
          size="sm"
          className="h-7 w-full text-xs"
          disabled={!selectedPath || !body.trim() || submitting}
          onClick={() => void handleSubmit()}
          data-testid="comment-submit-btn"
        >
          {submitting ? "Pinning..." : "Pin Comment"}
        </Button>
      </div>

      {/* Threads List */}
      <div className="ors-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
        {visible.length === 0 ? (
          <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            {scope === "file"
              ? "No comments on this file yet. Pin a note above, click a line number, or click an image."
              : "No matching comments across this project."}
          </p>
        ) : (
          visible.map((c) => {
            const pinNo = imagePinNumber.get(c.id);
            const isActive = activeCommentId === c.id;
            return (
              <div
                key={c.id}
                ref={(el) => {
                  cardRefs.current[c.id] = el;
                }}
                className={cn(
                  "space-y-2 rounded-md border bg-background p-2.5 text-xs transition-colors",
                  isActive ? "border-primary/60 ring-1 ring-primary/30" : "border-border"
                )}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1">
                    {pinNo !== undefined && (
                      <span
                        className={cn(
                          "inline-flex h-4 w-4 items-center justify-center rounded-full text-[9.5px] font-bold text-white",
                          c.status === "resolved"
                            ? "bg-emerald-500"
                            : c.stale_anchor
                              ? "bg-amber-500"
                              : "bg-rose-500"
                        )}
                      >
                        {pinNo}
                      </span>
                    )}
                    <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                      {c.author_role}
                    </Badge>
                    {c.severity && c.severity !== "note" && (
                      <Badge
                        variant={c.severity === "blocker" ? "failed" : "degraded"}
                        className="px-1.5 py-0 text-[10px]"
                      >
                        {c.severity}
                      </Badge>
                    )}
                  </div>

                  {c.status !== "resolved" ? (
                    <button
                      type="button"
                      aria-label="Resolve comment"
                      title="Mark comment resolved"
                      onClick={() => void onToggleStatus(c.id, "resolved")}
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1">
                      <Badge variant="healthy" className="px-1.5 py-0 text-[9.5px]">
                        resolved
                      </Badge>
                      <button
                        type="button"
                        aria-label="Reopen comment"
                        title="Reopen comment"
                        onClick={() => void onToggleStatus(c.id, "open")}
                        className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>

                {(scope === "all" || typeof c.anchor?.x_pct === "number" || typeof c.anchor?.line_start === "number") && (
                  <button
                    type="button"
                    onClick={() => onJumpToComment(c)}
                    className="flex flex-wrap items-center gap-1.5 text-left font-mono text-[10px] text-primary hover:underline"
                  >
                    {scope === "all" && (
                      <span className="truncate max-w-[180px]" title={c.artifact_path}>
                        {getBaseName(c.artifact_path)}
                      </span>
                    )}
                    {typeof c.anchor?.x_pct === "number" && (
                      <span className="tabular-nums text-muted-foreground">
                        ({c.anchor.x_pct}%, {c.anchor.y_pct}%)
                      </span>
                    )}
                    {typeof c.anchor?.line_start === "number" &&
                      typeof c.anchor?.x_pct !== "number" && (
                        <span className="tabular-nums text-muted-foreground">
                          line {c.anchor.line_start}
                        </span>
                      )}
                  </button>
                )}

                {c.stale_anchor && c.status !== "resolved" && (
                  <div className="flex items-center gap-1 text-[10.5px] text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Stale anchor (file changed)</span>
                  </div>
                )}
                {c.stale_anchor && c.status === "resolved" && (
                  <div className="flex items-center gap-1 text-[10px] text-muted-foreground/75">
                    <AlertTriangle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    <span>Resolved prior to later edit</span>
                  </div>
                )}

                <p className="leading-relaxed text-foreground [overflow-wrap:anywhere]">{c.body}</p>

                {c.replies.map((r) => (
                  <div
                    key={r.id}
                    className="rounded bg-muted/55 px-2 py-1.5 text-[11px] leading-snug text-muted-foreground [overflow-wrap:anywhere]"
                  >
                    <span className="font-medium text-foreground">{r.author_role}:</span>{" "}
                    {r.body}
                  </div>
                ))}

                {c.status !== "resolved" && (
                  <div className="flex gap-1 pt-0.5">
                    <Input
                      className="h-7 text-[11px]"
                      placeholder="Reply..."
                      value={replyMap[c.id] ?? ""}
                      onChange={(e) => setReplyMap((m) => ({ ...m, [c.id]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (replyMap[c.id] ?? "").trim()) {
                          e.preventDefault();
                          const text = (replyMap[c.id] ?? "").trim();
                          setReplyMap((m) => ({ ...m, [c.id]: "" }));
                          void onReply(c.id, text);
                        }
                      }}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => {
                        const text = (replyMap[c.id] ?? "").trim();
                        if (!text) return;
                        setReplyMap((m) => ({ ...m, [c.id]: "" }));
                        void onReply(c.id, text);
                      }}
                      disabled={!(replyMap[c.id] ?? "").trim()}
                    >
                      Send
                    </Button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}

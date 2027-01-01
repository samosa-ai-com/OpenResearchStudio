import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  MessageSquarePlus,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Status, Tag } from "@/components/ui/status";
import { isPrimaryModEvent, formatShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { AutoLinkProjectFiles } from "../AutoLinkProjectFiles";
import type { CommentItem } from "../studioApi";
import { formatRelativeTime } from "../useLiveStudioStatus";
import { formatAnchorLabel, type PendingAnchor } from "./commentAnchors";
import { getBaseName } from "./fileTreeUtils";

interface CommentsInspectorProps {
  slug: string;
  selectedPath: string;
  allComments: CommentItem[];
  pendingAnchor: PendingAnchor | null;
  activeCommentId: string | null;
  submitting: boolean;
  onClearAnchors: () => void;
  onSubmitComment: (payload: { body: string; severity: string }) => Promise<void>;
  onEditComment: (id: string, payload: { body: string; severity: string }) => Promise<void>;
  onDeleteComment: (id: string) => Promise<void>;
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
  pendingAnchor,
  activeCommentId,
  submitting,
  onClearAnchors,
  onSubmitComment,
  onEditComment,
  onDeleteComment,
  onReply,
  onToggleStatus,
  onJumpToComment,
}: CommentsInspectorProps) {
  const [scope, setScope] = useState<ScopeMode>("file");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [body, setBody] = useState("");
  const [severity, setSeverity] = useState("note");
  const [replyMap, setReplyMap] = useState<Record<string, string>>({});
  const [openReplyIds, setOpenReplyIds] = useState<Record<string, boolean>>({});
  const [composerFocused, setComposerFocused] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [editSeverity, setEditSeverity] = useState("note");
  const [savingEdit, setSavingEdit] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (activeCommentId && cardRefs.current[activeCommentId]) {
      const el = cardRefs.current[activeCommentId];
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
  }, [activeCommentId]);

  useEffect(() => {
    if (pendingAnchor) {
      composerRef.current?.focus();
    }
  }, [pendingAnchor]);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(140, Math.max(52, el.scrollHeight))}px`;
  }, [body]);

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

  const composerExpanded = composerFocused || body.trim().length > 0 || Boolean(pendingAnchor);
  const handleSubmit = async () => {
    if (!selectedPath || !body.trim() || submitting) return;
    await onSubmitComment({ body: body.trim(), severity });
    setBody("");
    setComposerFocused(false);
  };

  const pendingLabel = formatAnchorLabel(pendingAnchor);
  const pendingQuote =
    pendingAnchor && "quote" in pendingAnchor ? pendingAnchor.quote : undefined;

  return (
    <aside
      className="flex h-full w-[320px] shrink-0 flex-col border-l border-border in-data-narrow:w-full in-data-narrow:border-l-0 bg-card/70"
      aria-label="Comments"
    >
      {/* Inspector Header */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1.5 overflow-hidden border-b border-border px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <MessageSquarePlus className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span className="truncate text-xs font-semibold tracking-wider text-muted-foreground">
            COMMENTS
          </span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {fileComments.length}
          </span>
          <InfoTooltip
            title="Where a comment belongs"
            side="left"
            content="Each comment remembers the file version, line range, PDF page, or image spot it was written on. Select text in Edit, Markdown Preview, or PDF view to quote and anchor automatically."
          />
        </div>
        <div className="shrink-0">
          <AgentPromptButton
            prompt={agentPrompts.reviewComments(
              slug,
              scope === "file" && selectedPath ? selectedPath : undefined
            )}
            label="Review"
            size="xs"
            variant="ghost"
          />
        </div>
      </div>

      {/* Scope & Status Filter */}
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border px-3 py-2">
        <div className="grid grid-cols-2 rounded-md border border-border bg-muted/40 p-0.5 text-xs">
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
                "rounded-full px-2 py-0.5 text-xs font-medium capitalize transition-colors",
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

      {/* Pin Composer (compact single-row until focused or anchored) */}
      <div className="shrink-0 space-y-2 border-b border-border bg-muted/20 p-2.5">
        {(composerExpanded || pendingAnchor) && (
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              {pendingAnchor && pendingLabel ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-xs font-medium text-primary tabular-nums">
                  {pendingLabel}
                  <button
                    type="button"
                    aria-label="Clear anchor"
                    onClick={onClearAnchors}
                    className="hover:text-foreground"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ) : (
                <span className="text-xs text-muted-foreground">Whole-file comment</span>
              )}
            </div>
            <select
              aria-label="Comment severity"
              value={severity}
              onChange={(e) => setSeverity(e.target.value)}
              className="h-6 rounded border border-input bg-background px-1.5 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="note">note</option>
              <option value="suggestion">suggestion</option>
              <option value="blocker">blocker</option>
            </select>
          </div>
        )}

        {pendingQuote && (
          <blockquote
            data-testid="pending-comment-quote"
            className="line-clamp-3 rounded-r border-l-2 border-primary/50 bg-background/80 px-2 py-1 text-[11px] italic text-muted-foreground"
          >
            &ldquo;{pendingQuote}&rdquo;
          </blockquote>
        )}

        <textarea
          ref={composerRef}
          rows={composerExpanded ? 2 : 1}
          value={body}
          onFocus={() => setComposerFocused(true)}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && isPrimaryModEvent(e)) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder={`Write a comment (${formatShortcut("Enter")} to add)`}
          className="ors-scroll w-full resize-none rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
          data-testid="comment-body-input"
        />
        {composerExpanded && (
          <Button
            size="sm"
            className="h-7 w-full text-xs"
            disabled={!selectedPath || !body.trim() || submitting}
            onClick={() => void handleSubmit()}
            data-testid="comment-submit-btn"
          >
            {submitting ? "Adding..." : pendingLabel ? `Add Comment (${pendingLabel})` : "Add Comment"}
          </Button>
        )}
      </div>

      {/* Threads List */}
      <div className="ors-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
        {visible.length === 0 ? (
          <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            {scope === "file"
              ? "No comments on this file yet. Select text to quote, click a line number, right-click, or add a whole-file note above."
              : "No matching comments across this project."}
          </p>
        ) : (
          visible.map((c) => {
            const pinNo = imagePinNumber.get(c.id);
            const isActive = activeCommentId === c.id;
            const isEditing = editingId === c.id;
            const anchorLabel = formatAnchorLabel(c.anchor);
            const quoteText =
              typeof c.anchor?.quote === "string" && c.anchor.quote.trim()
                ? c.anchor.quote.trim()
                : undefined;
            return (
              <div
                key={c.id}
                ref={(el) => {
                  cardRefs.current[c.id] = el;
                }}
                data-comment-id={c.id}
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
                          "inline-flex h-5 w-5 items-center justify-center rounded-full text-xs font-bold text-on-status",
                          c.status === "resolved"
                            ? "bg-success"
                            : c.stale_anchor
                              ? "bg-warning"
                              : "bg-danger"
                        )}
                      >
                        {pinNo}
                      </span>
                    )}
                    <Tag>{c.author_role}</Tag>
                    {c.severity && c.severity !== "note" && (
                      <Status
                        tone={c.severity === "blocker" ? "danger" : "warning"}
                        className="capitalize"
                      >
                        {c.severity}
                      </Status>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {!isEditing && (
                      <button
                        type="button"
                        aria-label="Edit comment"
                        title="Edit comment"
                        onClick={() => {
                          setEditingId(c.id);
                          setEditBody(c.body);
                          setEditSeverity(c.severity || "note");
                        }}
                        className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <Pencil className="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}
                    {c.status !== "resolved" ? (
                      <button
                        type="button"
                        aria-label="Resolve comment"
                        title="Mark comment resolved"
                        onClick={() => void onToggleStatus(c.id, "resolved")}
                        className="inline-flex h-5 w-5 items-center justify-center rounded text-success hover:bg-success-fill/10"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    ) : (
                      <>
                        <Status tone="success">resolved</Status>
                        <button
                          type="button"
                          aria-label="Reopen comment"
                          title="Reopen comment"
                          onClick={() => void onToggleStatus(c.id, "open")}
                          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      aria-label="Delete comment"
                      title="Delete comment"
                      onClick={async () => {
                        const ok = await askToConfirm({
                          title: "Delete comment?",
                          body:
                            c.replies.length > 0
                              ? `This will permanently delete this comment and its ${c.replies.length} repl${c.replies.length === 1 ? "y" : "ies"}.`
                              : "This will permanently delete this comment.",
                          confirmLabel: "Delete",
                          danger: true,
                        });
                        if (ok) {
                          if (editingId === c.id) setEditingId(null);
                          await onDeleteComment(c.id);
                        }
                      }}
                      className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {(scope === "all" || anchorLabel) && (
                  <button
                    type="button"
                    onClick={() => onJumpToComment(c)}
                    className="flex flex-wrap items-center gap-1.5 text-left font-mono text-xs text-primary hover:underline"
                  >
                    {scope === "all" && (
                      <span className="max-w-[180px] truncate" title={c.artifact_path}>
                        {getBaseName(c.artifact_path)}
                      </span>
                    )}
                    {anchorLabel && (
                      <span className="tabular-nums text-muted-foreground">{anchorLabel}</span>
                    )}
                  </button>
                )}

                <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  {c.created_at && <span>{formatRelativeTime(c.created_at)}</span>}
                  {c.file_missing && (
                    <span className="inline-flex items-center gap-1 rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
                      File missing
                    </span>
                  )}
                </div>

                {c.stale_anchor && c.status !== "resolved" && (
                  <div className="flex items-center gap-1 text-xs text-warning">
                    <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Stale anchor (file changed)</span>
                  </div>
                )}
                {c.stale_anchor && c.status === "resolved" && (
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    <AlertTriangle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    <span>Resolved prior to later edit</span>
                  </div>
                )}

                {quoteText && (
                  <blockquote className="rounded-r border-l-2 border-primary/45 bg-muted/40 px-2 py-1 text-[11px] italic text-muted-foreground [overflow-wrap:anywhere]">
                    &ldquo;{quoteText}&rdquo;
                  </blockquote>
                )}

                {isEditing ? (
                  <div className="space-y-1.5">
                    <textarea
                      rows={3}
                      aria-label="Edit comment body"
                      value={editBody}
                      onChange={(e) => setEditBody(e.target.value)}
                      className="w-full resize-y rounded border border-input bg-background px-2 py-1 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    />
                    <div className="flex items-center justify-between gap-1.5">
                      <select
                        aria-label="Edit comment severity"
                        value={editSeverity}
                        onChange={(e) => setEditSeverity(e.target.value)}
                        className="h-6 rounded border border-input bg-background px-1.5 text-xs text-foreground"
                      >
                        <option value="note">note</option>
                        <option value="suggestion">suggestion</option>
                        <option value="blocker">blocker</option>
                      </select>
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-xs"
                          onClick={() => setEditingId(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          className="h-6 px-2 text-xs"
                          disabled={!editBody.trim() || savingEdit}
                          onClick={async () => {
                            setSavingEdit(true);
                            try {
                              await onEditComment(c.id, {
                                body: editBody.trim(),
                                severity: editSeverity,
                              });
                              setEditingId(null);
                            } finally {
                              setSavingEdit(false);
                            }
                          }}
                        >
                          {savingEdit ? "Saving..." : "Save"}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="leading-relaxed text-foreground [overflow-wrap:anywhere]">
                    <AutoLinkProjectFiles slug={slug} text={c.body} />
                  </p>
                )}

                {c.replies.map((r) => (
                  <div
                    key={r.id}
                    className="rounded bg-muted/55 px-2 py-1.5 text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]"
                  >
                    <span className="font-medium text-foreground">{r.author_role}:</span>{" "}
                    <AutoLinkProjectFiles slug={slug} text={r.body} />
                  </div>
                ))}

                {c.status !== "resolved" && (
                  openReplyIds[c.id] || (replyMap[c.id] ?? "").length > 0 ? (
                    <div className="flex gap-1 pt-0.5">
                      <Input
                        autoFocus
                        className="h-7 text-xs"
                        placeholder="Reply..."
                        value={replyMap[c.id] ?? ""}
                        onChange={(e) => setReplyMap((m) => ({ ...m, [c.id]: e.target.value }))}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && (replyMap[c.id] ?? "").trim()) {
                            e.preventDefault();
                            const text = (replyMap[c.id] ?? "").trim();
                            setReplyMap((m) => ({ ...m, [c.id]: "" }));
                            setOpenReplyIds((m) => ({ ...m, [c.id]: false }));
                            void onReply(c.id, text);
                          } else if (e.key === "Escape" && !(replyMap[c.id] ?? "").trim()) {
                            setOpenReplyIds((m) => ({ ...m, [c.id]: false }));
                          }
                        }}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => {
                          const text = (replyMap[c.id] ?? "").trim();
                          if (!text) return;
                          setReplyMap((m) => ({ ...m, [c.id]: "" }));
                          setOpenReplyIds((m) => ({ ...m, [c.id]: false }));
                          void onReply(c.id, text);
                        }}
                        disabled={!(replyMap[c.id] ?? "").trim()}
                      >
                        Send
                      </Button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setOpenReplyIds((m) => ({ ...m, [c.id]: true }))}
                      className="text-xs font-medium text-muted-foreground hover:text-primary"
                    >
                      Reply
                    </button>
                  )
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}

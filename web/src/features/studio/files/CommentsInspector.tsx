import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { TextButton } from "@/components/ui/listParts";
import { isPrimaryModEvent } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import type { CommentItem } from "../studioApi";
import { CommentThread } from "./CommentThread";

interface CommentsInspectorProps {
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

const scopeButtonClass = (active: boolean) =>
  cn(
    "rounded-sm px-2 py-0.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    active
      ? "bg-primary text-primary-foreground"
      : "text-muted-foreground hover:text-foreground"
  );

export function CommentsInspector({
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
  const [body, setBody] = useState("");
  const [severity, setSeverity] = useState("note");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const openListRef = useRef<HTMLUListElement | null>(null);
  const wantListFocusRef = useRef(false);
  const [focusRequest, setFocusRequest] = useState(0);

  const fileComments = useMemo(
    () => allComments.filter((c) => c.artifact_path === selectedPath),
    [allComments, selectedPath]
  );
  const hasOtherComments = allComments.some((c) => c.artifact_path !== selectedPath);

  useEffect(() => {
    if (!hasOtherComments && scope === "all") setScope("file");
  }, [hasOtherComments, scope]);

  const pinNumbers = useMemo(() => {
    const map = new Map<string, number>();
    const counts = new Map<string, number>();
    for (const c of allComments) {
      if (typeof c.anchor?.x_pct !== "number") continue;
      const next = (counts.get(c.artifact_path) ?? 0) + 1;
      counts.set(c.artifact_path, next);
      map.set(c.id, next);
    }
    return map;
  }, [allComments]);

  const scoped = scope === "file" ? fileComments : allComments;
  const openComments = scoped.filter((c) => c.status !== "resolved");
  const doneComments = scoped.filter((c) => c.status === "resolved");
  const openKey = openComments.map((c) => c.id).join(",");

  const requestListFocus = () => {
    wantListFocusRef.current = true;
    setFocusRequest((n) => n + 1);
  };

  useEffect(() => {
    if (!wantListFocusRef.current) return;
    wantListFocusRef.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    (openListRef.current ?? scrollRef.current)?.focus({ preventScroll: true });
  }, [focusRequest, openKey, pendingPin, pendingLineAnchor]);

  const handleSubmit = async () => {
    if (!selectedPath || !body.trim() || submitting) return;
    try {
      await onSubmitComment({ body: body.trim(), severity });
      setBody("");
      setSeverity("note");
      requestListFocus();
    } catch {
      // The parent shows why it failed; keep what was written.
    }
  };

  const toggleStatus = async (id: string, nextStatus: "open" | "resolved") => {
    try {
      await onToggleStatus(id, nextStatus);
      requestListFocus();
    } catch {
      // The parent shows why it failed; the comment stays where it is.
    }
  };

  const clearAnchor = () => {
    onClearAnchors();
    requestListFocus();
  };

  const emptyMessage =
    scoped.length === 0
      ? scope === "file"
        ? "No comments on this file."
        : "No comments yet."
      : "Nothing open.";

  return (
    <aside
      className="flex h-full w-[320px] shrink-0 flex-col border-l border-border bg-card/70 in-data-narrow:w-full in-data-narrow:border-l-0"
      aria-label="Comments"
    >
      <div className="flex h-9 shrink-0 items-center border-b border-border px-3">
        <h2 className="text-sm font-medium">Comments</h2>
      </div>

      {hasOtherComments && (
        <div
          role="group"
          aria-label="Whose comments"
          className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2"
        >
          <button
            type="button"
            aria-pressed={scope === "file"}
            onClick={() => setScope("file")}
            className={scopeButtonClass(scope === "file")}
          >
            This file {fileComments.length}
          </button>
          <button
            type="button"
            aria-pressed={scope === "all"}
            onClick={() => setScope("all")}
            className={scopeButtonClass(scope === "all")}
          >
            All files {allComments.length}
          </button>
        </div>
      )}

      <div className="shrink-0 space-y-2 border-b border-border p-3">
        {(pendingPin || pendingLineAnchor !== null) && (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {pendingPin ? "About the marked spot" : `About line ${pendingLineAnchor}`}
            </span>
            <TextButton
              aria-label="About the whole file instead"
              className="text-xs"
              onClick={clearAnchor}
            >
              Whole file
            </TextButton>
          </div>
        )}

        <Input
          value={body}
          onChange={(e) => {
            const next = e.target.value;
            setBody(next);
            if (!next.trim()) setSeverity("note");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && isPrimaryModEvent(e)) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          disabled={!selectedPath}
          placeholder="Write a comment"
          aria-label="Write a comment"
          className="h-8 text-sm"
          data-testid="comment-body-input"
        />

        {body.trim() && (
          <div className="flex items-center gap-2">
            <select
              aria-label="Kind of comment"
              value={severity}
              onChange={(e) => setSeverity(e.target.value)}
              className="h-7 rounded-md border border-input bg-background px-1.5 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="note">Note</option>
              <option value="suggestion">Suggestion</option>
              <option value="blocker">Must be fixed</option>
            </select>
            <Button
              type="button"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={!selectedPath || submitting}
              onClick={() => void handleSubmit()}
              data-testid="comment-submit-btn"
            >
              {submitting ? "Adding..." : "Add"}
            </Button>
          </div>
        )}
      </div>

      <div
        ref={scrollRef}
        tabIndex={-1}
        className="ors-scroll min-h-0 flex-1 overflow-y-auto px-3 py-2 focus:outline-none"
      >
        {openComments.length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">{emptyMessage}</p>
        ) : (
          <ul
            ref={openListRef}
            aria-label="Open comments"
            tabIndex={-1}
            className="divide-y divide-border focus:outline-none"
          >
            {openComments.map((c) => (
              <CommentThread
                key={c.id}
                comment={c}
                showFile={scope === "all"}
                pinNumber={pinNumbers.get(c.id)}
                active={activeCommentId === c.id}
                onJump={onJumpToComment}
                onReply={onReply}
                onToggleStatus={toggleStatus}
              />
            ))}
          </ul>
        )}

        {doneComments.length > 0 && (
          <Fold
            title="Done"
            hint={String(doneComments.length)}
            className="mt-4 border-t border-border pt-3"
          >
            <ul className="divide-y divide-border">
              {doneComments.map((c) => (
                <CommentThread
                  key={c.id}
                  comment={c}
                  showFile={scope === "all"}
                  pinNumber={pinNumbers.get(c.id)}
                  active={activeCommentId === c.id}
                  done
                  onJump={onJumpToComment}
                  onReply={onReply}
                  onToggleStatus={toggleStatus}
                />
              ))}
            </ul>
          </Fold>
        )}
      </div>
    </aside>
  );
}

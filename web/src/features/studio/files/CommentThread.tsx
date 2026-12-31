import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TextButton } from "@/components/ui/listParts";
import { Status, Tag } from "@/components/ui/status";
import { cn } from "@/lib/utils";
import type { CommentItem } from "../studioApi";
import { getBaseName } from "./fileTreeUtils";

interface CommentThreadProps {
  comment: CommentItem;
  showFile: boolean;
  pinNumber?: number;
  active?: boolean;
  done?: boolean;
  onJump: (comment: CommentItem) => void;
  onReply: (id: string, body: string) => Promise<void>;
  onToggleStatus: (id: string, nextStatus: "open" | "resolved") => Promise<void>;
}

export function CommentThread({
  comment,
  showFile,
  pinNumber,
  active = false,
  done = false,
  onJump,
  onReply,
  onToggleStatus,
}: CommentThreadProps) {
  const rootRef = useRef<HTMLLIElement | null>(null);
  const replyInputRef = useRef<HTMLInputElement | null>(null);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const [replyOpen, setReplyOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [focusReplyButton, setFocusReplyButton] = useState(false);

  useEffect(() => {
    if (!active) return;
    const el = rootRef.current;
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [active]);

  useEffect(() => {
    if (replyOpen) replyInputRef.current?.focus();
  }, [replyOpen]);

  useEffect(() => {
    if (!focusReplyButton) return;
    setFocusReplyButton(false);
    actionsRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [focusReplyButton]);

  const closeReply = () => {
    setReplyOpen(false);
    setFocusReplyButton(true);
  };

  const sendReply = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await onReply(comment.id, text);
      setDraft("");
      closeReply();
    } catch {
      // The parent shows why it failed; the text stays so it can be sent again.
    } finally {
      setSending(false);
    }
  };

  const isHuman = comment.author_role === "human";
  const authorLabel = isHuman ? "You" : "Your agent";
  const hasPin = typeof comment.anchor?.x_pct === "number";
  const hasLine = typeof comment.anchor?.line_start === "number";
  const base = getBaseName(comment.artifact_path);
  const placeLabel = hasPin
    ? showFile
      ? `${base}, marked spot`
      : "Marked spot"
    : hasLine
      ? showFile
        ? `${base}, line ${comment.anchor.line_start}`
        : `Line ${comment.anchor.line_start}`
      : showFile
        ? base
        : null;

  return (
    <li ref={rootRef} className="relative py-3 pl-3">
      {active && (
        <span
          aria-hidden="true"
          className="absolute bottom-1 left-0 top-1 w-[2px] rounded-full bg-primary"
        />
      )}
      <div className={cn("space-y-2 text-sm", done && "text-muted-foreground")}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {pinNumber !== undefined && <Tag className="tabular-nums">{pinNumber}</Tag>}
          <Tag title={isHuman ? undefined : comment.author_role}>{authorLabel}</Tag>
          {comment.severity === "blocker" ? (
            <Status tone="danger">Must be fixed</Status>
          ) : comment.severity === "suggestion" ? (
            <Tag>Suggestion</Tag>
          ) : null}
          {placeLabel && (
            <TextButton className="text-xs" onClick={() => onJump(comment)}>
              {placeLabel}
            </TextButton>
          )}
        </div>

        {comment.stale_anchor && (
          <Status tone="warning">The file has changed since</Status>
        )}

        <p className="leading-relaxed text-foreground [overflow-wrap:anywhere]">
          {comment.body}
        </p>

        {comment.replies.length > 0 && (
          <div className="space-y-1">
            {comment.replies.map((reply) => (
              <p
                key={reply.id}
                className="text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]"
              >
                <span className="font-medium text-foreground">
                  {reply.author_role === "human" ? "You" : "Your agent"}:
                </span>{" "}
                {reply.body}
              </p>
            ))}
          </div>
        )}

        {done ? (
          <TextButton
            className="text-xs"
            onClick={() => void onToggleStatus(comment.id, "open")}
          >
            Open again
          </TextButton>
        ) : (
          <>
            <div ref={actionsRef} className="flex flex-wrap items-center gap-3">
              <TextButton
                className="text-xs"
                onClick={() => setReplyOpen(true)}
              >
                Reply
              </TextButton>
              <TextButton
                className="text-xs"
                onClick={() => void onToggleStatus(comment.id, "resolved")}
              >
                Mark as done
              </TextButton>
            </div>

            {replyOpen && (
              <div className="flex items-center gap-2">
                <Input
                  ref={replyInputRef}
                  aria-label="Your reply"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void sendReply();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      closeReply();
                    }
                  }}
                  className="h-8 text-sm"
                />
                <Button
                  type="button"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  disabled={!draft.trim() || sending}
                  onClick={() => void sendReply()}
                >
                  Send
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </li>
  );
}

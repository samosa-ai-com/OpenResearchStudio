import { useState } from "react";
import { MessageSquarePlus, ThumbsDown, ThumbsUp } from "lucide-react";
import { pushToast } from "@/components/ui/toast";
import { studioApi } from "@/features/studio/studioApi";
import { cn } from "@/lib/utils";
import { FeedbackDialog } from "./FeedbackDialog";

export type UiFeedbackSurface =
  | "files_viewer"
  | "knowledge_graph"
  | "literature_map"
  | "other"
  | "pipeline_gates"
  | "projects_home"
  | "second_brain"
  | "setup_wizard"
  | "submission_bundle";

type DownReason = "confusing" | "missing_feature" | "bug" | "slow";

const DOWN_REASONS: Array<{ id: DownReason; label: string }> = [
  { id: "confusing", label: "Confusing" },
  { id: "missing_feature", label: "Missing feature" },
  { id: "bug", label: "Bug" },
  { id: "slow", label: "Slow" },
];

export interface QuickFeedbackBarProps {
  surface: UiFeedbackSurface;
  label?: string;
  className?: string;
}

export function QuickFeedbackBar({
  surface,
  label = "Helpful?",
  className,
}: QuickFeedbackBarProps) {
  const [sentiment, setSentiment] = useState<"up" | "down" | null>(null);
  const [showReasons, setShowReasons] = useState(false);
  const [submittedReason, setSubmittedReason] = useState<DownReason | null>(null);
  const [sending, setSending] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  async function sendSignal(nextSentiment: "up" | "down", reason?: DownReason) {
    setSending(true);
    try {
      await studioApi.post("/telemetry/ui-feedback", {
        surface,
        sentiment: nextSentiment,
        ...(reason ? { reason } : {}),
      });
    } catch {
      // Keep quick feedback non-blocking.
    } finally {
      setSending(false);
    }
  }

  function handleThumbUp() {
    setSentiment("up");
    setShowReasons(false);
    setSubmittedReason(null);
    void sendSignal("up", undefined);
    pushToast("Thanks for the feedback!");
  }

  function handleThumbDown() {
    setSentiment("down");
    setShowReasons(true);
  }

  function handleReasonClick(reason: DownReason) {
    setSubmittedReason(reason);
    setShowReasons(false);
    void sendSignal("down", reason);
    pushToast("Thanks — noted.");
  }

  return (
    <>
      <div
        data-testid={`quick-feedback-${surface}`}
        className={cn(
          "inline-flex flex-wrap items-center gap-1.5 rounded-full border border-border/80 bg-muted/30 px-2.5 py-1 text-[11px] text-muted-foreground",
          className
        )}
      >
        {sentiment === "up" ? (
          <>
            <span className="font-medium text-emerald-700 dark:text-emerald-300">
              Thanks!
            </span>
            <button
              type="button"
              onClick={() => setDialogOpen(true)}
              className="text-primary hover:underline"
            >
              Add note
            </button>
          </>
        ) : sentiment === "down" && submittedReason ? (
          <>
            <span className="font-medium text-foreground">Noted — thanks!</span>
            <button
              type="button"
              onClick={() => setDialogOpen(true)}
              className="text-primary hover:underline"
            >
              Write details…
            </button>
          </>
        ) : showReasons ? (
          <>
            <span className="font-medium text-foreground">What happened?</span>
            {DOWN_REASONS.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={sending}
                data-testid={`quick-feedback-reason-${item.id}`}
                onClick={() => handleReasonClick(item.id)}
                className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-foreground transition-colors hover:border-primary hover:text-primary"
              >
                {item.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setShowReasons(false);
                setDialogOpen(true);
              }}
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              Write details…
            </button>
          </>
        ) : (
          <>
            <span>{label}</span>
            <button
              type="button"
              aria-label={`Thumbs up for ${surface.replace(/_/g, " ")}`}
              data-testid={`quick-feedback-up-${surface}`}
              disabled={sending}
              onClick={handleThumbUp}
              className="rounded p-0.5 transition-colors hover:bg-emerald-500/15 hover:text-emerald-600 dark:hover:text-emerald-300"
            >
              <ThumbsUp className="h-3 w-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={`Thumbs down for ${surface.replace(/_/g, " ")}`}
              data-testid={`quick-feedback-down-${surface}`}
              disabled={sending}
              onClick={handleThumbDown}
              className="rounded p-0.5 transition-colors hover:bg-amber-500/15 hover:text-amber-600 dark:hover:text-amber-300"
            >
              <ThumbsDown className="h-3 w-3" aria-hidden="true" />
            </button>
            <span aria-hidden="true" className="opacity-40">
              |
            </span>
            <button
              type="button"
              onClick={() => setDialogOpen(true)}
              className="inline-flex items-center gap-1 rounded-full bg-teal-700/12 px-2 py-0.5 font-medium text-teal-800 transition-colors hover:bg-teal-700/20 dark:bg-teal-400/15 dark:text-teal-200 dark:hover:bg-teal-400/25"
            >
              <MessageSquarePlus className="h-3 w-3" aria-hidden="true" />
              <span>Feedback</span>
            </button>
          </>
        )}
      </div>

      <FeedbackDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        defaultSurface={surface}
        defaultSentiment={sentiment ?? "neutral"}
        defaultCategory={sentiment === "down" ? "ux" : sentiment === "up" ? "praise" : "ux"}
      />
    </>
  );
}

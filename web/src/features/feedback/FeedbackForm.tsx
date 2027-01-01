import { useEffect, useId, useState, type FormEvent } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Info,
  Send,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { pushToast } from "@/components/ui/toast";
import { studioApi } from "@/features/studio/studioApi";
import { cn } from "@/lib/utils";

export type FeedbackCategory = "bug" | "feature_request" | "ux" | "praise" | "other";
export type FeedbackSentiment = "up" | "down" | "neutral";

interface FeedbackResponse {
  sent: boolean;
  feedback_id?: number | null;
  reason?: "unconfigured" | "rate_limited" | "network_error" | "server_rejected";
  detail?: string;
}

const CATEGORIES: Array<{ id: FeedbackCategory; label: string }> = [
  { id: "bug", label: "Bug report" },
  { id: "feature_request", label: "Feature request" },
  { id: "ux", label: "UX / Confusion" },
  { id: "praise", label: "What works well" },
  { id: "other", label: "Other" },
];

const SENTIMENTS: Array<{ id: FeedbackSentiment; label: string }> = [
  { id: "up", label: "Helpful" },
  { id: "neutral", label: "Neutral" },
  { id: "down", label: "Needs work" },
];

export const GITHUB_ISSUES_URL =
  "https://github.com/samosa-ai-com/OpenResearchStudio/issues/new";

export const FEEDBACK_PRIMARY_BTN_CLASS =
  "border border-transparent bg-teal-700 text-white hover:bg-teal-800 hover:opacity-100 dark:bg-teal-400 dark:text-slate-950 dark:hover:bg-teal-300";

export interface FeedbackFormProps {
  surface: string;
  defaultSentiment?: FeedbackSentiment;
  defaultCategory?: FeedbackCategory;
  onCancel?: () => void;
  onDone?: () => void;
  showCancel?: boolean;
  resetKey?: string | number;
  className?: string;
  onSubmittingChange?: (submitting: boolean) => void;
}

export function FeedbackForm({
  surface,
  defaultSentiment = "neutral",
  defaultCategory = "ux",
  onCancel,
  onDone,
  showCancel = false,
  resetKey,
  className,
  onSubmittingChange,
}: FeedbackFormProps) {
  const messageInputId = useId();
  const [category, setCategory] = useState<FeedbackCategory>(defaultCategory);
  const [sentiment, setSentiment] = useState<FeedbackSentiment>(defaultSentiment);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<FeedbackResponse | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    setCategory(defaultCategory);
    setSentiment(defaultSentiment);
    setResult(null);
    setValidationError(null);
  }, [resetKey, defaultCategory, defaultSentiment]);

  useEffect(() => {
    onSubmittingChange?.(submitting);
  }, [submitting, onSubmittingChange]);

  const trimmedLen = message.trim().length;
  const remaining = 2000 - message.length;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setValidationError(null);
    if (trimmedLen < 3) {
      setValidationError("Please enter at least 3 characters.");
      return;
    }
    if (message.length > 2000) {
      setValidationError("Feedback must be 2,000 characters or fewer.");
      return;
    }
    setSubmitting(true);
    setResult(null);
    try {
      const res = await studioApi.post<FeedbackResponse>("/telemetry/feedback", {
        category,
        sentiment,
        surface,
        message: message.trim(),
      });
      setResult(res);
      if (res.sent) {
        pushToast("Thank you — your feedback was sent.");
        setMessage("");
      }
    } catch (err) {
      setResult({
        sent: false,
        reason: "network_error",
        detail:
          err instanceof Error
            ? err.message
            : "Unable to send feedback right now.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className={cn("space-y-4", className)}>
      {result?.sent ? (
        <div
          data-testid="feedback-success"
          className="space-y-3 rounded-lg border border-teal-600/35 bg-teal-600/10 p-4 text-xs dark:border-teal-400/35 dark:bg-teal-400/10"
        >
          <div className="flex items-center gap-2 font-semibold text-teal-800 dark:text-teal-200">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Feedback received — thank you!</span>
          </div>
          <p className="text-muted-foreground">
            Your note helps us improve OpenResearchStudio for everyone.
            {result.feedback_id ? ` Reference #${result.feedback_id}.` : ""}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setResult(null)}>
              Send Another
            </Button>
            {onDone && (
              <Button
                type="button"
                size="sm"
                className={FEEDBACK_PRIMARY_BTN_CLASS}
                onClick={onDone}
              >
                Done
              </Button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-foreground">Category</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Feedback category">
              {CATEGORIES.map((item) => {
                const active = category === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`feedback-category-${item.id}`}
                    aria-pressed={active}
                    onClick={() => setCategory(item.id)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active
                        ? "border-teal-700 bg-teal-700/12 text-teal-900 dark:border-teal-300 dark:bg-teal-400/18 dark:text-teal-100"
                        : "border-border bg-background text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">Overall feel</span>
            <div className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 p-0.5">
              {SENTIMENTS.map((item) => {
                const active = sentiment === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSentiment(item.id)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition-colors",
                      active
                        ? "bg-background text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {item.id === "up" && <ThumbsUp className="h-3 w-3" aria-hidden="true" />}
                    {item.id === "down" && <ThumbsDown className="h-3 w-3" aria-hidden="true" />}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={messageInputId} className="text-xs font-medium text-foreground">
                Message
              </label>
              <span
                className={cn(
                  "text-[11px] tabular-nums",
                  remaining < 100 ? "text-warning" : "text-muted-foreground"
                )}
              >
                {message.length}/2000
              </span>
            </div>
            <textarea
              id={messageInputId}
              data-testid="feedback-message-input"
              rows={4}
              maxLength={2000}
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder="What were you trying to do, and what would make it better?"
              className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <p className="text-[11px] text-muted-foreground">
              Please don&apos;t include confidential patient/PHI, API keys, or unpublished research data.
            </p>
            {validationError && (
              <p className="text-xs font-medium text-destructive" role="alert">
                {validationError}
              </p>
            )}
          </div>

          {result && !result.sent && (
            <div
              data-testid="feedback-notice"
              role="status"
              className={cn(
                "space-y-2 rounded-lg border px-3 py-2.5 text-xs",
                result.reason === "unconfigured"
                  ? "border-teal-600/35 bg-teal-600/8 text-foreground dark:border-teal-400/35 dark:bg-teal-400/10"
                  : "border-destructive/40 bg-destructive/10 text-destructive"
              )}
            >
              <div className="flex items-start gap-2">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{result.detail ?? "Feedback could not be submitted right now."}</span>
              </div>
              <a
                href={GITHUB_ISSUES_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-teal-800 hover:underline dark:text-teal-300"
              >
                Open a GitHub Issue instead
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          )}

          <div className="rounded-md border border-border/80 bg-muted/25 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
            Sent <strong className="text-foreground">only</strong> when you click Submit Feedback.
            Includes your message, category, current surface (<code className="font-mono">{surface}</code>),
            OS, and app version — never your project names, files, or background telemetry.
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <a
              href={GITHUB_ISSUES_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
            >
              GitHub Issues
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
            <div className="flex items-center gap-2">
              {showCancel && onCancel && (
                <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={submitting}>
                  Cancel
                </Button>
              )}
              <Button
                type="submit"
                size="sm"
                disabled={submitting || trimmedLen < 3}
                data-testid="feedback-submit-btn"
                className={FEEDBACK_PRIMARY_BTN_CLASS}
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                {submitting ? "Sending…" : "Submit Feedback"}
              </Button>
            </div>
          </div>
        </>
      )}
    </form>
  );
}

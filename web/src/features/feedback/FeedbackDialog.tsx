import { useState } from "react";
import { MessageSquarePlus, X } from "lucide-react";
import { useDialog } from "@/lib/useDialog";
import {
  FeedbackForm,
  type FeedbackCategory,
  type FeedbackSentiment,
} from "./FeedbackForm";

export type { FeedbackCategory, FeedbackSentiment };

export function surfaceFromPathname(pathname: string): string {
  if (pathname.startsWith("/setup")) return "setup_wizard";
  if (pathname.includes("/files")) return "files_viewer";
  if (pathname.includes("/literature")) return "literature_map";
  if (pathname.includes("/pipeline")) return "pipeline_gates";
  if (pathname.includes("/memory") || pathname.startsWith("/hub") || pathname.startsWith("/skills")) return "second_brain";
  if (pathname.includes("/submission")) return "submission_bundle";
  if (pathname.startsWith("/settings")) return "settings";
  if (pathname === "/" || pathname.startsWith("/projects")) return "projects_home";
  return "global_dialog";
}

export interface FeedbackDialogProps {
  open: boolean;
  onClose: () => void;
  defaultSurface?: string;
  defaultSentiment?: FeedbackSentiment;
  defaultCategory?: FeedbackCategory;
}

export function FeedbackDialog({
  open,
  onClose,
  defaultSurface = "global_dialog",
  defaultSentiment = "neutral",
  defaultCategory = "ux",
}: FeedbackDialogProps) {
  const [submitting, setSubmitting] = useState(false);

  const dialogRef = useDialog<HTMLDivElement>({
    open,
    onClose: () => {
      if (!submitting) onClose();
    },
  });

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-dialog-title"
        data-testid="feedback-dialog"
        tabIndex={-1}
        className="w-full max-w-lg rounded-xl border border-border bg-card shadow-2xl focus:outline-none"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-600/15 text-teal-700 dark:bg-teal-400/18 dark:text-teal-300">
              <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 id="feedback-dialog-title" className="text-sm font-semibold text-foreground">
                Send Feedback
              </h2>
              <p className="text-xs text-muted-foreground">
                Share bugs, UX friction, or feature requests directly with the maintainers.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close feedback dialog"
            disabled={submitting}
            onClick={() => {
              if (!submitting) onClose();
            }}
            className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="px-5 py-4">
          <FeedbackForm
            surface={defaultSurface}
            defaultSentiment={defaultSentiment}
            defaultCategory={defaultCategory}
            onCancel={onClose}
            onDone={onClose}
            showCancel={true}
            resetKey={open ? "open" : "closed"}
            onSubmittingChange={setSubmitting}
          />
        </div>
      </div>
    </div>
  );
}

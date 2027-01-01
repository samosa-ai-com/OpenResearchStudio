import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { factLinkClass } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { safeExternalHref } from "@/lib/urls";
import { cn } from "@/lib/utils";
import { studioApi } from "../studioApi";
import { Field } from "../pipeline/Field";
import { GrantAnswer } from "./GrantAnswer";
import { SecretAnswer } from "./SecretAnswer";
import { UploadAnswer } from "./UploadAnswer";
import type { HumanRequestDTO } from "./types";

const EXPECTED_FILE_KINDS = new Set(["dataset_download", "paper_or_pdf", "file_upload"]);

function targetLabel(url: string): string {
  try {
    const hostname = new URL(url).hostname.replace(/^www\./, "");
    return `Open ${hostname}`;
  } catch {
    return "Open the website";
  }
}

function askerName(raw: string): string | null {
  const name = raw.trim();
  if (!name || name === "human-ui") return null;
  if (name === "lead-researcher") return "Lead Researcher";
  return name;
}

/** What an agent asked for, and the form that answers it. */
export function RequestDetail({ req, onDone }: { req: HumanRequestDTO; onDone: () => void }) {
  const [answerText, setAnswerText] = useState("");
  const [dismissOpen, setDismissOpen] = useState(false);
  const dismissButtonRef = useRef<HTMLButtonElement | null>(null);
  const dismissInputRef = useRef<HTMLInputElement | null>(null);
  const [dismissReason, setDismissReason] = useState("");

  useEffect(() => {
    if (dismissOpen) dismissInputRef.current?.focus();
  }, [dismissOpen]);

  const respondM = useMutation({
    mutationFn: (payload: { status: "fulfilled" | "dismissed"; response_text: string }) =>
      studioApi.post(`/human-requests/${req.id}/respond`, payload),
    onSuccess: (_d, vars) => {
      pushToast(vars.status === "dismissed" ? "Request skipped" : "Answer sent");
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const destination = req.destination_hint;
  const asker = askerName(req.requested_by);
  const detailsHint = [
    destination ? "where it goes" : null,
    asker ? "who asked" : null,
  ]
    .filter(Boolean)
    .join(", ");

  const showExpected =
    req.expected_artifact &&
    req.kind !== "credential_or_secret" &&
    req.kind !== "gate_autonomy_grant";

  // A grant has to be signed here, and a secret does not belong in a chat.
  const chatWorks = req.kind !== "credential_or_secret" && req.kind !== "gate_autonomy_grant";

  return (
    <div data-testid={`human-request-card-${req.id}`} className="space-y-5 text-sm">
      {req.reason && <p className="whitespace-pre-line text-foreground">{req.reason}</p>}

      {(req.instructions || req.target_url) && (
        <section className="space-y-1">
          <h3 className="font-semibold text-foreground">What to do</h3>
          {req.instructions && (
            <p className="whitespace-pre-line text-foreground">{req.instructions}</p>
          )}
          {safeExternalHref(req.target_url) && (
            <a
              href={safeExternalHref(req.target_url)}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "mt-2")}
            >
              {targetLabel(req.target_url)}
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </section>
      )}

      {showExpected && (
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-muted-foreground">
            {EXPECTED_FILE_KINDS.has(req.kind) ? "Expected file" : "Expected"}
          </span>
          <span className="break-words font-mono text-sm text-foreground">
            {req.expected_artifact}
          </span>
        </div>
      )}

      <section aria-label="Answer" className="space-y-3 border-t border-border pt-5">
        {req.kind === "gate_autonomy_grant" ? (
          <GrantAnswer req={req} onDone={onDone} />
        ) : req.kind === "credential_or_secret" ? (
          <SecretAnswer req={req} onDone={onDone} />
        ) : req.kind === "decision_or_input" ? (
          <>
            <Field label="Your answer">
              <textarea
                value={answerText}
                onChange={(e) => setAnswerText(e.target.value)}
                rows={4}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
            </Field>
            <Button
              type="button"
              size="sm"
              disabled={respondM.isPending || !answerText.trim()}
              onClick={() =>
                respondM.mutate({
                  status: "fulfilled",
                  response_text: answerText.trim(),
                })
              }
            >
              Send answer
            </Button>
          </>
        ) : req.kind === "manual_action" ? (
          <>
            <Field label="What you did">
              <textarea
                value={answerText}
                onChange={(e) => setAnswerText(e.target.value)}
                rows={4}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
            </Field>
            <Button
              type="button"
              size="sm"
              disabled={respondM.isPending}
              onClick={() =>
                respondM.mutate({
                  status: "fulfilled",
                  response_text: answerText.trim() || "Done",
                })
              }
            >
              Mark as done
            </Button>
            <Fold title="Send files with it">
              <UploadAnswer req={req} said={answerText} onDone={onDone} />
            </Fold>
          </>
        ) : (
          <UploadAnswer req={req} onDone={onDone} />
        )}
      </section>

      {detailsHint && (
        <Fold title="Details" hint={detailsHint}>
          <dl className="space-y-1">
            {destination && (
              <div className="flex flex-wrap items-baseline gap-x-2">
                <dt className="text-muted-foreground">Where it goes</dt>
                <dd className="break-words font-mono text-xs leading-[1.375rem] text-foreground">
                  {req.project_slug ? (
                    <Link
                      to={`/projects/${encodeURIComponent(req.project_slug)}/files?dir=${encodeURIComponent(destination.replace(/^\/+|\/+$/g, ""))}`}
                      className={factLinkClass}
                    >
                      {destination}
                    </Link>
                  ) : (
                    destination
                  )}
                </dd>
              </div>
            )}
            {asker && (
              <div className="flex flex-wrap items-baseline gap-x-2">
                <dt className="text-muted-foreground">Asked by</dt>
                <dd>{asker}</dd>
              </div>
            )}
          </dl>
        </Fold>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
        {!dismissOpen ? (
          <button
            ref={dismissButtonRef}
            type="button"
            className={cn(factLinkClass, "text-sm text-foreground")}
            onClick={() => setDismissOpen(true)}
          >
            Skip this request
          </button>
        ) : (
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <Input
              ref={dismissInputRef}
              aria-label="Reason for skipping"
              value={dismissReason}
              onChange={(e) => setDismissReason(e.target.value)}
              placeholder="Reason (optional)"
              className="h-8 min-w-[200px] flex-1"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={respondM.isPending}
              onClick={() =>
                respondM.mutate({
                  status: "dismissed",
                  response_text: dismissReason.trim() || "Dismissed by human",
                })
              }
            >
              Skip it
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setDismissOpen(false);
                requestAnimationFrame(() => dismissButtonRef.current?.focus());
              }}
            >
              Cancel
            </Button>
          </div>
        )}
        {chatWorks && (
          <span className="text-sm text-muted-foreground">
            You can also answer in the chat with your agent.
          </span>
        )}
      </div>
    </div>
  );
}

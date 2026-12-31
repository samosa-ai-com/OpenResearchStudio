import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import {
  CheckCircle2,
  ExternalLink,
  FileUp,
  FolderSearch,
  KeyRound,
  Lock,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { factLinkClass } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { humanizeGate, plural } from "@/lib/labels";
import { LocalFsBrowserModal } from "../LocalFsBrowserModal";
import { studioApi, TIER_STYLES } from "../studioApi";
import type { HumanRequestDTO } from "./types";

function suggestSecretName(req: HumanRequestDTO): string {
  const raw = req.expected_artifact || req.title || "API_KEY";
  const cleaned = raw
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase()
    .slice(0, 48);
  return cleaned || "API_KEY";
}

/** What an agent asked for, and the form that answers it. */
export function RequestDetail({ req, onDone }: { req: HumanRequestDTO; onDone: () => void }) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [tier, setTier] = useState<"public" | "deidentified" | "restricted-phi">(
    req.privacy_tier === "deidentified" || req.privacy_tier === "restricted-phi"
      ? req.privacy_tier
      : "public"
  );
  const [note, setNote] = useState("");
  const [answerText, setAnswerText] = useState("");
  const [secretName, setSecretName] = useState(suggestSecretName(req));
  const [secretValue, setSecretValue] = useState("");
  const [dismissOpen, setDismissOpen] = useState(false);
  const dismissButtonRef = useRef<HTMLButtonElement | null>(null);
  const [dismissReason, setDismissReason] = useState("");
  const [dropActive, setDropActive] = useState(false);
  const [pendingUploadCount, setPendingUploadCount] = useState(0);

  // Local filesystem browse state for dataset_download
  const [fsOpen, setFsOpen] = useState(false);
  const [pickedLocal, setPickedLocal] = useState<{ path: string; name: string; is_dir: boolean } | null>(null);
  const [localMode, setLocalMode] = useState<"link" | "copy">("link");

  const uploadM = useMutation({
    mutationFn: async (files: File[]) => {
      setPendingUploadCount(files.length);
      const fd = new FormData();
      for (const file of files) {
        fd.append("files", file);
      }
      fd.append("privacy_tier", tier);
      fd.append("destination_dir", req.destination_hint || "");
      fd.append("note", note.trim());
      return studioApi.post(`/human-requests/${req.id}/fulfill-upload`, fd);
    },
    onSuccess: (_data, files) => {
      pushToast(`Fulfilled "${req.title}" with ${plural(files.length, "file")}`);
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
    onSettled: () => setPendingUploadCount(0),
  });

  const localM = useMutation({
    mutationFn: () => {
      if (!pickedLocal) throw new Error("Select a local file or folder first");
      return studioApi.post(`/human-requests/${req.id}/fulfill-local`, {
        local_path: pickedLocal.path,
        mode: localMode,
        privacy_tier: tier,
        name: pickedLocal.name,
        note: note.trim(),
      });
    },
    onSuccess: () => {
      pushToast(`Fulfilled "${req.title}" (${localMode === "link" ? "zero-copy link" : "managed copy"})`);
      setPickedLocal(null);
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const secretM = useMutation({
    mutationFn: () =>
      studioApi.post(`/human-requests/${req.id}/fulfill-secret`, {
        secret_name: secretName.trim(),
        secret_value: secretValue,
        description: req.title,
        note: note.trim(),
      }),
    onSuccess: () => {
      pushToast(`Saved ${secretName.trim()} encrypted to Vault & fulfilled request`);
      setSecretValue("");
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const respondM = useMutation({
    mutationFn: (payload: { status: "fulfilled" | "dismissed"; response_text: string }) =>
      studioApi.post(`/human-requests/${req.id}/respond`, payload),
    onSuccess: (_d, vars) => {
      pushToast(vars.status === "dismissed" ? "Dismissed request" : "Submitted response & fulfilled request");
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const approveAutonomyM = useMutation({
    mutationFn: () =>
      studioApi.post(`/human-requests/${req.id}/approve-autonomy`, {
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      pushToast("Agents may now pass these gates. Your decision is signed.");
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const showUpload =
    req.kind === "dataset_download" ||
    req.kind === "paper_or_pdf" ||
    req.kind === "file_upload" ||
    req.kind === "manual_action";

  return (
    <div data-testid={`human-request-card-${req.id}`} className="space-y-5 text-sm">
      {req.reason && (
        <section className="space-y-1">
          <h3 className="font-semibold text-foreground">Why the agent paused</h3>
          <p className="whitespace-pre-line text-foreground">{req.reason}</p>
        </section>
      )}

      {(req.instructions || req.target_url) && (
        <section className="space-y-1">
          <h3 className="font-semibold text-foreground">Instructions</h3>
          {req.instructions && (
            <p className="whitespace-pre-line text-foreground">{req.instructions}</p>
          )}
          {req.target_url && (
            <a
              href={req.target_url}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "mt-2")}
            >
              Open Target Portal
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </section>
      )}

      {(req.expected_artifact || req.destination_hint) && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          {req.expected_artifact && (
            <>
              <dt className="text-muted-foreground">Expected</dt>
              <dd className="break-words font-mono text-xs leading-[1.375rem] text-foreground">
                {req.expected_artifact}
              </dd>
            </>
          )}
          {req.destination_hint && (
            <>
              <dt className="text-muted-foreground">Destination</dt>
              <dd className="break-words font-mono text-xs leading-[1.375rem] text-foreground">
                {req.project_slug ? (
                  <Link
                    to={`/projects/${encodeURIComponent(req.project_slug)}/files?dir=${encodeURIComponent(req.destination_hint.replace(/^\/+|\/+$/g, ""))}`}
                    className={factLinkClass}
                  >
                    {req.destination_hint}
                  </Link>
                ) : (
                  req.destination_hint
                )}
              </dd>
            </>
          )}
        </dl>
      )}

      <section aria-label="Your answer" className="space-y-3 border-t border-border pt-5">
        {req.kind === "gate_autonomy_grant" ? (
          <div className="space-y-2.5">
            <div className="flex items-start gap-2 rounded-md border border-primary/30 bg-primary/5 p-2.5 text-xs text-foreground">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <div>
                <p className="font-medium">
                  An agent asks to pass{" "}
                  {(req.expected_artifact || "gate_1_direction..gate_4_journal").replace(
                    /gate_\d_[a-z_]+/g,
                    (key) => humanizeGate(key, true)
                  ).replace("..", " to ")}{" "}
                  without waiting for you
                </p>
                <p className="mt-0.5 text-muted-foreground">
                  Gate 5, patient data leaving the studio, retracted citations, a locked preregistration and tasks for people always need you.
                </p>
              </div>
            </div>
            <Input
              aria-label="Note for the autonomy grant"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Note (optional, kept with your decision)"
              className="bg-background text-xs"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={approveAutonomyM.isPending}
                onClick={() => approveAutonomyM.mutate()}
              >
                <Sparkles className="h-3.5 w-3.5" />
                {approveAutonomyM.isPending ? "Signing..." : "Let agents pass these gates"}
              </Button>
              {req.project_slug && (
                <Link
                  to={`/projects/${encodeURIComponent(req.project_slug)}/pipeline`}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  Review Gates First
                </Link>
              )}
            </div>
          </div>
        ) : req.kind === "credential_or_secret" ? (
          <form
            className="space-y-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (secretName.trim() && secretValue) secretM.mutate();
            }}
          >
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Lock className="h-3.5 w-3.5 text-success" aria-hidden="true" />
              <span>
                Stored encrypted in Studio&apos;s Vault. Raw secret values are never persisted in inbox logs or chat transcripts.
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Input
                aria-label="Secret name"
                value={secretName}
                onChange={(e) => setSecretName(e.target.value)}
                placeholder="SECRET_NAME"
                className="bg-background font-mono text-xs"
                required
              />
              <Input
                aria-label="Secret value"
                type="password"
                value={secretValue}
                onChange={(e) => setSecretValue(e.target.value)}
                placeholder="Paste API key / token..."
                className="bg-background font-mono text-xs"
                required
              />
            </div>
            <div>
              <Button
                type="submit"
                size="sm"
                disabled={secretM.isPending || !secretName.trim() || !secretValue}
              >
                <KeyRound className="h-3.5 w-3.5" />
                {secretM.isPending ? "Encrypting..." : "Save Encrypted to Vault & Fulfill"}
              </Button>
            </div>
          </form>
        ) : (
          <>
            {(req.kind === "dataset_download" || req.kind === "file_upload") && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted-foreground">Privacy tier:</span>
                {(["public", "deidentified", "restricted-phi"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={tier === t}
                    onClick={() => setTier(t)}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors",
                      tier === t
                        ? TIER_STYLES[t]
                        : "border-border bg-background text-muted-foreground hover:bg-muted"
                    )}
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}

            {(req.kind === "decision_or_input" || req.kind === "manual_action") && (
              <div className="space-y-2">
                <textarea
                  aria-label="Response or confirmation"
                  value={answerText}
                  onChange={(e) => setAnswerText(e.target.value)}
                  rows={3}
                  placeholder={
                    req.kind === "decision_or_input"
                      ? "Type your decision, answer, or guidance..."
                      : "Confirm completed step or add notes..."
                  }
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                />
                <div>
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
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Submit &amp; Fulfill
                  </Button>
                </div>
              </div>
            )}

            {showUpload && (
              <div className="space-y-2">
                <Input
                  aria-label="Note for the agent"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Optional note for the agent (e.g., downloaded v1.0.3 after DUA sign-off)..."
                  className="bg-background text-xs"
                />
                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  accept={req.kind === "paper_or_pdf" ? ".pdf,.xml,.txt" : undefined}
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) uploadM.mutate(files);
                    e.target.value = "";
                  }}
                />
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropActive(true);
                  }}
                  onDragLeave={(e) => {
                    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                    setDropActive(false);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDropActive(false);
                    const files = Array.from(e.dataTransfer.files);
                    if (files.length > 0) uploadM.mutate(files);
                  }}
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-dashed p-3 transition-colors",
                    dropActive
                      ? "border-primary bg-primary/8"
                      : "border-border bg-background/60"
                  )}
                >
                  <div className="text-xs text-muted-foreground">
                    {uploadM.isPending
                      ? `Uploading ${plural(pendingUploadCount, "file")}...`
                      : dropActive
                        ? "Drop files to upload & fulfill"
                        : req.kind === "paper_or_pdf"
                          ? "Drag & drop one or more PDFs here, or choose files"
                          : "Drag & drop one or more files here, or choose files"}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={uploadM.isPending}
                      onClick={() => fileRef.current?.click()}
                    >
                      <FileUp className="h-3.5 w-3.5" />
                      {uploadM.isPending
                        ? `Uploading (${pendingUploadCount})...`
                        : req.kind === "paper_or_pdf"
                          ? "Upload PDF(s)"
                          : "Upload Files"}
                    </Button>
                    {req.kind === "dataset_download" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setFsOpen(true)}
                      >
                        <FolderSearch className="h-3.5 w-3.5" />
                        Browse Workstation Files &amp; Folders
                      </Button>
                    )}
                  </div>
                </div>

                {pickedLocal && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/40 bg-primary/5 p-2.5 text-xs">
                    <div className="min-w-0">
                      Selected: <code className="font-mono text-foreground">{pickedLocal.path}</code>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="Storage mode"
                        value={localMode}
                        onChange={(e) => setLocalMode(e.target.value as "link" | "copy")}
                        className="h-7 rounded border border-input bg-background px-2 text-xs"
                      >
                        <option value="link">Link Zero-Copy</option>
                        <option value="copy">Import Managed Copy</option>
                      </select>
                      <Button
                        type="button"
                        size="sm"
                        disabled={localM.isPending}
                        onClick={() => localM.mutate()}
                      >
                        Confirm &amp; Fulfill
                      </Button>
                      <button
                        type="button"
                        onClick={() => setPickedLocal(null)}
                        className="rounded p-1 text-muted-foreground hover:text-foreground"
                        aria-label="Clear selection"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
        {!dismissOpen ? (
          <Button
            ref={dismissButtonRef}
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-2.5 text-muted-foreground"
            onClick={() => setDismissOpen(true)}
          >
            Skip / Dismiss
          </Button>
        ) : (
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <Input
              autoFocus
              aria-label="Reason for dismissing"
              value={dismissReason}
              onChange={(e) => setDismissReason(e.target.value)}
              placeholder="Optional reason (e.g., use an alternative public dataset)..."
              className="h-8 min-w-[200px] flex-1 text-xs"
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
              Confirm Dismiss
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
        <span className="text-xs text-muted-foreground">
          Or reply directly in your agent chat if faster
        </span>
      </div>

      <LocalFsBrowserModal
        open={fsOpen}
        onClose={() => setFsOpen(false)}
        title={`Select downloaded data for "${req.title}"`}
        onSelect={(entry) => {
          setPickedLocal(entry);
          setFsOpen(false);
        }}
      />
    </div>
  );
}

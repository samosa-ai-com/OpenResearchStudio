import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import {
  CheckCircle2,
  Database,
  ExternalLink,
  FileText,
  FileUp,
  FolderSearch,
  KeyRound,
  Lock,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { plural } from "@/lib/labels";
import { LocalFsBrowserModal } from "../LocalFsBrowserModal";
import { studioApi, TIER_STYLES } from "../studioApi";
import { formatRelativeTime } from "../useLiveStudioStatus";
import type { HumanRequestDTO } from "./types";

const KIND_META: Record<string, { label: string; Icon: typeof Database }> = {
  dataset_download: { label: "Dataset Download", Icon: Database },
  paper_or_pdf: { label: "Paper / PDF", Icon: FileText },
  file_upload: { label: "File Upload", Icon: FileUp },
  credential_or_secret: { label: "API Key / Secret", Icon: KeyRound },
  decision_or_input: { label: "Decision / Input", Icon: MessageSquare },
  manual_action: { label: "Manual Action", Icon: Wrench },
  gate_autonomy_grant: { label: "Autonomy Grant Request", Icon: Sparkles },
};

function priorityBadgeVariant(priority: string): "danger" | "warning" | "neutral" {
  if (priority === "blocking") return "danger";
  if (priority === "high") return "warning";
  return "neutral";
}

function suggestSecretName(req: HumanRequestDTO): string {
  const raw = req.expected_artifact || req.title || "API_KEY";
  const cleaned = raw
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase()
    .slice(0, 48);
  return cleaned || "API_KEY";
}

export function OpenRequestCard({
  req,
  highlighted,
  onMutated,
}: {
  req: HumanRequestDTO;
  highlighted: boolean;
  onMutated: () => void;
}) {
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
  const [dismissReason, setDismissReason] = useState("");
  const [dropActive, setDropActive] = useState(false);
  const [pendingUploadCount, setPendingUploadCount] = useState(0);

  // Local filesystem browse state for dataset_download
  const [fsOpen, setFsOpen] = useState(false);
  const [pickedLocal, setPickedLocal] = useState<{ path: string; name: string; is_dir: boolean } | null>(null);
  const [localMode, setLocalMode] = useState<"link" | "copy">("link");

  const meta = KIND_META[req.kind] ?? KIND_META.manual_action;
  const KindIcon = meta.Icon;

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
      onMutated();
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
      onMutated();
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
      onMutated();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const respondM = useMutation({
    mutationFn: (payload: { status: "fulfilled" | "dismissed"; response_text: string }) =>
      studioApi.post(`/human-requests/${req.id}/respond`, payload),
    onSuccess: (_d, vars) => {
      pushToast(vars.status === "dismissed" ? "Dismissed request" : "Submitted response & fulfilled request");
      onMutated();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const approveAutonomyM = useMutation({
    mutationFn: () =>
      studioApi.post(`/human-requests/${req.id}/approve-autonomy`, {
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      pushToast("Autonomy policy granted & signed with HMAC");
      onMutated();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const showUpload =
    req.kind === "dataset_download" ||
    req.kind === "paper_or_pdf" ||
    req.kind === "file_upload" ||
    req.kind === "manual_action";

  const projectTabForKind =
    req.kind === "paper_or_pdf"
      ? "literature"
      : req.kind === "gate_autonomy_grant"
        ? "pipeline"
        : req.kind === "dataset_download"
          ? "data"
          : "files";

  return (
    <Card
      id={`req-${req.id}`}
      data-testid={`human-request-card-${req.id}`}
      className={cn(
        "transition-colors",
        highlighted ? "border-warning-fill ring-2 ring-warning-fill/25" : "border-border"
      )}
    >
      <CardHeader className="space-y-2 pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Status tone={priorityBadgeVariant(req.priority)} className="capitalize">
              {req.priority}
            </Status>
            <Tag>
              <KindIcon className="h-3 w-3" aria-hidden="true" />
              {meta.label}
            </Tag>
            {req.project_slug && (
              <Link
                to={`/projects/${encodeURIComponent(req.project_slug)}/${projectTabForKind}`}
                className={cn(factLinkClass, "text-xs font-medium text-foreground")}
              >
                {req.project_name || req.project_slug}
              </Link>
            )}
            <span className="text-xs text-muted-foreground">
              by <span className="font-mono">{req.requested_by}</span> · {formatRelativeTime(req.created_at)}
            </span>
          </div>

          {req.target_url && (
            <a
              href={req.target_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-2.5 text-xs font-medium text-primary hover:bg-primary/15"
            >
              Open Target Portal
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>

        <CardTitle className="text-base">{req.title}</CardTitle>
      </CardHeader>

      <CardContent className="space-y-3.5 text-xs">
        {req.reason && (
          <div className="rounded-md border border-warning-fill/30 bg-warning-fill/10 px-3 py-2 text-warning">
            <strong className="font-semibold">Why the agent paused: </strong>
            {req.reason}
          </div>
        )}

        {req.instructions && (
          <div className="space-y-1">
            <div className="font-semibold text-foreground">Instructions</div>
            <p className="whitespace-pre-line text-muted-foreground">{req.instructions}</p>
          </div>
        )}

        {(req.expected_artifact || req.destination_hint) && (
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            {req.expected_artifact && (
              <span>
                Expected: <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">{req.expected_artifact}</code>
              </span>
            )}
            {req.destination_hint && (
              <span>
                Destination:{" "}
                {req.project_slug ? (
                  <Link
                    to={`/projects/${encodeURIComponent(req.project_slug)}/files?dir=${encodeURIComponent(req.destination_hint.replace(/^\/+|\/+$/g, ""))}`}
                    className="rounded bg-muted px-1 py-0.5 font-mono text-primary hover:underline"
                  >
                    {req.destination_hint}
                  </Link>
                ) : (
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">{req.destination_hint}</code>
                )}
              </span>
            )}
          </div>
        )}

        {/* Fulfillment UI */}
        <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3.5">
          {req.kind === "gate_autonomy_grant" ? (
            <div className="space-y-2.5">
              <div className="flex items-start gap-2 rounded-md border border-primary/30 bg-primary/5 p-2.5 text-xs text-foreground">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <div>
                  <p className="font-medium">
                    Agent is requesting pre-authorized progression across:{" "}
                    <span className="font-mono">
                      {req.expected_artifact || "gate_1_direction..gate_4_journal"}
                    </span>
                  </p>
                  <p className="mt-0.5 text-muted-foreground">
                    Gate 5 (Pre-Submission Sign-Off), PHI blocks, retracted citations, locked preregistration files, and human tasks always remain non-delegable.
                  </p>
                </div>
              </div>
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional note attached to your HMAC autonomy grant..."
                className="bg-background text-xs"
              />
              <div className="flex flex-wrap items-center justify-end gap-2">
                {req.project_slug && (
                  <Link
                    to={`/projects/${encodeURIComponent(req.project_slug)}/pipeline`}
                    className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent"
                  >
                    Review Gates First
                  </Link>
                )}
                <Button
                  type="button"
                  size="sm"
                  disabled={approveAutonomyM.isPending}
                  onClick={() => approveAutonomyM.mutate()}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {approveAutonomyM.isPending ? "Signing..." : "Approve Autonomy Policy"}
                </Button>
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
                  Stored encrypted in Studio&apos;s Vault. Raw secret values are never persisted in Action Inbox logs or chat transcripts.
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
              <div className="flex justify-end">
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
                    rows={2}
                    placeholder={
                      req.kind === "decision_or_input"
                        ? "Type your decision, answer, or guidance..."
                        : "Confirm completed step or add notes..."
                    }
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                  />
                  <div className="flex justify-end">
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
        </div>

        {/* Dismiss / Skip */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!dismissOpen ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => setDismissOpen(true)}
            >
              Skip / Dismiss
            </Button>
          ) : (
            <div className="flex flex-1 flex-wrap items-center gap-2">
              <Input
                value={dismissReason}
                onChange={(e) => setDismissReason(e.target.value)}
                placeholder="Optional reason (e.g., use an alternative public dataset)..."
                className="h-8 min-w-[200px] flex-1 text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8"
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
                className="h-8"
                onClick={() => setDismissOpen(false)}
              >
                Cancel
              </Button>
            </div>
          )}
          <span className="text-xs text-muted-foreground">
            Or reply directly in your agent chat if faster
          </span>
        </div>
      </CardContent>

      <LocalFsBrowserModal
        open={fsOpen}
        onClose={() => setFsOpen(false)}
        title={`Select downloaded data for "${req.title}"`}
        onSelect={(entry) => {
          setPickedLocal(entry);
          setFsOpen(false);
        }}
      />
    </Card>
  );
}

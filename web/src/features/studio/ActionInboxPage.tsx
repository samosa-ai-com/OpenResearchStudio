import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  FileText,
  FileUp,
  FolderSearch,
  GitBranch,
  Inbox,
  KeyRound,
  Lock,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { humanizeGate, humanizeGateStatus, humanizeStage, plural } from "@/lib/labels";
import { agentPrompts } from "./agentPrompts";
import { AutoLinkProjectFiles } from "./AutoLinkProjectFiles";
import { LocalFsBrowserModal } from "./LocalFsBrowserModal";
import { studioApi, TIER_STYLES, type ProjectSummary } from "./studioApi";
import { formatRelativeTime } from "./useLiveStudioStatus";

export interface HumanRequestDTO {
  id: string;
  project_id: string | null;
  project_slug: string | null;
  project_name: string | null;
  kind:
    | "dataset_download"
    | "paper_or_pdf"
    | "file_upload"
    | "decision_or_input"
    | "credential_or_secret"
    | "manual_action"
    | string;
  title: string;
  reason: string;
  instructions: string;
  target_url: string;
  expected_artifact: string;
  destination_hint: string;
  privacy_tier: "public" | "deidentified" | "restricted-phi" | string;
  priority: "blocking" | "high" | "normal" | "low" | string;
  status: "open" | "fulfilled" | "dismissed" | string;
  requested_by: string;
  response_text: string;
  response_artifact: string;
  response_meta: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  action_url: string;
}

export interface PivotInboxItem {
  id: string;
  project_id: string;
  project_slug: string;
  project_name: string;
  revision_type: string;
  impact_class: string;
  title: string;
  rationale: string;
  options: Array<{ label?: string; name?: string; description?: string; trade_offs?: string }>;
  created_at: string;
}

export interface TaskInboxItem {
  id: string;
  project_id: string;
  project_slug: string;
  project_name: string;
  title: string;
  description: string;
  owner: string;
  phase: string;
  category: string;
  status: string;
  updated_at: string;
}

interface InboxResponse {
  requests: HumanRequestDTO[];
  counts: {
    open: number;
    fulfilled: number;
    dismissed: number;
    blocking: number;
    pending_gates?: number;
    open_pivots?: number;
    open_human_tasks?: number;
    open_paywall?: number;
    open_templates?: number;
    blocker_comments?: number;
    unreviewed_phi?: number;
    failed_batches?: number;
    phase_drift?: number;
    dismissed_alerts?: number;
    total_actionable?: number;
  };
  pending_gates: Array<{
    gate_key: string;
    status?: string;
    title: string;
    summary: string;
    project_slug: string;
    project_name: string;
  }>;
  open_pivots?: PivotInboxItem[];
  open_human_tasks?: TaskInboxItem[];
  open_paywall_items: Array<{
    id: string;
    title: string;
    doi: string | null;
    publisher_url: string;
    project_slug: string;
    project_name: string;
  }>;
  open_template_items: Array<{
    id: string;
    journal_name: string;
    official_url: string;
    project_slug: string;
    project_name: string;
  }>;
  blocker_comments?: Array<{
    id: string;
    artifact_path: string;
    body: string;
    severity: string;
    author_role: string;
    project_slug: string;
    project_name: string;
    fingerprint?: string;
  }>;
  unreviewed_phi_datasets?: Array<{
    id: string;
    name: string;
    privacy_tier: string;
    unreviewed_high_phi_count: number;
    project_slug: string | null;
    project_name: string | null;
  }>;
  failed_batches?: Array<{
    id: string;
    batch_label: string;
    record_count: number;
    anomalies: string[];
    project_slug: string;
    project_name: string;
    fingerprint?: string;
  }>;
  phase_drift_items?: Array<{
    project_id: string;
    project_slug: string;
    project_name: string;
    recorded_phase: string;
    detected_stage: string;
    bypassed_gates: string[];
    summary: string;
    fingerprint?: string;
  }>;
  dismissed_alerts?: DismissedAlertItem[];
  total_actionable?: number;
}

export interface DismissedAlertItem {
  alert_kind: "phase_drift" | "failed_batch" | "comment_alert" | string;
  entity_id: string;
  title: string;
  summary: string;
  project_slug: string | null;
  project_name: string | null;
  acknowledged_at: string | null;
  note: string;
}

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
  const exact = (req.expected_artifact ?? "").trim();
  const refMatch = exact.match(/^\$\{secret:([A-Za-z_][A-Za-z0-9_]{0,63})\}$/);
  if (refMatch) {
    return refMatch[1];
  }
  if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(exact)) {
    return exact;
  }
  const raw = exact || req.title || "API_KEY";
  let cleaned = raw
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
  if (/^[0-9]/.test(cleaned)) {
    cleaned = `SECRET_${cleaned}`;
  }
  return cleaned.slice(0, 64) || "API_KEY";
}

function OpenRequestCard({
  req,
  highlighted,
  defaultExpanded = false,
  onMutated,
}: {
  req: HumanRequestDTO;
  highlighted: boolean;
  defaultExpanded?: boolean;
  onMutated: () => void;
}) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [expanded, setExpanded] = useState(defaultExpanded || highlighted);
  useEffect(() => {
    if (highlighted) setExpanded(true);
  }, [highlighted]);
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
      void qc.invalidateQueries({ queryKey: ["secrets"] });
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
      <CardHeader className={cn("space-y-2", expanded ? "pb-3" : "py-3")}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={expanded ? `Collapse ${req.title}` : `Expand ${req.title}`}
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {expanded ? (
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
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

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="block w-full pl-8 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
        >
          <CardTitle className="text-base">{req.title}</CardTitle>
        </button>
      </CardHeader>

      {expanded && (
      <CardContent className="space-y-3.5 text-xs">
        {req.reason && (
          <div className="rounded-md border border-warning-fill/30 bg-warning-fill/10 px-3 py-2 text-warning">
            <strong className="font-semibold">Why the agent paused: </strong>
            <AutoLinkProjectFiles slug={req.project_slug} text={req.reason} />
          </div>
        )}

        {req.instructions && (
          <div className="space-y-1">
            <div className="font-semibold text-foreground">Instructions</div>
            <p className="whitespace-pre-line text-muted-foreground">
              <AutoLinkProjectFiles slug={req.project_slug} text={req.instructions} />
            </p>
          </div>
        )}

        {(req.expected_artifact || req.destination_hint) && (
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            {req.expected_artifact && (
              <span>
                Expected:{" "}
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
                  {req.project_slug &&
                  req.kind !== "gate_autonomy_grant" &&
                  req.kind !== "credential_or_secret" ? (
                    <AutoLinkProjectFiles
                      slug={req.project_slug}
                      text={req.expected_artifact}
                    />
                  ) : (
                    req.expected_artifact
                  )}
                </code>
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
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {req.kind === "manual_action" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={respondM.isPending}
                        onClick={() =>
                          respondM.mutate({
                            status: "fulfilled",
                            response_text: answerText.trim() || "Marked done by human",
                          })
                        }
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Mark Done
                      </Button>
                    )}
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

        {/* Mark Done (upload requests) + Dismiss / Skip */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!dismissOpen ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {showUpload && req.kind !== "manual_action" && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2.5 text-xs"
                  disabled={respondM.isPending || uploadM.isPending || localM.isPending}
                  onClick={() =>
                    respondM.mutate({
                      status: "fulfilled",
                      response_text: note.trim() || "Completed externally by human",
                    })
                  }
                >
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  Mark Done
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground"
                disabled={respondM.isPending || uploadM.isPending || localM.isPending}
                onClick={() => setDismissOpen(true)}
              >
                Skip / Dismiss
              </Button>
            </div>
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
      )}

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

function PivotDecisionCard({
  pivot,
  onMutated,
}: {
  pivot: PivotInboxItem;
  onMutated: () => void;
}) {
  const firstOpt =
    pivot.options?.[0]?.label || pivot.options?.[0]?.name || "";
  const [selectedOpt, setSelectedOpt] = useState(firstOpt);

  const decideM = useMutation({
    mutationFn: (decision: "approved" | "rejected") =>
      studioApi.post(`/projects/${encodeURIComponent(pivot.project_slug)}/pivots/${pivot.id}/decide`, {
        decision,
        chosen_option: selectedOpt,
        actor: "human",
      }),
    onSuccess: (_d, decision) => {
      pushToast(`Pivot "${pivot.title}" ${decision}`);
      onMutated();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <Card className="border-warning-fill/40">
      <CardHeader className="space-y-1.5 pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <Status tone="warning" className="capitalize">
            {pivot.impact_class}
          </Status>
          <Tag>
            <GitBranch className="h-3 w-3" aria-hidden="true" />
            Study Pivot Proposal
          </Tag>
          <Link
            to={`/projects/${encodeURIComponent(pivot.project_slug)}/pipeline`}
            className={cn(factLinkClass, "text-xs font-medium text-foreground")}
          >
            {pivot.project_name}
          </Link>
          <span className="text-xs text-muted-foreground">
            {formatRelativeTime(pivot.created_at)}
          </span>
        </div>
        <CardTitle className="text-sm">{pivot.title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        {pivot.rationale && (
          <p className="text-muted-foreground">
            <AutoLinkProjectFiles slug={pivot.project_slug} text={pivot.rationale} />
          </p>
        )}
        {Array.isArray(pivot.options) && pivot.options.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-foreground">Select option:</div>
            <div className="flex flex-wrap gap-1.5">
              {pivot.options.map((opt, idx) => {
                const label = opt.label || opt.name || `Option ${idx + 1}`;
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setSelectedOpt(label)}
                    className={cn(
                      "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                      selectedOpt === label
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-background text-muted-foreground hover:bg-muted",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={decideM.isPending}
            onClick={() => decideM.mutate("rejected")}
          >
            Reject Pivot
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={decideM.isPending}
            onClick={() => decideM.mutate("approved")}
          >
            Approve &amp; Reopen Impacted Gates
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

type InboxSectionTab = "all" | "requests" | "gates" | "pivots" | "tasks" | "media" | "alerts" | "resolved";

export default function ActionInboxPage() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const highlightId = searchParams.get("id");
  const urlTab = searchParams.get("tab") as InboxSectionTab | null;
  const autoSwitchedForIdRef = useRef<string | null>(null);
  const [tab, setTab] = useState<InboxSectionTab>(urlTab && ["all", "requests", "gates", "pivots", "tasks", "media", "alerts", "resolved"].includes(urlTab) ? urlTab : "all");
  const [showEmptyTabs, setShowEmptyTabs] = useState(false);
  const [projectFilter, setProjectFilter] = useState("");

  useEffect(() => {
    if (urlTab && ["all", "requests", "gates", "pivots", "tasks", "media", "alerts", "resolved"].includes(urlTab)) {
      setTab(urlTab);
    } else if (!urlTab && !highlightId) {
      setTab("all");
    }
  }, [urlTab, highlightId]);

  const setActiveTab = (next: InboxSectionTab) => {
    setTab(next);
    const sp = new URLSearchParams(searchParams);
    if (next === "all") sp.delete("tab");
    else sp.set("tab", next);
    setSearchParams(sp, { replace: true });
  };

  const projectsQ = useQuery({
    queryKey: ["studio", "projects"],
    queryFn: () => studioApi.get<{ projects: ProjectSummary[] }>("/projects"),
  });

  const inboxQ = useQuery({
    queryKey: ["studio", "human-requests", projectFilter],
    queryFn: () =>
      studioApi.get<InboxResponse>(
        `/human-requests${projectFilter ? `?project_id=${encodeURIComponent(projectFilter)}` : ""}`
      ),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
    void qc.invalidateQueries({ queryKey: ["studio", "tasks"] });
    void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
    void qc.invalidateQueries({ queryKey: ["studio", "paywall"] });
    void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    void qc.invalidateQueries({ queryKey: ["studio", "project"] });
    void qc.invalidateQueries({ queryKey: ["studio", "comments"] });
  };

  const resolvePaywallM = useMutation({
    mutationFn: ({ slug, queueId }: { slug: string; queueId: string }) =>
      studioApi.patch(
        `/projects/${encodeURIComponent(slug)}/paywall-queue/${encodeURIComponent(queueId)}`,
        { status: "resolved" }
      ),
    onSuccess: () => {
      pushToast("Paywalled paper marked done");
      refresh();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const taskStatusM = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      studioApi.patch(`/tasks/${id}`, { status }),
    onSuccess: () => {
      pushToast("Task status updated");
      refresh();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const ackAlertM = useMutation({
    mutationFn: (payload: { alert_kind: string; entity_id: string; fingerprint?: string; note?: string }) =>
      studioApi.post("/alerts/acknowledge", payload),
    onSuccess: () => {
      pushToast("Alert acknowledged and cleared");
      refresh();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const restoreAlertM = useMutation({
    mutationFn: ({ alert_kind, entity_id }: { alert_kind: string; entity_id: string }) =>
      studioApi.del(`/alerts/acknowledge/${encodeURIComponent(alert_kind)}/${encodeURIComponent(entity_id)}`),
    onSuccess: () => {
      pushToast("Alert restored");
      refresh();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const resolveCommentM = useMutation({
    mutationFn: (commentId: string) =>
      studioApi.patch(`/comments/${encodeURIComponent(commentId)}`, { status: "resolved" }),
    onSuccess: () => {
      pushToast("Comment thread resolved");
      refresh();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const data = inboxQ.data;
  const openRequests = useMemo(
    () => (data?.requests ?? []).filter((r) => r.status === "open"),
    [data]
  );
  const resolvedRequests = useMemo(
    () => (data?.requests ?? []).filter((r) => r.status !== "open"),
    [data]
  );
  const dismissedAlerts = data?.dismissed_alerts ?? [];
  const openPivots = data?.open_pivots ?? [];
  const openHumanTasks = data?.open_human_tasks ?? [];
  const blockerComments = data?.blocker_comments ?? [];
  const unreviewedPhi = data?.unreviewed_phi_datasets ?? [];
  const failedBatches = data?.failed_batches ?? [];
  const phaseDriftItems = data?.phase_drift_items ?? [];
  const alertsCount =
    blockerComments.length + unreviewedPhi.length + failedBatches.length + phaseDriftItems.length;
  const mediaCount =
    (data?.counts.open_paywall ?? data?.open_paywall_items.length ?? 0) +
    (data?.counts.open_templates ?? data?.open_template_items.length ?? 0);
  const totalActionable =
    data?.total_actionable ??
    data?.counts.total_actionable ??
    (openRequests.length +
      (data?.pending_gates.length ?? 0) +
      openPivots.length +
      openHumanTasks.length +
      mediaCount +
      alertsCount);

  useEffect(() => {
    if (!highlightId || autoSwitchedForIdRef.current === highlightId) return;
    if (resolvedRequests.some((r) => r.id === highlightId)) {
      setTab("resolved");
      autoSwitchedForIdRef.current = highlightId;
    } else if (openRequests.some((r) => r.id === highlightId)) {
      setTab("all");
      autoSwitchedForIdRef.current = highlightId;
    }
    requestAnimationFrame(() => {
      const el = document.getElementById(`req-${highlightId}`);
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
  }, [highlightId, openRequests, resolvedRequests]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Inbox className="h-5 w-5 text-primary" aria-hidden="true" />
            <h1 className="text-2xl font-semibold tracking-tight">Action Inbox</h1>
            <InfoTooltip
              title="Human-in-the-Loop Handoff Queue"
              content="Whenever an agent hits anti-bot/CAPTCHA downloads, credentialed portals, paywalled papers, missing API keys, or research decisions, it pauses and sends the request here. Fulfill it in 1 click here or reply directly in chat."
            />
          </div>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Everything waiting on your input, upload, login-gated download, approval gate, or secret across all projects.
          </p>
        </div>

        <select
          aria-label="Filter by project"
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
          className="h-9 rounded-md border border-input bg-card px-3 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="">All projects</option>
          {(projectsQ.data?.projects ?? []).map((p) => (
            <option key={p.id} value={p.slug}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {/* Filter Tabs (empty section tabs tucked behind toggle) */}
      {(() => {
        const allTabs: Array<{ id: InboxSectionTab; label: string; count: number; alwaysShow?: boolean }> = [
          { id: "all", label: `All Actionable (${totalActionable})`, count: totalActionable, alwaysShow: true },
          { id: "requests", label: `Requests (${openRequests.length})`, count: openRequests.length },
          { id: "gates", label: `Gates (${data?.pending_gates.length ?? 0})`, count: data?.pending_gates.length ?? 0 },
          { id: "pivots", label: `Pivots (${openPivots.length})`, count: openPivots.length },
          { id: "tasks", label: `My Tasks (${openHumanTasks.length})`, count: openHumanTasks.length },
          { id: "media", label: `PDFs & Templates (${mediaCount})`, count: mediaCount },
          { id: "alerts", label: `Alerts (${alertsCount})`, count: alertsCount },
          { id: "resolved", label: `Resolved (${resolvedRequests.length + dismissedAlerts.length})`, count: resolvedRequests.length + dismissedAlerts.length, alwaysShow: true },
        ];
        const emptyCount = allTabs.filter((t) => !t.alwaysShow && t.count === 0 && tab !== t.id).length;
        const visibleTabs = showEmptyTabs
          ? allTabs
          : allTabs.filter((t) => t.alwaysShow || t.count > 0 || tab === t.id);
        return (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted p-0.5 text-xs w-fit">
              {visibleTabs.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={tab === item.id}
                  onClick={() => setActiveTab(item.id)}
                  className={cn(
                    "rounded-md px-2.5 py-1.5 font-medium transition-colors",
                    tab === item.id ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
            {emptyCount > 0 && (
              <button
                type="button"
                onClick={() => setShowEmptyTabs((v) => !v)}
                className="text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                {showEmptyTabs ? "Hide empty" : `Show empty (${emptyCount})`}
              </button>
            )}
          </div>
        );
      })()}

      {/* Main Content */}
      {inboxQ.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-36 w-full rounded-lg" />
          <Skeleton className="h-36 w-full rounded-lg" />
        </div>
      ) : inboxQ.isError ? (
        <Card className="border-destructive/40">
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
            <AlertTriangle className="h-6 w-6 text-destructive" />
            <p className="text-sm font-medium">Failed to load Action Inbox</p>
            <Button variant="outline" size="sm" onClick={() => void inboxQ.refetch()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : tab !== "resolved" ? (
        <div className="space-y-4">
          {totalActionable === 0 && tab === "all" && (
            <Card className="border-dashed">
              <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                <CheckCircle2 className="mb-2 h-8 w-8 text-success" aria-hidden="true" />
                <h2 className="text-sm font-semibold">Inbox clear — nothing waiting on you</h2>
                <p className="mt-1 max-w-md text-xs text-muted-foreground">
                  When an agent encounters anti-bot/CAPTCHA downloads, paywalled full text, missing API keys, study pivots, approval gates, or blocking tasks, they appear here.
                </p>
              </CardContent>
            </Card>
          )}

          {/* Agent Requests */}
          {(tab === "all" || tab === "requests") && (() => {
            const firstBlockingId = openRequests.find((r) => r.priority === "blocking")?.id;
            return openRequests.map((req, idx) => (
              <OpenRequestCard
                key={req.id}
                req={req}
                highlighted={highlightId === req.id}
                defaultExpanded={
                  openRequests.length === 1 ||
                  (firstBlockingId ? req.id === firstBlockingId : idx === 0)
                }
                onMutated={refresh}
              />
            ));
          })()}

          {/* Proposed Study Pivots */}
          {(tab === "all" || tab === "pivots") && openPivots.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Proposed Study Pivots ({openPivots.length})
              </h2>
              {openPivots.map((pivot) => (
                <PivotDecisionCard key={pivot.id} pivot={pivot} onMutated={refresh} />
              ))}
            </div>
          )}

          {/* Open Human / Joint / Blocked Tasks ("My Turn") */}
          {(tab === "all" || tab === "tasks") && openHumanTasks.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">My Turn — Human, Joint &amp; Blocked Tasks ({openHumanTasks.length})</CardTitle>
              </CardHeader>
              <CardContent className="divide-y divide-border text-xs">
                {openHumanTasks.map((tk) => (
                  <div key={tk.id} className="flex flex-col gap-2.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Tag className="capitalize">
                          {tk.owner}
                        </Tag>
                        {tk.status === "blocked" && (
                          <Status tone="danger">Blocked</Status>
                        )}
                        <span className="font-medium break-words text-foreground">
                          <AutoLinkProjectFiles slug={tk.project_slug} text={tk.title} />
                        </span>
                      </div>
                      <div className="break-words text-xs leading-relaxed text-muted-foreground">
                        <Link
                          to={`/projects/${encodeURIComponent(tk.project_slug)}/pipeline`}
                          className="hover:text-primary hover:underline"
                        >
                          {tk.project_name}
                        </Link>
                        {" · "}
                        <span>{humanizeStage(tk.phase)}</span>
                        {tk.description && (
                          <span className="ml-1">
                            — <AutoLinkProjectFiles slug={tk.project_slug} text={tk.description} />
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <select
                        aria-label={`Status for ${tk.title}`}
                        value={tk.status}
                        disabled={taskStatusM.isPending && taskStatusM.variables?.id === tk.id}
                        onChange={(e) => taskStatusM.mutate({ id: tk.id, status: e.target.value })}
                        className="h-8 flex-1 rounded-md border border-input bg-background px-2 text-xs sm:h-7 sm:flex-initial disabled:opacity-60"
                      >
                        <option value="pending">Pending</option>
                        <option value="in_progress">In Progress</option>
                        <option value="blocked">Blocked</option>
                        <option value="done">Done</option>
                      </select>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1 px-3 text-xs sm:h-7 sm:px-2.5"
                        aria-label={`Mark "${tk.title}" done`}
                        disabled={taskStatusM.isPending && taskStatusM.variables?.id === tk.id}
                        onClick={() => taskStatusM.mutate({ id: tk.id, status: "done" })}
                      >
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        Done
                      </Button>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* Pending / Revision-Requested / Rejected Gates */}
          {(tab === "all" || tab === "gates") && data && data.pending_gates.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Approval Gates Awaiting Action ({data.pending_gates.length})</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
                {data.pending_gates.map((g) => (
                  <Link
                    key={`${g.project_slug}-${g.gate_key}`}
                    to={`/projects/${encodeURIComponent(g.project_slug)}/pipeline?gate=${encodeURIComponent(g.gate_key)}`}
                    className="block rounded-md border border-border p-2.5 hover:bg-muted/50"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground">{humanizeGate(g.gate_key)}</span>
                      <Status tone="warning">
                        {humanizeGateStatus(g.status ?? "pending")}
                      </Status>
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{g.project_name}</div>
                    {g.summary && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{g.summary}</p>}
                  </Link>
                ))}
              </CardContent>
            </Card>
          )}

          {/* Paywalled Papers & Templates */}
          {(tab === "all" || tab === "media") &&
            data &&
            (data.open_paywall_items.length > 0 || data.open_template_items.length > 0) && (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {data.open_paywall_items.length > 0 && (
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm">
                        Paywalled Papers Queue ({data.counts.open_paywall ?? data.open_paywall_items.length})
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2 text-xs">
                      {data.open_paywall_items.slice(0, 10).map((pw) => (
                        <div
                          key={pw.id}
                          className="flex flex-col gap-2 rounded border border-border p-2.5 hover:bg-muted/30 sm:flex-row sm:items-center sm:justify-between sm:p-2"
                        >
                          <Link
                            to={`/projects/${encodeURIComponent(pw.project_slug)}/literature`}
                            className="min-w-0 flex-1"
                          >
                            <div className="break-words font-medium text-foreground hover:text-primary hover:underline sm:truncate">
                              {pw.title}
                            </div>
                            <div className="text-xs text-muted-foreground">{pw.project_name}</div>
                          </Link>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 shrink-0 gap-1 self-start px-2.5 text-xs sm:h-7 sm:self-auto"
                            aria-label={`Mark paywall item "${pw.title}" done`}
                            disabled={
                              resolvePaywallM.isPending &&
                              resolvePaywallM.variables?.queueId === pw.id
                            }
                            onClick={() =>
                              resolvePaywallM.mutate({ slug: pw.project_slug, queueId: pw.id })
                            }
                          >
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            Done
                          </Button>
                        </div>
                      ))}
                      {(data.counts.open_paywall ?? data.open_paywall_items.length) > 10 && (
                        <p className="text-xs text-muted-foreground">
                          Showing 10 of {data.counts.open_paywall ?? data.open_paywall_items.length}.
                        </p>
                      )}
                    </CardContent>
                  </Card>
                )}

                {data.open_template_items.length > 0 && (
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm">
                        Journal Templates Needed ({data.counts.open_templates ?? data.open_template_items.length})
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2 text-xs">
                      {data.open_template_items.slice(0, 10).map((tp) => (
                        <Link
                          key={tp.id}
                          to={`/projects/${encodeURIComponent(tp.project_slug)}/submission`}
                          className="block rounded border border-border p-2 hover:bg-muted/50"
                        >
                          <div className="font-medium text-foreground">{tp.journal_name}</div>
                          <div className="text-xs text-muted-foreground">{tp.project_name}</div>
                        </Link>
                      ))}
                      {(data.counts.open_templates ?? data.open_template_items.length) > 10 && (
                        <p className="text-xs text-muted-foreground">
                          Showing 10 of {data.counts.open_templates ?? data.open_template_items.length}.
                        </p>
                      )}
                    </CardContent>
                  </Card>
                )}
              </div>
            )}

          {/* Alerts: Blocker/Stale Comments, High-PHI Datasets, Failed Batches, Phase Drift */}
          {(tab === "all" || tab === "alerts") && alertsCount > 0 && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {phaseDriftItems.length > 0 && (
                <Card className="border-warning-fill/40">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Phase / Gate Drift Alerts ({phaseDriftItems.length})</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    {phaseDriftItems.map((pd) => (
                      <div
                        key={pd.project_id}
                        className="space-y-2 rounded border border-warning-fill/30 bg-warning-fill/5 p-2.5"
                      >
                        <div>
                          <Link
                            to={`/projects/${encodeURIComponent(pd.project_slug)}/pipeline`}
                            className="font-medium text-foreground hover:text-primary hover:underline"
                          >
                            {pd.project_name}
                          </Link>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            <AutoLinkProjectFiles slug={pd.project_slug} text={pd.summary} />
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Link
                            to={`/projects/${encodeURIComponent(pd.project_slug)}/pipeline`}
                            className="text-xs font-medium text-primary hover:underline"
                          >
                            Open Pipeline →
                          </Link>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 px-2.5 text-xs"
                            data-testid={`ack-drift-${pd.project_slug}`}
                            disabled={
                              ackAlertM.isPending &&
                              ackAlertM.variables?.alert_kind === "phase_drift" &&
                              ackAlertM.variables?.entity_id === pd.project_id
                            }
                            onClick={() =>
                              ackAlertM.mutate({
                                alert_kind: "phase_drift",
                                entity_id: pd.project_id,
                                fingerprint: pd.fingerprint,
                              })
                            }
                          >
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            Acknowledge
                          </Button>
                        </div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}

              {unreviewedPhi.length > 0 && (
                <Card className="border-destructive/40">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Unreviewed High-PHI Datasets ({unreviewedPhi.length})</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    {unreviewedPhi.map((ds) => (
                      <div
                        key={`${ds.id}-${ds.project_slug ?? "global"}`}
                        className="space-y-2 rounded border border-destructive/30 bg-destructive/5 p-2.5"
                      >
                        <div>
                          <div className="font-medium text-foreground">{ds.name}</div>
                          <div className="text-xs text-muted-foreground">
                            {plural(ds.unreviewed_high_phi_count, "unreviewed high-PHI finding")}
                            {ds.project_name ? ` · ${ds.project_name}` : ""}
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Confirm or redact findings in Data Organizer to clear this safety alert.
                          </p>
                        </div>
                        <div className="flex justify-end">
                          <Link
                            to={ds.project_slug ? `/projects/${encodeURIComponent(ds.project_slug)}/data` : "/data"}
                            className="inline-flex h-7 items-center rounded-md border border-destructive/40 bg-background px-2.5 text-xs font-medium text-destructive hover:bg-destructive/10"
                          >
                            Review PHI Findings →
                          </Link>
                        </div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}

              {blockerComments.length > 0 && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Blocker &amp; Stale-Anchor Comments ({blockerComments.length})</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    {blockerComments.map((cm) => (
                      <div
                        key={cm.id}
                        className="space-y-2 rounded border border-border p-2.5"
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <Link
                              to={`/projects/${encodeURIComponent(cm.project_slug)}/files?path=${encodeURIComponent(cm.artifact_path)}`}
                              className="truncate font-mono text-xs text-primary hover:underline"
                            >
                              {cm.artifact_path}
                            </Link>
                            <Status tone={cm.severity === "blocker" ? "danger" : "warning"} className="capitalize">
                              {cm.severity}
                            </Status>
                          </div>
                          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                            <AutoLinkProjectFiles slug={cm.project_slug} text={cm.body} />
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Link
                            to={`/projects/${encodeURIComponent(cm.project_slug)}/files?path=${encodeURIComponent(cm.artifact_path)}`}
                            className="text-xs font-medium text-primary hover:underline"
                          >
                            Open File →
                          </Link>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              disabled={
                                (resolveCommentM.isPending && resolveCommentM.variables === cm.id) ||
                                (ackAlertM.isPending &&
                                  ackAlertM.variables?.alert_kind === "comment_alert" &&
                                  ackAlertM.variables?.entity_id === cm.id)
                              }
                              onClick={() => resolveCommentM.mutate(cm.id)}
                            >
                              Resolve Thread
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs text-muted-foreground"
                              disabled={
                                (resolveCommentM.isPending && resolveCommentM.variables === cm.id) ||
                                (ackAlertM.isPending &&
                                  ackAlertM.variables?.alert_kind === "comment_alert" &&
                                  ackAlertM.variables?.entity_id === cm.id)
                              }
                              onClick={() =>
                                ackAlertM.mutate({
                                  alert_kind: "comment_alert",
                                  entity_id: cm.id,
                                  fingerprint: cm.fingerprint,
                                })
                              }
                            >
                              Dismiss Alert
                            </Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}

              {failedBatches.length > 0 && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Collection Batch QC Anomalies ({failedBatches.length})</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    {failedBatches.map((bq) => (
                      <div
                        key={bq.id}
                        className="space-y-2 rounded border border-border p-2.5"
                      >
                        <div>
                          <div className="font-medium text-foreground">{bq.batch_label}</div>
                          <div className="text-xs text-muted-foreground">
                            {bq.project_name} · {bq.anomalies.length} anomaly(ies)
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Link
                            to={`/projects/${encodeURIComponent(bq.project_slug)}/data`}
                            className="text-xs font-medium text-primary hover:underline"
                          >
                            Inspect in Data →
                          </Link>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 px-2.5 text-xs"
                            disabled={
                              ackAlertM.isPending &&
                              ackAlertM.variables?.alert_kind === "failed_batch" &&
                              ackAlertM.variables?.entity_id === bq.id
                            }
                            onClick={() =>
                              ackAlertM.mutate({
                                alert_kind: "failed_batch",
                                entity_id: bq.id,
                                fingerprint: bq.fingerprint,
                              })
                            }
                          >
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            Acknowledge
                          </Button>
                        </div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}
            </div>
          )}

          {tab !== "all" &&
            ((tab === "requests" && openRequests.length === 0) ||
              (tab === "gates" && (data?.pending_gates.length ?? 0) === 0) ||
              (tab === "pivots" && openPivots.length === 0) ||
              (tab === "tasks" && openHumanTasks.length === 0) ||
              (tab === "media" && mediaCount === 0) ||
              (tab === "alerts" && alertsCount === 0)) && (
              <p className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                No items in this category.
              </p>
            )}
        </div>
      ) : (
        <div className="space-y-4">
          {resolvedRequests.length === 0 && dismissedAlerts.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
              No resolved requests or dismissed alerts yet.
            </p>
          ) : (
            <>
              {dismissedAlerts.length > 0 && (
                <div className="space-y-2.5">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Dismissed Alerts ({dismissedAlerts.length})
                  </h2>
                  {dismissedAlerts.map((al) => (
                    <Card key={`${al.alert_kind}:${al.entity_id}`}>
                      <CardContent className="flex flex-wrap items-start justify-between gap-3 p-4 text-xs">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Tag className="capitalize">
                              {al.alert_kind.replace(/_/g, " ")}
                            </Tag>
                            <span className="font-semibold text-foreground">{al.title}</span>
                            {al.project_name && (
                              <span className="text-muted-foreground">· {al.project_name}</span>
                            )}
                          </div>
                          {al.summary && (
                            <p className="text-muted-foreground">
                              <AutoLinkProjectFiles slug={al.project_slug} text={al.summary} />
                            </p>
                          )}
                          {al.acknowledged_at && (
                            <p className="text-xs text-muted-foreground">
                              Acknowledged {formatRelativeTime(al.acknowledged_at)}
                              {al.note ? ` · ${al.note}` : ""}
                            </p>
                          )}
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 px-2.5 text-xs"
                          disabled={
                            restoreAlertM.isPending &&
                            restoreAlertM.variables?.alert_kind === al.alert_kind &&
                            restoreAlertM.variables?.entity_id === al.entity_id
                          }
                          onClick={() =>
                            restoreAlertM.mutate({
                              alert_kind: al.alert_kind,
                              entity_id: al.entity_id,
                            })
                          }
                        >
                          Restore Alert
                        </Button>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}

              {resolvedRequests.length > 0 && (
                <div className="space-y-2.5">
                  {dismissedAlerts.length > 0 && (
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Resolved Requests ({resolvedRequests.length})
                    </h2>
                  )}
                  {resolvedRequests.map((req) => (
                    <Card
                      key={req.id}
                      id={`req-${req.id}`}
                      className={cn(
                        highlightId === req.id && "border-warning-fill ring-2 ring-warning-fill/25"
                      )}
                    >
                      <CardContent className="flex flex-wrap items-start justify-between gap-3 p-4 text-xs">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Status
                              tone={req.status === "fulfilled" ? "success" : "neutral"}
                              className="capitalize"
                            >
                              {req.status}
                            </Status>
                            <span className="font-semibold text-foreground">{req.title}</span>
                            {req.project_name && (
                              <span className="text-muted-foreground">· {req.project_name}</span>
                            )}
                          </div>
                          {req.response_text && (
                            <p className="text-muted-foreground">
                              <AutoLinkProjectFiles slug={req.project_slug} text={req.response_text} />
                            </p>
                          )}
                          {req.response_artifact && (
                            <div className="font-mono text-xs text-foreground">
                              Artifact:{" "}
                              {req.project_slug &&
                              !req.response_artifact.startsWith("/") &&
                              !req.response_artifact.includes("://") ? (
                                <Link
                                  to={`/projects/${encodeURIComponent(req.project_slug)}/files?path=${encodeURIComponent(req.response_artifact)}`}
                                  className="text-primary hover:underline"
                                >
                                  {req.response_artifact}
                                </Link>
                              ) : (
                                req.response_artifact
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <AgentPromptButton
                            prompt={agentPrompts.resumeAfterHumanRequest({
                              id: req.id,
                              title: req.title,
                              status: req.status,
                              projectSlug: req.project_slug,
                              responseArtifact: req.response_artifact,
                              responseText: req.response_text,
                            })}
                            label="Copy Resume Prompt"
                            size="xs"
                            variant="secondary"
                          />
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

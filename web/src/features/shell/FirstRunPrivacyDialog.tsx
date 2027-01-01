import { useContext, useEffect, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Lock,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { Button } from "@/components/ui/button";
import { Status } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import {
  FALLBACK_LEGAL_CONTACT_EMAIL,
  FALLBACK_LEGAL_PUBLISHER,
  RESEARCH_RESPONSIBILITY_HIGHLIGHTS,
  type LegalBundleResponse,
} from "@/features/settings/legalTypes";
import { RichMarkdownViewer } from "@/features/studio/files/RichMarkdownViewer";
import { studioApi } from "@/features/studio/studioApi";
import { useDialog } from "@/lib/useDialog";

export interface TelemetrySchemaProp {
  name: string;
  optional: boolean;
  kind: "bool" | "count" | "words";
  allowed_values?: string[];
  min?: number;
  max?: number;
}

export interface TelemetrySchemaEvent {
  event: string;
  props: TelemetrySchemaProp[];
}

export interface TelemetryPayloadItem {
  id: string;
  name: string;
  ts: number;
  session_id: string;
  props: Record<string, unknown>;
  status: "queued" | "sent";
  sent_at: string | null;
}

export interface TelemetryStatusResponse {
  configured_in_build: boolean;
  env_disabled: boolean;
  env_disabled_reason: string | null;
  terms_accepted: boolean;
  terms_accepted_version?: number;
  terms_accepted_at?: string | null;
  telemetry_enabled: boolean;
  effective_active?: boolean;
  server_paused?: boolean;
  policy_version: number;
  schema_version: number;
  platform: string;
  device_class: string;
  registered: boolean;
  install_id_preview?: string | null;
  region?: string | null;
  last_flush_at?: string | null;
  queued_count: number;
  requested_air_tiers: string[];
  recent_payloads: TelemetryPayloadItem[];
  schema: TelemetrySchemaEvent[];
}

interface FirstRunPrivacyDialogProps {
  enabled: boolean;
}

export function FirstRunPrivacyDialog({ enabled }: FirstRunPrivacyDialogProps) {
  const queryClient = useContext(QueryClientContext);
  const [status, setStatus] = useState<TelemetryStatusResponse | null>(null);
  const [legalBundle, setLegalBundle] = useState<LegalBundleResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [termsChecked, setTermsChecked] = useState(false);
  const [shareUsage, setShareUsage] = useState(true);
  const [expandedDocId, setExpandedDocId] = useState<string | null>(null);
  const [showSchema, setShowSchema] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void studioApi
      .get<TelemetryStatusResponse>("/telemetry/status")
      .then((res) => {
        if (!cancelled) {
          setStatus(res);
          setShareUsage(Boolean(res.telemetry_enabled) && !res.env_disabled);
        }
      })
      .catch(() => {
        if (!cancelled) setStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const isVisible = Boolean(enabled && status && status.terms_accepted === false);

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    void studioApi
      .get<LegalBundleResponse>("/legal")
      .then((bundle) => {
        if (!cancelled) setLegalBundle(bundle);
      })
      .catch(() => {
        if (!cancelled) setLegalBundle(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isVisible]);

  // Terms need an explicit answer, so there is nothing for Escape to close.
  const dialogRef = useDialog({ open: isVisible, onClose: () => {}, closeOnEscape: false });

  async function handleAccept(telemetryEnabled: boolean) {
    if (!termsChecked) return;
    setSaving(true);
    try {
      const res = await studioApi.post<TelemetryStatusResponse>("/telemetry/consent", {
        terms_accepted: true,
        telemetry_enabled: telemetryEnabled,
        surface: "first_run",
      });
      setStatus(res);
      queryClient?.setQueryData(["studio", "telemetry", "status"], res);
      void queryClient?.invalidateQueries({ queryKey: ["studio", "legal"] });
      void queryClient?.invalidateQueries({ queryKey: ["studio", "preferences"] });
      void queryClient?.invalidateQueries({ queryKey: ["studio", "air-presets"] });
      pushToast(
        res.telemetry_enabled && res.configured_in_build
          ? "Terms accepted & preferences saved — thank you for helping improve OpenResearchStudio."
          : "Terms accepted & preferences saved."
      );
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : "Failed to save privacy preference.",
        "destructive"
      );
    } finally {
      setSaving(false);
    }
  }

  // Fail-safe: only display when the backend explicitly reports terms_accepted === false.
  if (!isVisible || !status) {
    return null;
  }

  const data = status;
  const effectiveChecked = data.env_disabled ? false : shareUsage;
  const policyVersion = legalBundle?.policy_version ?? data.policy_version;
  const publisher = legalBundle?.publisher ?? FALLBACK_LEGAL_PUBLISHER;
  const contactEmail = legalBundle?.contact_email ?? FALLBACK_LEGAL_CONTACT_EMAIL;
  const legalDocs = legalBundle?.documents ?? [];

  return (
    <div
      data-testid="first-run-privacy-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="first-run-privacy-title"
        className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border bg-card p-6 shadow-2xl focus:outline-none"
      >
        <div className="flex items-start gap-3 border-b border-border pb-4">
          <BrandLogo variant="idle" size={32} />
          <div className="space-y-1">
            <h2
              id="first-run-privacy-title"
              className="text-lg font-semibold tracking-tight text-foreground"
            >
              Welcome to OpenResearchStudio — Terms, Research Responsibility &amp; Privacy
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Published by <strong>{publisher}</strong> · Licensed under{" "}
              <strong>AGPL-3.0-or-later</strong>. Your projects, papers, datasets, and
              manuscripts remain strictly on your machine. Questions:{" "}
              <a
                href={`mailto:${contactEmail}`}
                className="underline underline-offset-2 hover:text-foreground"
              >
                {contactEmail}
              </a>
              .
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-4">
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-3.5">
            <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold text-foreground">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden="true" />
              <span>Before You Begin — Key Research Responsibilities</span>
            </div>
            <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-muted-foreground">
              {RESEARCH_RESPONSIBILITY_HIGHLIGHTS.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>

          {legalDocs.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-foreground">
                  Review Legal Documents (v{policyVersion})
                </span>
                <span className="text-muted-foreground">
                  Also available anytime in <strong>Settings → Legal &amp; Terms</strong>
                </span>
              </div>
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-muted/15">
                {legalDocs.map((doc) => {
                  const isOpen = expandedDocId === doc.id;
                  return (
                    <div key={doc.id}>
                      <button
                        type="button"
                        data-testid={`first-run-legal-doc-${doc.id}`}
                        aria-expanded={isOpen}
                        onClick={() => setExpandedDocId((prev) => (prev === doc.id ? null : doc.id))}
                        className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/40"
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <FileText
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-foreground">{doc.title}</div>
                            <div className="truncate text-[11px] text-muted-foreground">
                              {doc.summary}
                            </div>
                          </div>
                        </div>
                        {isOpen ? (
                          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                        ) : (
                          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                        )}
                      </button>
                      {isOpen && (
                        <div
                          data-testid={`first-run-legal-content-${doc.id}`}
                          className="max-h-56 overflow-y-auto border-t border-border bg-background px-4 py-3 text-xs"
                        >
                          <RichMarkdownViewer content={doc.content} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-border bg-muted/20 p-3.5">
            <label
              htmlFor="first-run-terms-checkbox"
              className="flex cursor-pointer items-start gap-3"
            >
              <input
                id="first-run-terms-checkbox"
                data-testid="first-run-terms-checkbox"
                type="checkbox"
                checked={termsChecked}
                onChange={(e) => setTermsChecked(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <span className="text-xs leading-relaxed text-foreground">
                I have read and agree to the <strong>Terms of Service</strong>,{" "}
                <strong>Research Integrity &amp; AI Disclaimer</strong>, and{" "}
                <strong>Privacy &amp; Data Retention Policy</strong> (v{policyVersion}), and I
                confirm that I am at least <strong>18 years old</strong> (or the age of digital
                consent in my jurisdiction) and authorized to accept on behalf of my organization if
                applicable.
              </span>
            </label>
          </div>

          <div className="rounded-xl border border-primary/30 bg-primary/[0.04] p-4">
            <label
              htmlFor="first-run-telemetry-checkbox"
              className="flex cursor-pointer items-start gap-3"
            >
              <input
                id="first-run-telemetry-checkbox"
                data-testid="first-run-telemetry-checkbox"
                type="checkbox"
                checked={effectiveChecked}
                disabled={data.env_disabled}
                onChange={(e) => setShareUsage(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              />
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-foreground">
                    Help improve OpenResearchStudio (anonymous usage &amp; crash counts)
                  </span>
                  <Status tone="success">
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    Zero research data
                  </Status>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  To make the app better for researchers — fixing crashes,
                  improving coding-harness compatibility, and learning whether
                  the community actually needs optional Zero-Data-Retention or
                  HIPAA/BAA endpoints — OpenResearchStudio shares minimal,
                  strictly closed-vocabulary usage counts.
                </p>
                <p className="flex items-start gap-1.5 text-xs font-medium text-foreground">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-healthy" aria-hidden="true" />
                  <span>
                    We never collect project names, papers, manuscripts,
                    datasets, file paths, prompts, API keys, IP addresses, or
                    PHI.
                  </span>
                </p>
                {data.env_disabled ? (
                  <p className="text-xs text-muted-foreground">
                    Disabled automatically because{" "}
                    <code className="rounded bg-muted px-1 font-mono">
                      {data.env_disabled_reason}
                    </code>{" "}
                    is set in your environment. No data will be collected or sent.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    On by default to help guide reliability and privacy-proxy
                    priorities. Uncheck this box now — or switch it off anytime
                    in <strong>Settings → Privacy</strong> — and no telemetry
                    data will be collected or sent at all.
                  </p>
                )}
                {!data.configured_in_build && (
                  <p className="text-xs text-muted-foreground">
                    Note: this source build has no telemetry endpoint configured,
                    so no network requests are sent even when enabled.
                  </p>
                )}
              </div>
            </label>
          </div>

          <div className="rounded-lg border border-border bg-muted/20">
            <button
              type="button"
              onClick={() => setShowSchema((prev) => !prev)}
              aria-expanded={showSchema}
              className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-medium text-foreground hover:bg-muted/40"
            >
              <span>See exact fields allowed (closed vocabulary v{data.schema_version})</span>
              {showSchema ? (
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              )}
            </button>
            {showSchema && (
              <div className="max-h-48 space-y-2 overflow-y-auto border-t border-border px-3.5 py-3 text-xs">
                <p className="text-muted-foreground">
                  Every event uses only booleans, bounded integers, or words
                  from a fixed list — free text and regex fields are forbidden.
                </p>
                <div className="space-y-1.5">
                  {data.schema.map((ev) => (
                    <div
                      key={ev.event}
                      className="rounded border border-border/70 bg-background px-2.5 py-1.5"
                    >
                      <span className="font-mono font-semibold text-foreground">
                        {ev.event}
                      </span>
                      <span className="ml-2 font-mono text-muted-foreground">
                        {ev.props.map((p) => p.name).join(", ")}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <span className="text-xs text-muted-foreground">
            {termsChecked
              ? "Ready to continue."
              : "Check the Terms & Disclaimer box above to continue."}
          </span>
          <Button
            type="button"
            disabled={saving || !termsChecked}
            onClick={() => void handleAccept(effectiveChecked)}
            data-testid="first-run-accept-btn"
          >
            {saving ? "Saving…" : "Accept & Continue"}
          </Button>
        </div>
      </div>
    </div>
  );
}

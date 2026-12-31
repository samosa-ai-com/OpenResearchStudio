import { useContext, useEffect, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Lock, ShieldCheck } from "lucide-react";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { Button } from "@/components/ui/button";
import { pushToast } from "@/components/ui/toast";
import { studioApi } from "@/features/studio/studioApi";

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
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<TelemetryStatusResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [shareUsage, setShareUsage] = useState(true);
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
    const container = dialogRef.current;
    if (!container) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const getFocusable = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
        )
      );

    const initial = getFocusable()[0];
    if (initial) {
      initial.focus();
    } else {
      container.focus();
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const focusable = getFocusable();
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!container.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [isVisible]);

  async function handleAccept(telemetryEnabled: boolean) {
    setSaving(true);
    try {
      const res = await studioApi.post<TelemetryStatusResponse>("/telemetry/consent", {
        terms_accepted: true,
        telemetry_enabled: telemetryEnabled,
        surface: "first_run",
      });
      setStatus(res);
      queryClient?.setQueryData(["studio", "telemetry", "status"], res);
      void queryClient?.invalidateQueries({ queryKey: ["studio", "preferences"] });
      void queryClient?.invalidateQueries({ queryKey: ["studio", "air-presets"] });
      pushToast(
        res.telemetry_enabled && res.configured_in_build
          ? "Preferences saved — thank you for helping improve OpenResearchStudio."
          : "Preferences saved."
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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-run-privacy-title"
      data-testid="first-run-privacy-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-border bg-card p-6 shadow-2xl focus:outline-none"
      >
        <div className="flex items-start gap-3 border-b border-border pb-4">
          <BrandLogo variant="idle" size={32} />
          <div className="space-y-1">
            <h2
              id="first-run-privacy-title"
              className="text-lg font-semibold tracking-tight text-foreground"
            >
              Welcome to OpenResearchStudio — Terms &amp; Privacy
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              OpenResearchStudio is local-first software licensed under AGPL-3.0.
              Your projects, papers, datasets, and manuscripts stay on your
              machine, and you remain responsible for reviewing all outputs and
              approvals.
            </p>
          </div>
        </div>

        <div className="mt-5 space-y-4">
          <div className="rounded-xl border border-primary/30 bg-primary/[0.04] p-4">
            <label
              htmlFor="first-run-telemetry-checkbox"
              className="flex cursor-pointer items-start gap-3"
            >
              <input
                id="first-run-telemetry-checkbox"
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
                  <span className="inline-flex items-center gap-1 rounded-full border border-status-healthy/40 bg-status-healthy/10 px-2 py-0.5 text-[10px] font-medium text-status-healthy">
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    Zero research data
                  </span>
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
                  <p className="text-[11px] text-muted-foreground">
                    Disabled automatically because{" "}
                    <code className="rounded bg-muted px-1 font-mono">
                      {data.env_disabled_reason}
                    </code>{" "}
                    is set in your environment. No data will be collected or sent.
                  </p>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    On by default to help guide reliability and privacy-proxy
                    priorities. Uncheck this box now — or switch it off anytime
                    in <strong>Settings → Privacy</strong> — and no telemetry
                    data will be collected or sent at all.
                  </p>
                )}
                {!data.configured_in_build && (
                  <p className="text-[11px] text-muted-foreground">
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
              <div className="max-h-48 space-y-2 overflow-y-auto border-t border-border px-3.5 py-3 text-[11px]">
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

        <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          <Button
            type="button"
            disabled={saving}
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

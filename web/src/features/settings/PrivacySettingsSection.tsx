import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { Status } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { FeedbackDialog } from "@/features/feedback";
import { studioApi } from "@/features/studio/studioApi";
import type { TelemetryStatusResponse } from "@/features/shell/FirstRunPrivacyDialog";

const COLLECTED_ITEMS = [
  "App start platform (linux, macos, or windows), runtime type, and loopback vs. LAN mode",
  "Coarse error component & category (e.g., db/migration, mcp/timeout) — zero stack traces or paths",
  "Coding-harness family (e.g., claude_code, codex, cursor, antigravity) & local vs. remote transport",
  "Selected domain pack slug, pipeline phase transitions, and Gate 1–5 decision enum",
  "Dataset privacy tier enum (public, deidentified, restricted_phi) & coarse feature counts",
  "Optional anonymous vote when you click Request ZDR or Request HIPAA/BAA Endpoint",
  "Optional quick thumbs-up / thumbs-down signal (surface enum + optional reason enum only)",
];

const NEVER_COLLECTED_ITEMS = [
  "Project names, descriptions, slugs, notes, briefs, or folder trees",
  "Paper titles, DOIs, search queries, PDFs, manuscripts, figures, or code",
  "Dataset names, file names, file paths, schemas, or any raw row content",
  "Prompts, chat messages, comments, API keys, tokens, or secrets",
  "Names, emails, hostnames, usernames, IP addresses (never logged or stored), or PHI",
];

export function PrivacySettingsSection() {
  const queryClient = useQueryClient();
  const [showSchema, setShowSchema] = useState(false);
  const [showPayloads, setShowPayloads] = useState(false);
  const [showDetailsList, setShowDetailsList] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  const statusQuery = useQuery({
    queryKey: ["studio", "telemetry", "status"],
    queryFn: () => studioApi.get<TelemetryStatusResponse>("/telemetry/status"),
  });

  const toggleMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      studioApi.post<TelemetryStatusResponse>("/telemetry/consent", {
        terms_accepted: true,
        telemetry_enabled: enabled,
        surface: "settings",
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(["studio", "telemetry", "status"], res);
      pushToast(
        res.telemetry_enabled
          ? "Anonymous usage telemetry enabled."
          : "Telemetry disabled and unsent queue cleared."
      );
    },
    onError: (err) => {
      pushToast(
        err instanceof Error ? err.message : "Failed to update telemetry preference.",
        "destructive"
      );
    },
  });

  const resetMutation = useMutation({
    mutationFn: () =>
      studioApi.post<TelemetryStatusResponse>("/telemetry/reset", {}),
    onSuccess: (res) => {
      queryClient.setQueryData(["studio", "telemetry", "status"], res);
      pushToast("Anonymous install ID and local event history cleared.");
    },
    onError: (err) => {
      pushToast(
        err instanceof Error ? err.message : "Failed to reset install ID.",
        "destructive"
      );
    },
  });

  return (
    <Card>
      <CardHeader className="pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-foreground">
              <Eye className="h-4 w-4" />
            </div>
            <div>
              <CardTitle className="text-base">
                Privacy &amp; Anonymous Usage Telemetry
              </CardTitle>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Control whether OpenResearchStudio shares minimal,
                closed-vocabulary app-usage counts to fix bugs and prioritize
                privacy-focused endpoint options. Written feedback is separate
                and sent only when you explicitly submit the Send Feedback form.
              </p>
            </div>
          </div>
          {statusQuery.data && (
            <Status
              tone={
                statusQuery.data.env_disabled
                  ? "neutral"
                  : !statusQuery.data.configured_in_build
                    ? "neutral"
                    : !statusQuery.data.telemetry_enabled
                      ? "neutral"
                      : statusQuery.data.effective_active === false
                        ? "warning"
                        : "success"
              }
            >
              {statusQuery.data.env_disabled
                ? `Disabled by ${statusQuery.data.env_disabled_reason}`
                : !statusQuery.data.configured_in_build
                  ? "Inactive in source build"
                  : !statusQuery.data.telemetry_enabled
                    ? "Turned Off"
                    : statusQuery.data.server_paused
                      ? "Paused by server"
                      : statusQuery.data.effective_active === false
                        ? "Paused"
                        : "Active"}
            </Status>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        {statusQuery.isLoading ? (
          <div className="space-y-3" aria-label="Loading privacy settings">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : statusQuery.isError ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                {statusQuery.error instanceof Error
                  ? statusQuery.error.message
                  : "Failed to load privacy status."}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void statusQuery.refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          </div>
        ) : statusQuery.data ? (
          <>
            {/* Master toggle */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-muted/20 p-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="privacy-telemetry-toggle"
                    className="text-sm font-semibold text-foreground"
                  >
                    Anonymous App Usage Telemetry
                  </label>
                  <ShieldCheck
                    className="h-4 w-4 text-status-healthy"
                    aria-hidden="true"
                  />
                </div>
                <p className="max-w-xl text-xs leading-relaxed text-muted-foreground">
                  {statusQuery.data.env_disabled
                    ? `Overridden to OFF by the ${statusQuery.data.env_disabled_reason} environment variable. Zero outbound telemetry requests are made.`
                    : !statusQuery.data.configured_in_build
                      ? "This build has no telemetry endpoint configured, so no events leave your machine regardless of this toggle."
                    : !statusQuery.data.telemetry_enabled
                      ? "Turned off — unsent queued events have been purged and no further telemetry data is collected or sent."
                      : statusQuery.data.server_paused
                        ? "Temporarily paused by the telemetry server. No new events are being queued or sent right now."
                        : statusQuery.data.effective_active === false
                          ? "Enabled in preferences, but currently paused (awaiting consent confirmation or token refresh)."
                          : "Only closed-vocabulary event counts leave your machine to help fix crashes, improve harness support, and gauge ZDR / HIPAA-BAA endpoint demand."}
                </p>
              </div>
              <input
                id="privacy-telemetry-toggle"
                data-testid="privacy-telemetry-toggle"
                type="checkbox"
                role="switch"
                aria-checked={statusQuery.data.telemetry_enabled}
                checked={statusQuery.data.telemetry_enabled}
                disabled={
                  statusQuery.data.env_disabled || toggleMutation.isPending
                }
                onChange={(e) => toggleMutation.mutate(e.target.checked)}
                className="h-5 w-5 cursor-pointer rounded border-input accent-primary disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>

            {/* Compact privacy promise + expandable collected vs never-collected list */}
            <div className="rounded-xl border border-border bg-muted/10">
              <button
                type="button"
                aria-expanded={showDetailsList}
                data-testid="toggle-privacy-details-list"
                onClick={() => setShowDetailsList((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-foreground hover:bg-muted/30"
              >
                <span>
                  View full list — what IS collected ({COLLECTED_ITEMS.length}) vs. what is NEVER collected ({NEVER_COLLECTED_ITEMS.length})
                </span>
                {showDetailsList ? (
                  <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                )}
              </button>
              {showDetailsList && (
                <div className="grid grid-cols-1 gap-3 border-t border-border p-4 md:grid-cols-2">
                  <div className="space-y-2.5 rounded-xl border border-border bg-card p-4">
                    <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                      <CheckCircle2 className="h-4 w-4 text-status-healthy" />
                      <span>What We Collect (Closed Vocabulary Only)</span>
                    </div>
                    <ul className="space-y-1.5 text-xs text-muted-foreground">
                      {COLLECTED_ITEMS.map((item) => (
                        <li key={item} className="flex gap-2 leading-relaxed">
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-success-fill/80" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-2.5 rounded-xl border border-border bg-card p-4">
                    <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                      <XCircle className="h-4 w-4 text-destructive" />
                      <span>What We NEVER Collect</span>
                    </div>
                    <ul className="space-y-1.5 text-xs text-muted-foreground">
                      {NEVER_COLLECTED_ITEMS.map((item) => (
                        <li key={item} className="flex gap-2 leading-relaxed">
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-destructive/80" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>

            {/* Install metadata & reset */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/10 px-4 py-3 text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                <span>
                  Platform:{" "}
                  <code className="font-mono text-foreground">
                    {statusQuery.data.platform}
                  </code>
                </span>
                <span>
                  Class:{" "}
                  <code className="font-mono text-foreground">
                    {statusQuery.data.device_class}
                  </code>
                </span>
                <span>
                  Install ID:{" "}
                  <code className="font-mono text-foreground">
                    {statusQuery.data.install_id_preview ?? "not registered"}
                  </code>
                </span>
                <span>
                  Queued:{" "}
                  <code className="font-mono text-foreground">
                    {statusQuery.data.queued_count}
                  </code>
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={resetMutation.isPending}
                onClick={() => resetMutation.mutate()}
                data-testid="privacy-reset-id-btn"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Anonymous Install ID
              </Button>
            </div>

            {/* Live Payload Inspector */}
            <div className="rounded-xl border border-border bg-muted/15">
              <button
                type="button"
                onClick={() => setShowPayloads((prev) => !prev)}
                aria-expanded={showPayloads}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-foreground hover:bg-muted/30"
              >
                <span>
                  Inspect Recent Payloads (Last {statusQuery.data.recent_payloads.length})
                </span>
                {showPayloads ? (
                  <ChevronDown className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                )}
              </button>
              {showPayloads && (
                <div className="border-t border-border p-4">
                  {statusQuery.data.recent_payloads.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No telemetry events recorded on this install yet.
                    </p>
                  ) : (
                    <pre
                      data-testid="privacy-recent-payloads"
                      className="max-h-72 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-xs leading-relaxed text-foreground"
                    >
                      {JSON.stringify(statusQuery.data.recent_payloads, null, 2)}
                    </pre>
                  )}
                </div>
              )}
            </div>

            {/* Allowed Schema Table */}
            <div className="rounded-xl border border-border bg-muted/15">
              <button
                type="button"
                onClick={() => setShowSchema((prev) => !prev)}
                aria-expanded={showSchema}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-foreground hover:bg-muted/30"
              >
                <span>
                  Exact Allowed Schema (schema v{statusQuery.data.schema_version},{" "}
                  {statusQuery.data.schema.length} events)
                </span>
                {showSchema ? (
                  <ChevronDown className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                )}
              </button>
              {showSchema && (
                <div className="overflow-x-auto border-t border-border p-4">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-border text-muted-foreground">
                        <th className="py-1.5 pr-4 font-medium">Event</th>
                        <th className="py-1.5 font-medium">Allowed Properties</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {statusQuery.data.schema.map((ev) => (
                        <tr key={ev.event}>
                          <td className="py-2 pr-4 align-top font-mono font-medium text-foreground">
                            {ev.event}
                          </td>
                          <td className="py-2 font-mono text-xs text-muted-foreground">
                            {ev.props
                              .map((p) =>
                                p.kind === "words"
                                  ? `${p.name} (${p.allowed_values?.join("|")})`
                                  : p.kind === "count"
                                    ? `${p.name} (int ${p.min}..${p.max})`
                                    : `${p.name} (bool)`
                              )
                              .join(" · ")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
              <span>
                Need the complete Terms of Service, Research Integrity &amp; AI Disclaimer, or
                GDPR/CCPA/DPDP rights?
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="h-8 gap-1.5 border border-transparent bg-teal-700 px-2.5 text-xs font-semibold text-white hover:bg-teal-800 hover:opacity-100 dark:bg-teal-400 dark:text-slate-950 dark:hover:bg-teal-300"
                  data-testid="privacy-send-feedback-btn"
                  onClick={() => setFeedbackOpen(true)}
                >
                  <MessageSquarePlus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Send Feedback</span>
                </Button>
                <Link
                  to="/settings?tab=legal"
                  className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-transparent px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Scale className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Open Legal &amp; Terms</span>
                </Link>
              </div>
            </div>
          </>
        ) : null}
      </CardContent>
      <FeedbackDialog
        open={feedbackOpen}
        onClose={() => setFeedbackOpen(false)}
        defaultSurface="settings"
      />
    </Card>
  );
}

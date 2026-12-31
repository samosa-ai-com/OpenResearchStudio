import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Check,
  Copy,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { copyToClipboard } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { agentPrompts } from "@/features/studio/agentPrompts";
import { studioApi, TIER_STYLES } from "@/features/studio/studioApi";

interface StudioPreferences {
  active_model_preset: string;
  preset_base_urls: Record<string, string>;
  include_non_english_skills: boolean;
  default_domain_pack: string;
}

interface AirPresetItem {
  id: string;
  label: string;
  tier: string;
  status?: "available" | "coming_soon";
  interest_tier?: "zdr" | "hipaa_baa" | "standard";
  interest_requested?: boolean;
  allowed_data_tiers: string[];
  base_url: string;
  default_base_url: string;
  active: boolean;
  notes: string;
  snippets: {
    base_url: string;
    env_export: string;
    opencode_provider: string;
  };
  agent_prompt: string;
}

interface AirPresetsResponse {
  active_preset_id: string;
  presets: AirPresetItem[];
  snippets: Record<string, string>;
  preferences: StudioPreferences;
}

type SnippetFormat = "env" | "opencode";

const TIER_LABELS: Record<string, string> = {
  byok: "BYOK",
  "local-only": "Local-Only",
  zdr: "Zero Data Retention",
  "hipaa-baa": "HIPAA / BAA",
};

export function ModelPresetsSection() {
  const queryClient = useQueryClient();

  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [snippetFormat, setSnippetFormat] = useState<SnippetFormat>("env");
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const presetsQuery = useQuery({
    queryKey: ["studio", "air-presets"],
    queryFn: () => studioApi.get<AirPresetsResponse>("/hub/air-presets"),
  });

  const presets = useMemo(
    () => presetsQuery.data?.presets ?? [],
    [presetsQuery.data?.presets]
  );

  const activePresetId = presetsQuery.data?.active_preset_id ?? "byok";

  useEffect(() => {
    if (!presets.length) return;
    if (
      !selectedPresetId ||
      !presets.some((preset) => preset.id === selectedPresetId)
    ) {
      const initial =
        presets.find((preset) => preset.id === activePresetId) ?? presets[0];
      setSelectedPresetId(initial.id);
      setBaseUrlInput(initial.base_url ?? "");
    }
  }, [presets, activePresetId, selectedPresetId]);

  const selectedPreset = useMemo(
    () => presets.find((p) => p.id === selectedPresetId) ?? null,
    [presets, selectedPresetId]
  );

  function handleSelectCard(preset: AirPresetItem) {
    setSelectedPresetId(preset.id);
    setBaseUrlInput(preset.base_url ?? "");
    setCopiedSnippet(false);
    setLastInterestNote(null);
  }

  const savePresetMutation = useMutation({
    mutationFn: (payload: {
      active_model_preset: string;
      preset_base_urls: Record<string, string>;
    }) =>
      studioApi.put<{ preferences: StudioPreferences }>(
        "/preferences",
        payload
      ),
    onSuccess: (_res, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["studio", "air-presets"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "preferences"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "air"] });
      const label =
        presets.find((p) => p.id === vars.active_model_preset)?.label ??
        vars.active_model_preset;
      pushToast(`Active model preset set to ${label}`);
    },
    onError: (err) => {
      pushToast(
        err instanceof Error ? err.message : "Failed to save model preset",
        "destructive"
      );
    },
  });

  const [lastInterestNote, setLastInterestNote] = useState<string | null>(null);

  const interestMutation = useMutation({
    mutationFn: (tier: "zdr" | "hipaa_baa" | "standard") =>
      studioApi.post<{
        tier: string;
        requested_air_tiers: string[];
        already_requested: boolean;
        telemetry_event_queued: boolean;
        telemetry_active: boolean;
      }>("/telemetry/interest", { tier }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["studio", "air-presets"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "telemetry", "status"] });
      if (res.already_requested) {
        setLastInterestNote(null);
        pushToast("Already requested.");
      } else if (res.telemetry_event_queued) {
        setLastInterestNote(null);
        pushToast("Anonymous interest recorded — thank you for the feedback.");
      } else if (!res.telemetry_active) {
        setLastInterestNote(
          "Saved locally only. Because anonymous telemetry is currently off, paused, or unconfigured in this build, no network vote was sent."
        );
        pushToast("Saved locally (telemetry inactive — no network vote sent).");
      } else {
        setLastInterestNote(null);
        pushToast("Saved locally.");
      }
    },
    onError: (err) => {
      pushToast(
        err instanceof Error ? err.message : "Failed to record endpoint interest",
        "destructive"
      );
    },
  });

  function handleSavePreset() {
    if (!selectedPreset || !presetsQuery.data) return;
    if (selectedPreset.status === "coming_soon") return;
    const existingUrls = presetsQuery.data.preferences?.preset_base_urls ?? {};
    const nextUrls: Record<string, string> = {
      ...existingUrls,
      [selectedPreset.id]: baseUrlInput.trim(),
    };
    savePresetMutation.mutate({
      active_model_preset: selectedPreset.id,
      preset_base_urls: nextUrls,
    });
  }

  const effectiveUrl = baseUrlInput.trim();
  const renderedSnippet = useMemo(() => {
    if (!selectedPreset) return "";
    if (snippetFormat === "env") {
      if (effectiveUrl) {
        return `export OPENAI_BASE_URL="${effectiveUrl}"`;
      }
      return "# Set your provider API key directly in your harness (e.g. ANTHROPIC_API_KEY / OPENAI_API_KEY)";
    }
    if (effectiveUrl) {
      return JSON.stringify({ baseURL: effectiveUrl }, null, 2);
    }
    return JSON.stringify({ mode: "byok" }, null, 2);
  }, [selectedPreset, snippetFormat, effectiveUrl]);

  async function handleCopySnippet() {
    const res = await copyToClipboard(renderedSnippet, {
      label: "Model preset snippet",
    });
    if (res.ok) {
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 2000);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-foreground">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <CardTitle className="text-base">
                  Model Endpoints &amp; AIR Presets
                </CardTitle>
                <InfoTooltip
                  title="Zero Lock-In Model Routing"
                  content="Choose where your AI coding harness sends prompts. Use your own API keys, local Ollama/vLLM for restricted-PHI clinical work, or optional Samosa AI AIR zero-data-retention / HIPAA-BAA endpoints."
                  side="top"
                />
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Select a preset to configure its base URL, review allowed data
                privacy tiers, and copy harness configuration snippets.
              </p>
            </div>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        {presetsQuery.isLoading ? (
          <div className="space-y-3" aria-label="Loading model presets">
            <div className="grid gap-3 md:grid-cols-2">
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
            </div>
            <Skeleton className="h-44 w-full" />
          </div>
        ) : presetsQuery.isError ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                {presetsQuery.error instanceof Error
                  ? presetsQuery.error.message
                  : "Failed to load model endpoint presets."}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void presetsQuery.refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          </div>
        ) : (
          <>
            {/* 4 Clickable Preset Cards */}
            <div
              role="radiogroup"
              aria-label="Model endpoint presets"
              className="grid gap-3 md:grid-cols-2"
            >
              {presets.map((preset) => {
                const isComingSoon = preset.status === "coming_soon";
                const isActive =
                  !isComingSoon && (preset.active || preset.id === activePresetId);
                const isSelected = preset.id === selectedPreset?.id;
                const isEditing = isSelected && !isActive && !isComingSoon;

                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    data-testid={`preset-card-${preset.id}`}
                    onClick={() => handleSelectCard(preset)}
                    className={cn(
                      "flex h-full flex-col justify-between gap-3 rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isActive
                        ? "border-primary bg-primary/[0.04] ring-1 ring-primary/40"
                        : isEditing
                          ? "border-dashed border-primary/60 bg-primary/[0.04] ring-1 ring-primary/30"
                          : isComingSoon
                            ? "border-dashed border-border bg-muted/20 hover:bg-muted/35"
                            : "border-border bg-card hover:bg-accent/25"
                    )}
                  >
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <span className="text-sm font-semibold text-foreground">
                          {preset.label}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {isComingSoon && (
                            <Badge variant="secondary" className="text-[10px]">
                              Coming Soon
                            </Badge>
                          )}
                          {isActive && (
                            <Badge variant="healthy" className="text-[10px]">
                              Active
                            </Badge>
                          )}
                          {isEditing && (
                            <Badge
                              variant="outline"
                              className="border-primary/50 bg-primary/10 text-[10px] text-primary"
                            >
                              Editing
                            </Badge>
                          )}
                          <Badge variant="outline" className="text-[10px]">
                            {TIER_LABELS[preset.tier] ?? preset.tier}
                          </Badge>
                        </div>
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {preset.notes}
                      </p>
                    </div>

                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {preset.allowed_data_tiers.map((tier) => (
                          <span
                            key={tier}
                            className={cn(
                              "inline-flex rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium",
                              TIER_STYLES[tier] ??
                                "border-border bg-muted text-muted-foreground"
                            )}
                          >
                            {tier}
                          </span>
                        ))}
                      </div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {isComingSoon
                          ? preset.interest_requested
                            ? "Requested ✓"
                            : "Not yet available — request early access"
                          : preset.base_url || "Harness provider default"}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Inline Preset Configuration / Coming Soon Panel */}
            {selectedPreset && selectedPreset.status === "coming_soon" ? (
              <div
                data-testid="preset-coming-soon-panel"
                className="space-y-4 rounded-xl border border-dashed border-border bg-muted/20 p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {selectedPreset.label}
                      </h3>
                      <Badge variant="secondary" className="text-[10px]">
                        Coming Soon
                      </Badge>
                    </div>
                    <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
                      {selectedPreset.notes}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      No email, project details, or free text are collected —
                      clicking only increments an anonymous count for this tier
                      when telemetry is active in{" "}
                      <Link
                        to="/settings?tab=privacy"
                        className="font-medium text-primary hover:underline"
                      >
                        Settings → Privacy
                      </Link>
                      .
                    </p>
                  </div>

                  {selectedPreset.interest_tier && (
                    <Button
                      type="button"
                      size="sm"
                      variant={
                        selectedPreset.interest_requested ? "outline" : "default"
                      }
                      disabled={
                        Boolean(selectedPreset.interest_requested) ||
                        interestMutation.isPending
                      }
                      data-testid={`request-interest-${selectedPreset.interest_tier}`}
                      onClick={() =>
                        selectedPreset.interest_tier &&
                        interestMutation.mutate(selectedPreset.interest_tier)
                      }
                    >
                      {selectedPreset.interest_requested ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-status-healthy" />
                          Requested
                        </>
                      ) : selectedPreset.interest_tier === "hipaa_baa" ? (
                        "Request HIPAA/BAA Endpoint"
                      ) : (
                        "Request ZDR Endpoint"
                      )}
                    </Button>
                  )}
                </div>

                {lastInterestNote && (
                  <p className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
                    {lastInterestNote}{" "}
                    <Link
                      to="/settings?tab=privacy"
                      className="font-medium text-primary hover:underline"
                    >
                      Open Privacy settings
                    </Link>
                  </p>
                )}
              </div>
            ) : selectedPreset ? (
              <div
                data-testid="preset-config-panel"
                className="space-y-4 rounded-xl border border-border bg-muted/20 p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {selectedPreset.label}
                      </h3>
                      {selectedPreset.id === activePresetId ? (
                        <Badge variant="healthy" className="text-[10px]">
                          Active Preset
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="border-primary/50 bg-primary/10 text-[10px] text-primary"
                        >
                          Editing
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <span className="text-xs text-muted-foreground">
                        Allowed data tiers:
                      </span>
                      {selectedPreset.allowed_data_tiers.map((tier) => (
                        <span
                          key={tier}
                          className={cn(
                            "inline-flex rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium",
                            TIER_STYLES[tier] ??
                              "border-border bg-muted text-muted-foreground"
                          )}
                        >
                          {tier}
                        </span>
                      ))}
                      <InfoTooltip
                        title="HIPAA & PHI Data Tier Rules"
                        content={
                          <div className="space-y-1">
                            <div>
                              <strong className="text-popover-foreground">
                                public:
                              </strong>{" "}
                              Safe for any cloud or local model.
                            </div>
                            <div>
                              <strong className="text-popover-foreground">
                                deidentified:
                              </strong>{" "}
                              Allowed on local or zero-data-retention (ZDR)
                              endpoints.
                            </div>
                            <div>
                              <strong className="text-popover-foreground">
                                restricted-phi:
                              </strong>{" "}
                              Only allowed on local-only workstations or
                              verified executed HIPAA/BAA endpoints. Never send
                              PHI to standard cloud APIs.
                            </div>
                          </div>
                        }
                        side="top"
                      />
                    </div>
                  </div>

                  <AgentPromptButton
                    prompt={agentPrompts.configureModelPreset(
                      selectedPreset.label,
                      selectedPreset.tier,
                      effectiveUrl || "(provider default)"
                    )}
                    label="Ask Agent to Configure"
                    testId="ask-agent-configure-preset"
                  />
                </div>

                {/* Base URL Editor */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="model-preset-base-url"
                      className="text-xs font-medium text-muted-foreground"
                    >
                      Endpoint Base URL
                    </label>
                    {selectedPreset.default_base_url &&
                      baseUrlInput !== selectedPreset.default_base_url && (
                        <button
                          type="button"
                          onClick={() =>
                            setBaseUrlInput(selectedPreset.default_base_url)
                          }
                          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Reset to default
                        </button>
                      )}
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <input
                      id="model-preset-base-url"
                      type="text"
                      value={baseUrlInput}
                      onChange={(e) => setBaseUrlInput(e.target.value)}
                      placeholder={
                        selectedPreset.default_base_url ||
                        "Leave blank for direct provider key (e.g. Anthropic / OpenAI)"
                      }
                      className="h-9 flex-1 rounded-md border border-input bg-background px-3 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={savePresetMutation.isPending}
                      onClick={handleSavePreset}
                      className="h-9 shrink-0"
                    >
                      {savePresetMutation.isPending
                        ? "Saving…"
                        : "Save & Set Active Preset"}
                    </Button>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Saved per preset in Studio preferences. API keys remain in
                    your harness environment or the Secrets Vault — never stored
                    here.
                  </p>
                </div>

                {/* Copyable Harness Env / Config Snippet */}
                <div className="space-y-2 border-t border-border pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div
                      role="group"
                      aria-label="Snippet format"
                      className="inline-flex rounded-md border border-border bg-background p-0.5 text-xs"
                    >
                      <button
                        type="button"
                        aria-pressed={snippetFormat === "env"}
                        onClick={() => setSnippetFormat("env")}
                        className={cn(
                          "rounded px-2.5 py-1 font-medium transition-colors",
                          snippetFormat === "env"
                            ? "bg-muted text-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        Shell Env Export
                      </button>
                      <button
                        type="button"
                        aria-pressed={snippetFormat === "opencode"}
                        onClick={() => setSnippetFormat("opencode")}
                        className={cn(
                          "rounded px-2.5 py-1 font-medium transition-colors",
                          snippetFormat === "opencode"
                            ? "bg-muted text-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        OpenCode Provider JSON
                      </button>
                    </div>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleCopySnippet()}
                      className="h-7 gap-1.5 text-xs"
                    >
                      {copiedSnippet ? (
                        <>
                          <Check className="h-3 w-3 text-status-healthy" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Copy Snippet
                        </>
                      )}
                    </Button>
                  </div>

                  <pre className="overflow-x-auto rounded-lg border border-border bg-background p-3 font-mono text-xs text-foreground">
                    {renderedSnippet}
                  </pre>
                </div>
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}

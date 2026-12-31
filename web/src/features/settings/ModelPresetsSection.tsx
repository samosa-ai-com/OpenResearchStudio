import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag, factLinkClass } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { agentPrompts } from "@/features/studio/agentPrompts";
import { Field } from "@/features/studio/pipeline/Field";
import { studioApi } from "@/features/studio/studioApi";
import { Choices } from "./Choices";
import {
  MODEL_DESCRIPTIONS,
  MODEL_DISPLAY_NAMES,
  PLANNED_MODEL_NAMES,
  dataTierSentence,
  formatErrorMessage,
  type ChoiceOption,
  type InterestResponse,
  type ModelPresetsResponse,
  type SnippetFormat,
} from "./utils";

export function ModelPresetsSection() {
  const queryClient = useQueryClient();

  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [snippetFormat, setSnippetFormat] = useState<SnippetFormat>("env");
  const [saveError, setSaveError] = useState<string | null>(null);

  const presetsQuery = useQuery({
    queryKey: ["studio", "air-presets"],
    queryFn: () => studioApi.get<ModelPresetsResponse>("/hub/air-presets"),
  });

  const data = presetsQuery.data;
  const allPresets = data?.presets ?? [];
  const savedPresetId =
    data?.active_preset_id ?? data?.preferences?.active_model_preset ?? "";

  useEffect(() => {
    if (!data || selectedPresetId !== null) return;
    const available = data.presets.filter((item) => item.status !== "coming_soon");
    const initial =
      available.find((item) => item.id === savedPresetId) ?? available[0];
    if (!initial) return;
    setSelectedPresetId(initial.id);
    setBaseUrlInput(initial.base_url ?? "");
  }, [data, selectedPresetId, savedPresetId]);

  const saveMutation = useMutation({
    mutationFn: (payload: {
      active_model_preset: string;
      preset_base_urls: Record<string, string>;
    }) =>
      studioApi.put<{ preferences: ModelPresetsResponse["preferences"] }>(
        "/preferences",
        payload
      ),
    onSuccess: () => {
      setSaveError(null);
      void queryClient.invalidateQueries({ queryKey: ["studio", "air-presets"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "preferences"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "air"] });
      pushToast("Saved");
    },
    onError: (err) => {
      setSaveError(formatErrorMessage(err, "Could not save the model setting."));
    },
  });

  const interestMutation = useMutation({
    mutationFn: (tier: "zdr" | "hipaa_baa" | "standard") =>
      studioApi.post<InterestResponse>("/telemetry/interest", { tier }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["studio", "air-presets"] });
      void queryClient.invalidateQueries({
        queryKey: ["studio", "telemetry", "status"],
      });
      if (res.telemetry_event_queued) {
        pushToast("Counted. Thank you.");
      } else if (!res.telemetry_active) {
        pushToast("Noted on this computer only, because usage data is not shared.");
      } else {
        pushToast("Noted on this computer.");
      }
    },
    onError: (err) => {
      pushToast(
        formatErrorMessage(err, "Could not note your interest."),
        "destructive"
      );
    },
  });

  if (presetsQuery.isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-5 w-96 max-w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-10 w-64 max-w-full" />
      </div>
    );
  }

  if (presetsQuery.isError) {
    return (
      <LoadError
        what="the model settings"
        error={presetsQuery.error}
        onRetry={() => void presetsQuery.refetch()}
      />
    );
  }

  if (!data) return null;

  const availablePresets = allPresets.filter((item) => item.status !== "coming_soon");
  const plannedPresets = allPresets.filter((item) => item.status === "coming_soon");
  const selectedPreset =
    availablePresets.find((item) => item.id === selectedPresetId) ?? null;

  if (!selectedPreset) {
    return <Skeleton className="h-32 w-full" />;
  }

  const choices: ChoiceOption[] = availablePresets.map((item) => ({
    value: item.id,
    name: MODEL_DISPLAY_NAMES[item.id] ?? item.label,
    note: MODEL_DESCRIPTIONS[item.id] ?? item.notes,
  }));

  const savedUrl =
    data.preferences?.preset_base_urls?.[selectedPreset.id] ??
    selectedPreset.base_url ??
    "";
  const isDirty =
    selectedPreset.id !== savedPresetId ||
    baseUrlInput.trim() !== savedUrl.trim();

  const effectiveUrl = baseUrlInput.trim();
  const snippet =
    snippetFormat === "env"
      ? `export OPENAI_BASE_URL="${effectiveUrl}"`
      : JSON.stringify({ baseURL: effectiveUrl }, null, 2);

  const handleSelect = (nextId: string) => {
    const next = availablePresets.find((item) => item.id === nextId);
    if (!next) return;
    setSelectedPresetId(next.id);
    setBaseUrlInput(next.base_url ?? "");
    setSaveError(null);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isDirty || saveMutation.isPending) return;
    const existingUrls = data.preferences?.preset_base_urls ?? {};
    saveMutation.mutate({
      active_model_preset: selectedPreset.id,
      preset_base_urls: {
        ...existingUrls,
        [selectedPreset.id]: baseUrlInput.trim(),
      },
    });
  };

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        Your agent talks to the model, not the studio. Note here which one it
        uses.
      </p>

      <form onSubmit={handleSave} className="space-y-4">
        <Choices
          legend="Which model does your agent use?"
          options={choices}
          value={selectedPreset.id}
          onChange={handleSelect}
        />

        <p className="text-sm">
          {dataTierSentence(selectedPreset.allowed_data_tiers ?? [])}
        </p>

        <div className="space-y-2">
          {selectedPreset.default_base_url ? (
            <>
              <Field label="Address" className="max-w-xl">
                <Input
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  className="font-mono"
                />
              </Field>
              {baseUrlInput.trim() !== selectedPreset.default_base_url && (
                <TextButton
                  onClick={() => setBaseUrlInput(selectedPreset.default_base_url)}
                >
                  Use the usual address
                </TextButton>
              )}
            </>
          ) : (
            <Fold
              key={selectedPreset.id}
              title="Use another address"
              open={Boolean(selectedPreset.base_url)}
            >
              <Field label="Address" className="max-w-xl">
                <Input
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  className="font-mono"
                />
              </Field>
            </Fold>
          )}
        </div>

        {saveError && (
          <p role="alert" className="text-sm text-danger">
            {saveError}
          </p>
        )}

        <Button type="submit" size="sm" disabled={!isDirty || saveMutation.isPending}>
          Save
        </Button>
      </form>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">For your agent</h2>
        {effectiveUrl ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Snippet format"
                className="inline-flex gap-1"
              >
                <Button
                  type="button"
                  size="sm"
                  variant={snippetFormat === "env" ? "secondary" : "ghost"}
                  aria-pressed={snippetFormat === "env"}
                  onClick={() => setSnippetFormat("env")}
                >
                  Shell
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={snippetFormat === "opencode" ? "secondary" : "ghost"}
                  aria-pressed={snippetFormat === "opencode"}
                  onClick={() => setSnippetFormat("opencode")}
                >
                  OpenCode
                </Button>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  void copyToClipboard(snippet, { label: "the model address" })
                }
              >
                Copy
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-md border border-border p-3 font-mono text-xs">
              {snippet}
            </pre>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            Nothing to set here. Put the key in your agent.
          </p>
        )}
        <div>
          <AgentPromptButton
            prompt={agentPrompts.configureModelPreset(
              selectedPreset.label,
              selectedPreset.tier,
              effectiveUrl || "(provider default)"
            )}
            label="Ask your agent to set it up"
            testId="ask-agent-configure-preset"
          />
        </div>
      </section>

      {plannedPresets.length > 0 && (
        <Fold title="Planned" hint="Samosa AI endpoints">
          <div className="space-y-3">
            <ul className="divide-y divide-border">
              {plannedPresets.map((item) => {
                const name = PLANNED_MODEL_NAMES[item.id] ?? item.label;
                return (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm font-medium">{name}</p>
                      <p className="text-sm text-muted-foreground">
                        {dataTierSentence(item.allowed_data_tiers ?? [])}
                      </p>
                    </div>
                    {item.interest_requested ? (
                      <Tag>You asked for this</Tag>
                    ) : (
                      item.interest_tier && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={interestMutation.isPending}
                          onClick={() => interestMutation.mutate(item.interest_tier!)}
                        >
                          I want this
                        </Button>
                      )
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="text-sm text-muted-foreground">
              Pressing it adds one to an anonymous count, if you share usage
              data.{" "}
              <Link to="/settings?tab=privacy" className={factLinkClass}>
                Privacy
              </Link>
            </p>
          </div>
        </Fold>
      )}
    </div>
  );
}

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { Status } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { agentPrompts } from "@/features/studio/agentPrompts";
import {
  DEFAULT_ENABLED_FIELD_IDS,
  DomainPacksPicker,
} from "@/features/studio/DomainPacksPicker";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import { studioApi, type DomainPackInfo } from "@/features/studio/studioApi";
import {
  DOMAIN_PACK_FALLBACK_OPTIONS,
  formatErrorMessage,
  type StudioPreferences,
} from "./utils";

export function StudioPreferencesSection() {
  const queryClient = useQueryClient();

  const [includeNonEnglish, setIncludeNonEnglish] = useState(false);
  const [domainPack, setDomainPack] = useState("biomedical-engineering");
  const [enabledDomainPacks, setEnabledDomainPacks] = useState<string[]>([
    ...DEFAULT_ENABLED_FIELD_IDS,
  ]);
  const [allowRemoteJobExec, setAllowRemoteJobExec] = useState(false);
  const [allowedDataRootsText, setAllowedDataRootsText] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);

  const prefsQuery = useQuery({
    queryKey: ["studio", "preferences"],
    queryFn: () =>
      studioApi.get<{ preferences: StudioPreferences }>("/preferences"),
  });

  const domainPacksQuery = useQuery({
    queryKey: ["studio", "domain-packs"],
    queryFn: () =>
      studioApi.get<{
        domain_packs: DomainPackInfo[];
        enabled_domain_packs?: string[];
      }>("/domain-packs"),
  });

  useEffect(() => {
    const prefs = prefsQuery.data?.preferences;
    if (!prefs) return;
    setIncludeNonEnglish(Boolean(prefs.include_non_english_skills));
    setDomainPack(prefs.default_domain_pack || "biomedical-engineering");
    if (Array.isArray(prefs.enabled_domain_packs)) {
      setEnabledDomainPacks(prefs.enabled_domain_packs);
    }
    setAllowRemoteJobExec(Boolean(prefs.allow_remote_job_exec));
    setAllowedDataRootsText((prefs.allowed_data_roots ?? []).join("\n"));
  }, [prefsQuery.data?.preferences]);

  const saveMutation = useMutation({
    mutationFn: (payload: {
      include_non_english_skills: boolean;
      default_domain_pack: string;
      enabled_domain_packs: string[];
      fields_onboarding_completed: boolean;
      allow_remote_job_exec: boolean;
      allowed_data_roots: string[];
    }) =>
      studioApi.put<{ preferences: StudioPreferences }>(
        "/preferences",
        payload
      ),
    onSuccess: (res) => {
      setSaveError(null);
      queryClient.setQueryData(["studio", "preferences"], res);
      void queryClient.invalidateQueries({ queryKey: ["studio", "domain-packs"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "skills"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "journals"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "air-presets"] });
      pushToast("Saved");
    },
    onError: (err) => {
      setSaveError(formatErrorMessage(err, "Could not save the defaults."));
    },
  });

  if (prefsQuery.isLoading || domainPacksQuery.isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-9 w-64 max-w-full" />
      </div>
    );
  }

  if (prefsQuery.isError) {
    return (
      <LoadError
        what="your defaults"
        error={prefsQuery.error}
        onRetry={() => void prefsQuery.refetch()}
      />
    );
  }

  if (domainPacksQuery.isError) {
    return (
      <LoadError
        what="your research fields"
        error={domainPacksQuery.error}
        onRetry={() => void domainPacksQuery.refetch()}
      />
    );
  }

  const allPacks = domainPacksQuery.data?.domain_packs ?? [];
  const enabledSet = new Set(enabledDomainPacks);
  const domainPackOptions =
    allPacks.length > 0
      ? [
          ...allPacks
            .filter((dp) => enabledSet.has(dp.id) || dp.id === domainPack)
            .map((dp) => ({
              value: dp.id,
              label: dp.label,
            })),
          { value: "general", label: "General Research" },
        ]
      : DOMAIN_PACK_FALLBACK_OPTIONS;
  const hasCustomDomainPack =
    domainPack && !domainPackOptions.some((o) => o.value === domainPack);

  const savedPrefs = prefsQuery.data?.preferences;
  const parsedRoots = allowedDataRootsText
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const savedRoots = savedPrefs?.allowed_data_roots ?? [];
  const savedEnabled = savedPrefs?.enabled_domain_packs ?? [
    ...DEFAULT_ENABLED_FIELD_IDS,
  ];
  const isDirty = savedPrefs
    ? includeNonEnglish !== Boolean(savedPrefs.include_non_english_skills) ||
      domainPack !== (savedPrefs.default_domain_pack || "biomedical-engineering") ||
      [...enabledDomainPacks].sort().join(",") !==
        [...savedEnabled].sort().join(",") ||
      allowRemoteJobExec !== Boolean(savedPrefs.allow_remote_job_exec) ||
      parsedRoots.join("\n") !== savedRoots.join("\n")
    : false;

  const canAddData = parsedRoots.length > 0;
  const agentsHint =
    allowRemoteJobExec && canAddData
      ? "may run scripts and may add data"
      : allowRemoteJobExec
        ? "may run scripts"
        : canAddData
          ? "may add data"
          : "may not run anything here";

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isDirty || saveMutation.isPending) return;
    saveMutation.mutate({
      include_non_english_skills: includeNonEnglish,
      default_domain_pack: domainPack,
      enabled_domain_packs: enabledDomainPacks,
      fields_onboarding_completed: true,
      allow_remote_job_exec: allowRemoteJobExec,
      allowed_data_roots: parsedRoots,
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <section className="space-y-2">
        <h2 className="text-sm font-medium">Research fields</h2>
        <p className="text-sm text-muted-foreground">
          Their skills, journals and checklists are switched on.
        </p>
        <DomainPacksPicker
          packs={allPacks}
          selected={enabledDomainPacks}
          onChange={setEnabledDomainPacks}
          disabled={saveMutation.isPending}
        />
      </section>

      <div className="space-y-1">
        <Field label="Field for new projects" className="max-w-sm">
          <select
            id="default-domain-pack"
            value={domainPack}
            onChange={(e) => setDomainPack(e.target.value)}
            disabled={saveMutation.isPending}
            className={selectClass}
          >
            {domainPackOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
            {hasCustomDomainPack && (
              <option value={domainPack}>{domainPack}</option>
            )}
          </select>
        </Field>
      </div>

      <label className="flex w-fit items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={includeNonEnglish}
          disabled={saveMutation.isPending}
          onChange={(e) => setIncludeNonEnglish(e.target.checked)}
          className="h-4 w-4 accent-primary"
        />
        Show skills in other languages
      </label>

      <Fold title="Agents on other computers" hint={agentsHint}>
        <div className="space-y-4">
          <div className="space-y-1">
            <label className="flex w-fit items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={allowRemoteJobExec}
                aria-describedby="agents-scripts-note"
                onChange={(e) => setAllowRemoteJobExec(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              They may run a project's scripts here
            </label>
            <p
              id="agents-scripts-note"
              className="pl-6 text-sm text-muted-foreground"
            >
              Only scripts and tests inside the project's folder.
            </p>
          </div>
          <div className="space-y-1">
            <Field label="Folders they may add data from" className="max-w-xl">
              <textarea
                rows={3}
                aria-describedby="agents-roots-note"
                value={allowedDataRootsText}
                onChange={(e) => setAllowedDataRootsText(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </Field>
            <p id="agents-roots-note" className="text-sm text-muted-foreground">
              One full path per line. Empty means none.
            </p>
          </div>
        </div>
      </Fold>

      {saveError && (
        <p role="alert" className="text-sm text-danger">
          {saveError}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          size="sm"
          disabled={saveMutation.isPending || !isDirty}
        >
          Save
        </Button>
        {isDirty && <Status tone="warning">Not saved yet</Status>}
        <AgentPromptButton
          prompt={agentPrompts.configureStudioDefaults()}
          label="Ask your agent to set it up"
          testId="ask-agent-studio-defaults"
        />
      </div>
    </form>
  );
}

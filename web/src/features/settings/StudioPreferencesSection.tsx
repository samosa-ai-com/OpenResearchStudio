import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, RefreshCw, SlidersHorizontal } from "lucide-react";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { agentPrompts } from "@/features/studio/agentPrompts";
import {
  DEFAULT_ENABLED_FIELD_IDS,
  DomainPacksPicker,
} from "@/features/studio/DomainPacksPicker";
import { studioApi, type DomainPackInfo } from "@/features/studio/studioApi";

interface StudioPreferences {
  active_model_preset: string;
  preset_base_urls: Record<string, string>;
  include_non_english_skills: boolean;
  default_domain_pack: string;
  enabled_domain_packs?: string[];
  fields_onboarding_completed?: boolean;
  allow_remote_job_exec?: boolean;
  allowed_data_roots?: string[];
}

const DOMAIN_PACK_FALLBACK_OPTIONS = [
  { value: "biomedical-engineering", label: "Biomedical Engineering & Clinical AI" },
  { value: "mathematics", label: "Mathematics & Computational Theory" },
  { value: "computer-science-ai", label: "Computer Science & AI/ML" },
  { value: "physics-and-engineering", label: "Physics & Applied Engineering" },
  { value: "general", label: "General Research" },
];

export function StudioPreferencesSection() {
  const queryClient = useQueryClient();

  const [includeNonEnglish, setIncludeNonEnglish] = useState(false);
  const [domainPack, setDomainPack] = useState("biomedical-engineering");
  const [enabledDomainPacks, setEnabledDomainPacks] = useState<string[]>([
    ...DEFAULT_ENABLED_FIELD_IDS,
  ]);
  const [allowRemoteJobExec, setAllowRemoteJobExec] = useState(false);
  const [allowedDataRootsText, setAllowedDataRootsText] = useState("");
  const [savedAt, setSavedAt] = useState<string | null>(null);

  const prefsQuery = useQuery({
    queryKey: ["studio", "preferences"],
    queryFn: () =>
      studioApi.get<{ preferences: StudioPreferences }>("/preferences"),
  });

  const domainPacksQuery = useQuery({
    queryKey: ["studio", "domain-packs"],
    queryFn: () =>
      studioApi.get<{ domain_packs: DomainPackInfo[]; enabled_domain_packs?: string[] }>(
        "/domain-packs"
      ),
  });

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
      queryClient.setQueryData(["studio", "preferences"], res);
      void queryClient.invalidateQueries({ queryKey: ["studio", "domain-packs"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "skills"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "journals"] });
      void queryClient.invalidateQueries({ queryKey: ["studio", "air-presets"] });
      setSavedAt(new Date().toLocaleTimeString());
      pushToast("Studio defaults saved");
    },
    onError: (err) => {
      pushToast(
        err instanceof Error ? err.message : "Failed to save Studio defaults",
        "destructive"
      );
    },
  });

  const savedPrefs = prefsQuery.data?.preferences;
  const parsedRoots = allowedDataRootsText
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const savedRoots = savedPrefs?.allowed_data_roots ?? [];
  const savedEnabled = savedPrefs?.enabled_domain_packs ?? [...DEFAULT_ENABLED_FIELD_IDS];
  const isDirty = savedPrefs
    ? includeNonEnglish !== Boolean(savedPrefs.include_non_english_skills) ||
      domainPack !== (savedPrefs.default_domain_pack || "biomedical-engineering") ||
      [...enabledDomainPacks].sort().join(",") !== [...savedEnabled].sort().join(",") ||
      allowRemoteJobExec !== Boolean(savedPrefs.allow_remote_job_exec) ||
      parsedRoots.join("\n") !== savedRoots.join("\n")
    : false;

  const hasCustomDomainPack =
    domainPack && !domainPackOptions.some((o) => o.value === domainPack);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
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
    <Card>
      <CardHeader className="pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-foreground">
              <SlidersHorizontal className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <CardTitle className="text-base">Studio Defaults</CardTitle>
                <InfoTooltip
                  title="Workspace Defaults"
                  content="Sets default skill catalog visibility and the pre-selected domain pack for new research projects. Changes take effect immediately across the workspace."
                  side="top"
                />
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Control default language visibility for skills and the default
                domain pack for new projects.
              </p>
            </div>
          </div>

          <AgentPromptButton
            prompt={agentPrompts.configureStudioDefaults()}
            label="Ask Agent to Configure"
            testId="ask-agent-studio-defaults"
          />
        </div>
      </CardHeader>

      <CardContent>
        {prefsQuery.isLoading ? (
          <div className="space-y-3" aria-label="Loading studio defaults">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-12 w-72" />
          </div>
        ) : prefsQuery.isError ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                {prefsQuery.error instanceof Error
                  ? prefsQuery.error.message
                  : "Failed to load Studio defaults."}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void prefsQuery.refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-6">
            {/* Skill Catalog Language Default */}
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium text-foreground">
                  Skill Catalog Language Default
                </span>
                <InfoTooltip
                  title="Non-English Skill Visibility"
                  content="Switching this immediately enables or disables non-English skills that do not have an explicit per-skill override in the Skills & Memory Hub."
                  side="top"
                />
              </div>

              <div
                role="radiogroup" onKeyDown={moveAndSelect}
                aria-label="Skill catalog language default"
                className="grid grid-cols-1 gap-3 md:grid-cols-2"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={!includeNonEnglish}
                  tabIndex={!includeNonEnglish ? 0 : -1}
                  onClick={() => setIncludeNonEnglish(false)}
                  className={cn(
                    "flex flex-col gap-1 rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    !includeNonEnglish
                      ? "border-primary bg-primary/[0.04] ring-1 ring-primary/40"
                      : "border-border bg-card hover:bg-accent/25"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      English Only (Recommended)
                    </span>
                    <span
                      aria-hidden="true"
                      className={cn(
                        "h-4 w-4 rounded-full border-2 transition-colors",
                        !includeNonEnglish
                          ? "border-primary bg-primary shadow-[inset_0_0_0_3px_var(--background)]"
                          : "border-muted-foreground/50"
                      )}
                    />
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Hides Mandarin and other non-English skills by default for a
                    cleaner, focused skill search and recommendation feed.
                  </p>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={includeNonEnglish}
                  tabIndex={includeNonEnglish ? 0 : -1}
                  onClick={() => setIncludeNonEnglish(true)}
                  className={cn(
                    "flex flex-col gap-1 rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    includeNonEnglish
                      ? "border-primary bg-primary/[0.04] ring-1 ring-primary/40"
                      : "border-border bg-card hover:bg-accent/25"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      Include Non-English Skills
                    </span>
                    <span
                      aria-hidden="true"
                      className={cn(
                        "h-4 w-4 rounded-full border-2 transition-colors",
                        includeNonEnglish
                          ? "border-primary bg-primary shadow-[inset_0_0_0_3px_var(--background)]"
                          : "border-muted-foreground/50"
                      )}
                    />
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Shows all audited skills across languages in Skills &amp;
                    Memory Hub. You can still translate individual skills into
                    English lab overlays.
                  </p>
                </button>
              </div>
            </div>

            {/* Active Research Fields (Domain Packs) */}
            {allPacks.length > 0 && (
              <div className="space-y-2.5 border-t border-border pt-5">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-medium text-foreground">
                    Active Research Fields
                  </span>
                  <InfoTooltip
                    title="Field Pack Activation"
                    content="Controls which specialized skills are enabled globally, which fields auto-detection considers for new projects, and which venue packs appear by default. Existing projects assigned to an inactive field still keep their own skills and checklists."
                    side="top"
                  />
                </div>
                <DomainPacksPicker
                  packs={allPacks}
                  selected={enabledDomainPacks}
                  onChange={setEnabledDomainPacks}
                  disabled={saveMutation.isPending}
                />
              </div>
            )}

            {/* Default Domain Pack */}
            <div className="max-w-sm space-y-1.5">
              <div className="flex items-center gap-1.5">
                <label
                  htmlFor="default-domain-pack"
                  className="text-sm font-medium text-foreground"
                >
                  Default Domain Pack
                </label>
                <InfoTooltip
                  title="Domain Pack"
                  content="Sets the default workflow phase templates, checklists, and recommended skill domain for newly created research projects."
                  side="top"
                />
              </div>
              <select
                id="default-domain-pack"
                value={domainPack}
                onChange={(e) => setDomainPack(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
              <p className="text-xs text-muted-foreground">
                Individual projects can override their domain pack during
                creation.
              </p>
            </div>

            {/* Remote Agent Controls (Tailscale / LAN) */}
            <div className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-foreground">
                  Remote Agent Controls (Tailscale / LAN)
                </span>
                <InfoTooltip
                  title="Remote Execution & Host Path Safeguards"
                  content="Local agents always run sandboxed project jobs inside the project workspace. Remote machine tokens connecting over Tailscale or LAN require explicit admin opt-in before executing scripts or linking host dataset directories."
                  side="top"
                />
              </div>

              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  checked={allowRemoteJobExec}
                  onChange={(e) => setAllowRemoteJobExec(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                />
                <span className="space-y-0.5">
                  <span className="block text-sm font-medium text-foreground">
                    Allow Remote Sandboxed Job Execution
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    Lets remote lead-researcher agents run shell-free project
                    scripts (<code className="text-xs">src/</code>,{" "}
                    <code className="text-xs">tests/</code>,{" "}
                    <code className="text-xs">scripts/</code>),{" "}
                    <code className="text-xs">pytest</code>, and{" "}
                    <code className="text-xs">.venv</code> setup via{" "}
                    <code className="text-xs">studio__run_project_job</code>
                    . Still respects PHI clearance and secret scrubbing.
                  </span>
                </span>
              </label>

              <div className="space-y-1.5">
                <label
                  htmlFor="allowed-data-roots"
                  className="block text-sm font-medium text-foreground"
                >
                  Approved Remote Dataset Roots
                </label>
                <textarea
                  id="allowed-data-roots"
                  rows={3}
                  value={allowedDataRootsText}
                  onChange={(e) => setAllowedDataRootsText(e.target.value)}
                  placeholder="/mnt/data/public-benchmarks"
                  className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                <p className="text-xs text-muted-foreground">
                  One absolute host directory per line. Leave blank to restrict
                  remote agents to public dataset downloads via{" "}
                  <code className="text-xs">
                    studio__download_open_dataset
                  </code>
                  .
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
              <Button
                type="submit"
                size="sm"
                disabled={saveMutation.isPending || (!isDirty && Boolean(savedAt))}
              >
                {saveMutation.isPending ? "Saving…" : "Save Defaults"}
              </Button>
              {isDirty && (
                <span className="text-xs text-muted-foreground">
                  Unsaved changes
                </span>
              )}
              {savedAt && !isDirty && !saveMutation.isPending && (
                <span className="text-xs text-muted-foreground">
                  Saved at {savedAt}
                </span>
              )}
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

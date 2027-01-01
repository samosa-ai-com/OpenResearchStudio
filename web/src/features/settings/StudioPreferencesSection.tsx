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
  const [remoteSectionOpen, setRemoteSectionOpen] = useState(false);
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

  const handleEnabledDomainPacksChange = (next: string[]) => {
    setEnabledDomainPacks(next);
    if (domainPack !== "general" && !next.includes(domainPack)) {
      setDomainPack(next[0] ?? "general");
    }
  };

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
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-foreground">
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="flex items-center gap-1.5">
              <CardTitle className="text-base">Studio Defaults</CardTitle>
              <InfoTooltip
                title="Workspace Defaults"
                content="Shared source of truth for active research fields, default new-project field, skill language visibility, and remote agent execution permissions. Changes apply immediately in Skills & Memory."
                side="top"
              />
            </div>
          </div>

          <AgentPromptButton
            prompt={agentPrompts.configureStudioDefaults()}
            label="Ask Agent to Configure"
            size="xs"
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
          <form onSubmit={handleSubmit} className="space-y-5">
            {/* 1. Research Fields + Default for New Projects */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-semibold text-foreground">
                    Research Fields
                  </span>
                  <InfoTooltip
                    title="Active Research Fields"
                    content="Controls which specialized skills are enabled globally, which fields auto-detection considers for new projects, and which venue packs appear by default. Existing projects assigned to an inactive field still keep their own skills and checklists."
                    side="top"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1">
                    <label
                      htmlFor="default-domain-pack"
                      className="text-xs font-medium text-muted-foreground whitespace-nowrap"
                    >
                      Default for new projects
                    </label>
                    <InfoTooltip
                      title="Default New-Project Field"
                      content="Pre-selects workflow templates, checklists, and recommended skills for newly created projects. Individual projects can override it during creation."
                      side="top"
                    />
                  </div>
                  <select
                    id="default-domain-pack"
                    value={domainPack}
                    onChange={(e) => setDomainPack(e.target.value)}
                    className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                </div>
              </div>

              {allPacks.length > 0 && (
                <DomainPacksPicker
                  packs={allPacks}
                  selected={enabledDomainPacks}
                  onChange={handleEnabledDomainPacksChange}
                  disabled={saveMutation.isPending}
                />
              )}
            </div>

            {/* 2. Skill Language (compact single row) */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-semibold text-foreground">
                  Skill Language
                </span>
                <InfoTooltip
                  title="Non-English Skill Visibility"
                  content="Switching this immediately enables or disables optional non-English skills (such as Mandarin) that do not have a manual per-skill override. You can still translate individual skills into English lab overlays."
                  side="top"
                />
              </div>

              <div
                role="radiogroup"
                onKeyDown={moveAndSelect}
                aria-label="Skill catalog language default"
                className="inline-flex items-center rounded-lg border border-input bg-muted/30 p-0.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={!includeNonEnglish}
                  tabIndex={!includeNonEnglish ? 0 : -1}
                  onClick={() => setIncludeNonEnglish(false)}
                  className={cn(
                    "rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    !includeNonEnglish
                      ? "bg-background text-foreground shadow-xs ring-1 ring-border"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  English Only
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={includeNonEnglish}
                  tabIndex={includeNonEnglish ? 0 : -1}
                  onClick={() => setIncludeNonEnglish(true)}
                  className={cn(
                    "rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    includeNonEnglish
                      ? "bg-background text-foreground shadow-xs ring-1 ring-border"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  Include Non-English
                </button>
              </div>
            </div>

            {/* 3. Remote Agent Controls (collapsed by default unless configured) */}
            <div className="overflow-hidden rounded-xl border border-border bg-muted/20">
              <div className="flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-3">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-expanded={remoteSectionOpen || allowRemoteJobExec || Boolean(allowedDataRootsText.trim())}
                    onClick={() => setRemoteSectionOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-left text-sm font-semibold text-foreground hover:text-primary"
                  >
                    <span>
                      {remoteSectionOpen || allowRemoteJobExec || Boolean(allowedDataRootsText.trim()) ? "▾" : "▸"}{" "}
                      Remote Agent Controls
                    </span>
                    <span className="text-xs font-normal text-muted-foreground">(Tailscale / LAN)</span>
                  </button>
                  <InfoTooltip
                    title="Remote Execution & Host Path Safeguards"
                    content="Local agents always run sandboxed project jobs inside the project workspace. Remote machine tokens require explicit opt-in before executing scripts or reading host dataset directories."
                    side="top"
                  />
                </div>
                <span className="text-xs text-muted-foreground">
                  {allowRemoteJobExec ? "Remote jobs enabled" : "Local-only defaults"}
                </span>
              </div>
              {(remoteSectionOpen || allowRemoteJobExec || Boolean(allowedDataRootsText.trim())) && (
                <div className="space-y-3 border-t border-border p-3.5">

              <div className="flex items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={allowRemoteJobExec}
                    onChange={(e) => setAllowRemoteJobExec(e.target.checked)}
                    className="h-4 w-4 rounded border-input accent-primary"
                  />
                  <span>Allow remote sandboxed job execution</span>
                </label>
                <InfoTooltip
                  title="Sandboxed Remote Jobs"
                  content="Lets remote lead-researcher agents run shell-free project scripts (src/, tests/, scripts/), pytest, and .venv setup via studio__run_project_job while respecting PHI clearance and secret scrubbing."
                  side="top"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="allowed-data-roots"
                    className="text-xs font-medium text-foreground"
                  >
                    Approved remote dataset roots
                  </label>
                  <InfoTooltip
                    title="Host Dataset Directories"
                    content="One absolute host directory per line. Leave blank to restrict remote agents to public dataset downloads via studio__download_open_dataset."
                    side="top"
                  />
                </div>
                <textarea
                  id="allowed-data-roots"
                  rows={2}
                  value={allowedDataRootsText}
                  onChange={(e) => setAllowedDataRootsText(e.target.value)}
                  placeholder="/mnt/data/public-benchmarks"
                  className="w-full rounded-md border border-input bg-background px-3 py-1.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                </div>
              </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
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

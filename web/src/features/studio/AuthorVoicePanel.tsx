import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  FileUp,
  FolderSearch,
  GitCompareArrows,
  PenTool,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { askToConfirm } from "@/components/ui/ask";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { plural } from "@/lib/labels";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { ProjectFileLink } from "./AutoLinkProjectFiles";
import { LocalFsBrowserModal } from "./LocalFsBrowserModal";
import { studioApi, type ProjectSummary } from "./studioApi";

interface ProseMetrics {
  word_count?: number;
  sentence_count?: number;
  sentence_len_median?: number;
  sentence_len_p25?: number;
  sentence_len_p75?: number;
  sentence_len_std?: number;
  paragraph_sentences_median?: number;
  active_we_ratio?: number;
  punctuation_per_100w?: {
    commas?: number;
    semicolons?: number;
    colons?: number;
    parentheses?: number;
    em_dashes?: number;
  };
  hedging_counts?: Record<string, number>;
  transition_counts?: Record<string, number>;
  locked_terms?: string[];
}

interface VoiceSample {
  id: string;
  title: string;
  source_name: string;
  authorship_tier: "sole_author" | "first_author_sections" | "co_authored_shared" | string;
  weight: number;
  authored_sections: string[];
  word_count: number;
  added_at: string;
}

interface VoiceExemplar {
  id: string;
  section: string;
  sample_title: string;
  authorship_tier: string;
  weight: number;
  word_count: number;
  text: string;
}

interface FilteredFlaw {
  kind: string;
  scope: string;
  message: string;
  phrase?: string;
  snippet?: string;
  reasons?: string[];
}

interface LearnedRule {
  id: string;
  kind: string;
  rule: string;
  evidence_count: number;
}

interface VoiceProfileDTO {
  enabled: boolean;
  updated_at: string;
  samples: VoiceSample[];
  metrics_overall: ProseMetrics;
  targets_overall: ProseMetrics;
  metrics_by_section: Record<string, ProseMetrics>;
  targets_by_section: Record<string, ProseMetrics>;
  exemplars: Record<string, VoiceExemplar[]>;
  filtered_out_flaws: FilteredFlaw[];
  learned_rules: LearnedRule[];
  custom_rules: string[];
  banned_phrases: string[];
  locked_terms: string[];
  disabled_exemplar_ids: string[];
  skill_id: string;
  skill_synced: boolean;
}

interface LearnDiffsResponse {
  commits_scanned: number;
  files_scanned: number;
  candidate_rules: LearnedRule[];
  diff_snippets: Array<{ project: string; file: string; before: string; after: string }>;
  applied: boolean;
  profile?: VoiceProfileDTO | null;
}

const SECTIONS = ["abstract", "introduction", "methods", "results", "discussion", "general"] as const;

const TIER_META: Record<string, { label: string; shortLabel: string; badge: string; desc: string }> = {
  sole_author: {
    label: "Sole-Author / Thesis / Notes",
    shortLabel: "Sole-Author",
    badge: "1.0×",
    desc: "Pure single-author signal (thesis, personal notes, solo drafts, rebuttals).",
  },
  first_author_sections: {
    label: "First-Author (My Sections Only)",
    shortLabel: "First-Author (My Sections Only)",
    badge: "0.8×",
    desc: "Extracts ONLY the sections you wrote — excludes PI & co-author rewrites.",
  },
  co_authored_shared: {
    label: "Co-Authored Shared",
    shortLabel: "Co-Authored",
    badge: "0.35×",
    desc: "Lower-weight invariant baseline across multi-author papers.",
  },
};

export function AuthorVoicePanel() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [inputMode, setInputMode] = useState<"upload" | "browse" | "paste">("upload");
  const [sampleTitle, setSampleTitle] = useState("");
  const [sampleText, setSampleText] = useState("");
  const [tier, setTier] = useState<string>("sole_author");
  const [selectedSections, setSelectedSections] = useState<string[]>(["methods", "results"]);
  const [browserOpen, setBrowserOpen] = useState(false);

  const [metricSection, setMetricSection] = useState<string>("overall");
  const [exemplarSection, setExemplarSection] = useState<string>("all");
  const [learnProject, setLearnProject] = useState<string>("");
  const [diffScan, setDiffScan] = useState<LearnDiffsResponse | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [expandedExemplars, setExpandedExemplars] = useState<Set<string>>(() => new Set());
  const [showEmptyAnalytics, setShowEmptyAnalytics] = useState(false);

  const [rulesText, setRulesText] = useState<string | null>(null);
  const [bannedText, setBannedText] = useState<string | null>(null);
  const [lockedText, setLockedText] = useState<string | null>(null);

  const profileQ = useQuery({
    queryKey: ["studio", "voice-profile"],
    queryFn: () => studioApi.get<{ profile: VoiceProfileDTO }>("/voice-profile"),
  });

  const projectsQ = useQuery({
    queryKey: ["studio", "projects"],
    queryFn: () => studioApi.get<{ projects: ProjectSummary[] }>("/projects"),
  });

  const profile = profileQ.data?.profile;
  const projects = projectsQ.data?.projects ?? [];

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ["studio", "voice-profile"] });
    void qc.invalidateQueries({ queryKey: ["studio", "skills"] });
  };

  const addPasteM = useMutation({
    mutationFn: () =>
      studioApi.post("/voice-profile/samples", {
        title: sampleTitle.trim() || "Pasted Sample",
        text: sampleText,
        authorship_tier: tier,
        authored_sections: tier === "first_author_sections" ? selectedSections : [],
      }),
    onSuccess: () => {
      pushToast("Sample analyzed & lab:my-author-voice skill updated");
      setSampleTitle("");
      setSampleText("");
      invalidateAll();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const uploadMultipleSamples = async (files: File[]) => {
    if (files.length === 0 || uploadingFiles) return;
    setUploadingFiles(true);
    let okCount = 0;
    try {
      for (const file of files) {
        const fd = new FormData();
        fd.append("file", file);
        fd.append(
          "title",
          files.length === 1 && sampleTitle.trim()
            ? sampleTitle.trim()
            : file.name.replace(/\.[^.]+$/, "")
        );
        fd.append("authorship_tier", tier);
        if (tier === "first_author_sections") {
          fd.append("authored_sections", selectedSections.join(","));
        }
        try {
          await studioApi.post("/voice-profile/samples/upload", fd);
          okCount += 1;
        } catch (e) {
          pushToast(`Upload failed (${file.name}): ${(e as Error).message}`, "destructive");
        }
      }
      if (okCount > 0) {
        pushToast(
          files.length === 1
            ? "Uploaded sample & synced lab:my-author-voice skill"
            : `Uploaded ${okCount}/${plural(files.length, "writing sample")} & synced skill`
        );
        setSampleTitle("");
        invalidateAll();
      }
    } finally {
      setUploadingFiles(false);
    }
  };

  const localM = useMutation({
    mutationFn: (localPath: string) =>
      studioApi.post("/voice-profile/samples/from-local", {
        local_path: localPath,
        title: sampleTitle.trim(),
        authorship_tier: tier,
        authored_sections: tier === "first_author_sections" ? selectedSections : [],
      }),
    onSuccess: () => {
      pushToast("Imported workstation sample & synced lab:my-author-voice skill");
      setSampleTitle("");
      setBrowserOpen(false);
      invalidateAll();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const deleteSampleM = useMutation({
    mutationFn: (sampleId: string) => studioApi.del(`/voice-profile/samples/${sampleId}`),
    onSuccess: () => {
      pushToast("Removed sample & recomputed voice targets");
      invalidateAll();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const patchPrefsM = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      studioApi.patch("/voice-profile", payload),
    onSuccess: () => {
      pushToast("Saved voice rules & synced lab:my-author-voice skill");
      setRulesText(null);
      setBannedText(null);
      setLockedText(null);
      invalidateAll();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const learnM = useMutation({
    mutationFn: (apply: boolean) =>
      studioApi.post<LearnDiffsResponse>("/voice-profile/learn-from-edits", {
        project_id: learnProject || null,
        apply,
        rules: apply && diffScan ? diffScan.candidate_rules : undefined,
      }),
    onSuccess: (res, apply) => {
      setDiffScan(res);
      if (apply) {
        pushToast(`Applied ${plural(res.candidate_rules.length, "learned rule")} to profile`);
        invalidateAll();
      } else {
        pushToast(
          `Scanned ${plural(res.commits_scanned, "human commit")} · found ${plural(res.candidate_rules.length, "pattern")}`
        );
      }
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const sectionKeys = useMemo(() => {
    const keys = Object.keys(profile?.metrics_by_section ?? {});
    return ["overall", ...keys.sort()];
  }, [profile]);

  const rawMetric: ProseMetrics =
    metricSection === "overall"
      ? (profile?.metrics_overall ?? {})
      : (profile?.metrics_by_section?.[metricSection] ?? {});
  const targetMetric: ProseMetrics =
    metricSection === "overall"
      ? (profile?.targets_overall ?? {})
      : (profile?.targets_by_section?.[metricSection] ?? {});

  const exemplarSectionKeys = useMemo(() => {
    const entries = Object.entries(profile?.exemplars ?? {}).filter(([, list]) => list.length > 0);
    return entries.map(([k]) => k).sort();
  }, [profile]);

  const allExemplars = useMemo(() => {
    const map = profile?.exemplars ?? {};
    return Object.values(map).flat();
  }, [profile]);

  const activeExemplarSection =
    exemplarSection === "all" || exemplarSectionKeys.includes(exemplarSection)
      ? exemplarSection
      : "all";

  const visibleExemplars = useMemo(() => {
    if (activeExemplarSection === "all") return allExemplars;
    return profile?.exemplars?.[activeExemplarSection] ?? [];
  }, [allExemplars, activeExemplarSection, profile]);

  const toggleSection = (sec: string) => {
    setSelectedSections((prev) =>
      prev.includes(sec) ? prev.filter((s) => s !== sec) : [...prev, sec]
    );
  };

  if (profileQ.isPending) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-12 w-full rounded-lg" />
        <Skeleton className="h-56 w-full rounded-xl" />
      </div>
    );
  }

  if (profileQ.isError || !profile) {
    return (
      <QueryErrorState
        title="Unable to load Author Voice profile"
        error={profileQ.error}
        onRetry={() => void profileQ.refetch()}
      />
    );
  }

  const effectiveRulesText = rulesText ?? profile.custom_rules.join("\n");
  const effectiveBannedText = bannedText ?? profile.banned_phrases.join(", ");
  const effectiveLockedText = lockedText ?? profile.locked_terms.join(", ");
  const rulesDirty =
    effectiveRulesText !== profile.custom_rules.join("\n") ||
    effectiveBannedText !== profile.banned_phrases.join(", ") ||
    effectiveLockedText !== profile.locked_terms.join(", ");

  return (
    <div className="space-y-3.5" data-testid="author-voice-panel">
      <LocalFsBrowserModal
        open={browserOpen}
        onClose={() => setBrowserOpen(false)}
        title="Select Writing Sample (.pdf, .tex, .md, .txt)"
        onSelect={(item) => {
          if (item.is_dir) {
            pushToast("Please select a document file (.pdf, .tex, .md, or .txt)", "destructive");
            return;
          }
          localM.mutate(item.path);
        }}
      />

      {/* Sleek 1-Line Status Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-card px-5 py-2.5 shadow-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-foreground">
            Science-First Author Voice Profiler
          </h2>
          <Status tone={profile.skill_synced ? "success" : "neutral"}>
            {profile.skill_synced ? `${profile.skill_id} synced` : "Not synced yet"}
          </Status>
          <InfoTooltip
            title="Science-First Precedence"
            content="1) Scientific accuracy, statistics & reporting checklists ALWAYS win. 2) Grammar, clarity & ICMJE AI-use disclosure ALWAYS win. 3) Your rhythm, terminology & clean exemplars apply only when 1 & 2 stay intact. Overclaims, run-on sentences (>45w), and extreme readability metrics are automatically filtered out."
          />
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-xs tabular-nums">
          <Tag>{plural(profile.samples.length, "sample")}</Tag>
          <Tag>{allExemplars.length} exemplars</Tag>
          {profile.filtered_out_flaws.length > 0 && (
            <Tag>{profile.filtered_out_flaws.length} filtered</Tag>
          )}
          <AgentPromptButton
            prompt={agentPrompts.refineAuthorVoice()}
            label="Refine Voice with Agent"
            size="xs"
            variant="secondary"
            testId="ask-agent-refine-voice"
          />
        </div>
      </div>

      {/* Row 1: Add Writing Sample (50%) + Registered Samples (50%) */}
      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader className="pb-2.5 pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-1.5 text-sm">
                <PenTool className="h-4 w-4 text-primary" aria-hidden="true" />
                Add Writing Sample
              </CardTitle>
              <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-xs">
                {(
                  [
                    { id: "upload", label: "Upload" },
                    { id: "browse", label: "Browse" },
                    { id: "paste", label: "Paste" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setInputMode(m.id)}
                    className={cn(
                      "rounded px-2 py-0.5 font-medium transition-colors",
                      inputMode === m.id
                        ? "bg-background text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col space-y-2.5 pb-3.5 text-xs">
            <div className="space-y-1">
              <label htmlFor="voice-sample-title" className="text-xs font-medium text-muted-foreground">
                Sample label
              </label>
              <Input
                id="voice-sample-title"
                className="h-8 text-xs"
                placeholder="e.g., MSc Thesis Ch. 3 or JBHI 2024 (Methods)"
                value={sampleTitle}
                onChange={(e) => setSampleTitle(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1">
                <span className="text-xs font-medium text-muted-foreground">Authorship weight</span>
                <InfoTooltip
                  title="Prevents Multi-Author Contamination"
                  content="Sole-Author (1.0×): pure single-author drafts & notes. First-Author (0.8×): extracts ONLY sections you wrote, excluding PI edits. Co-Authored (0.35×): lower-weight invariant baseline."
                />
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                {Object.entries(TIER_META).map(([key, meta]) => (
                  <button
                    key={key}
                    type="button"
                    title={meta.desc}
                    aria-pressed={tier === key}
                    onClick={() => setTier(key)}
                    className={cn(
                      "flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      tier === key
                        ? "border-primary/80 bg-primary/[0.06] ring-1 ring-primary/25"
                        : "border-border bg-background hover:bg-muted/40"
                    )}
                  >
                    <span className="min-w-0 truncate font-medium text-foreground">
                      {meta.shortLabel}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                      {meta.badge}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {tier === "first_author_sections" && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-muted/20 px-2.5 py-2">
                <span className="mr-1 text-xs font-medium text-muted-foreground">
                  My sections:
                </span>
                {SECTIONS.map((sec) => {
                  const active = selectedSections.includes(sec);
                  return (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => toggleSection(sec)}
                      className={cn(
                        "rounded-full border px-2 py-0.5 text-xs font-medium capitalize transition-colors",
                        active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-background text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {sec}
                    </button>
                  );
                })}
              </div>
            )}

            {inputMode === "upload" && (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                  setDragActive(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  if (tier === "first_author_sections" && selectedSections.length === 0) return;
                  const dropped = Array.from(e.dataTransfer.files);
                  if (dropped.length > 0) void uploadMultipleSamples(dropped);
                }}
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-dashed px-3.5 py-3 transition-colors",
                  dragActive ? "border-primary bg-primary/8" : "border-border bg-muted/15"
                )}
              >
                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  accept=".pdf,.tex,.md,.markdown,.txt,.rst"
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) void uploadMultipleSamples(files);
                    e.target.value = "";
                  }}
                />
                <span className="text-xs text-muted-foreground">
                  Drop <strong>.pdf</strong>, <strong>.tex</strong>, <strong>.md</strong>, or <strong>.txt</strong> files (parsed locally).
                </span>
                <Button
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  disabled={uploadingFiles || (tier === "first_author_sections" && selectedSections.length === 0)}
                  onClick={() => fileRef.current?.click()}
                >
                  <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
                  {uploadingFiles ? "Analyzing…" : "Choose Files"}
                </Button>
              </div>
            )}

            {inputMode === "browse" && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-dashed border-border bg-muted/15 px-3.5 py-3">
                <p className="text-xs text-muted-foreground">
                  Pick a thesis, draft, or PDF from your workstation.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  disabled={localM.isPending || (tier === "first_author_sections" && selectedSections.length === 0)}
                  onClick={() => setBrowserOpen(true)}
                >
                  <FolderSearch className="h-3.5 w-3.5" aria-hidden="true" />
                  Browse Files
                </Button>
              </div>
            )}

            {inputMode === "paste" && (
              <div className="space-y-2">
                <textarea
                  rows={3}
                  value={sampleText}
                  onChange={(e) => setSampleText(e.target.value)}
                  placeholder="Paste prose you wrote (Markdown headings or LaTeX \section{} supported)..."
                  aria-label="Writing sample text"
                  className="w-full rounded-md border border-input bg-background p-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                />
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    className="h-7 gap-1.5 px-2.5 text-xs"
                    disabled={
                      !sampleText.trim() ||
                      addPasteM.isPending ||
                      (tier === "first_author_sections" && selectedSections.length === 0)
                    }
                    onClick={() => addPasteM.mutate()}
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {addPasteM.isPending ? "Profiling…" : "Analyze & Add Sample"}
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Right column: Registered Samples */}
        <Card className="flex flex-col">
          <CardHeader className="pb-2 pt-3.5">
            <CardTitle className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-1.5">
                <FileText className="h-4 w-4 text-primary" aria-hidden="true" />
                Registered Samples
              </span>
              <Tag className="font-mono tabular-nums">
                {plural(profile.samples.length, "sample")}
              </Tag>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col pb-3.5 text-xs">
            {profile.samples.length === 0 ? (
              <div className="flex min-h-[140px] flex-1 items-center justify-center rounded-lg border border-dashed border-border p-5 text-center text-muted-foreground">
                No samples yet — upload, browse, or paste an excerpt on the left.
              </div>
            ) : (
              <div className="relative min-h-[140px] flex-1">
                <div className="ors-scroll max-h-[225px] space-y-1.5 overflow-auto lg:absolute lg:inset-0 lg:max-h-none lg:pr-1">
                  {profile.samples.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-2.5 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-semibold text-foreground">{s.title}</span>
                          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                            {s.weight}×
                          </span>
                        </div>
                        <div className="truncate text-[11px] text-muted-foreground tabular-nums">
                          {s.word_count}w · {s.authored_sections.join(", ") || "all"} · {s.source_name}
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove ${s.title}`}
                        onClick={async () => {
                          const ok = await askToConfirm({
                            title: `Remove sample "${s.title}"?`,
                            body: "Voice targets will be recomputed from your remaining samples.",
                            confirmLabel: "Remove",
                            danger: true,
                          });
                          if (ok) deleteSampleM.mutate(s.id);
                        }}
                        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Row 2 & 3: When 0 samples, keep Voice Rules prominent & collapse empty analytics cards */}
      {profile.samples.length === 0 && !showEmptyAnalytics && (
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setShowEmptyAnalytics(true)}
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-dashed border-border bg-muted/20 px-4 py-2.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            Preview analytics &amp; edit-diff tools (populated after your 1st sample)
          </span>
          <span className="text-[11px]">Show</span>
        </button>
      )}

      {(profile.samples.length > 0 || showEmptyAnalytics) && (
      <div className="space-y-3.5">
        {profile.samples.length === 0 && showEmptyAnalytics && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setShowEmptyAnalytics(false)}
              className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              Hide empty analytics preview
            </button>
          </div>
        )}
      {/* Row 2: Quantitative Stylometry (50%) + Filtered Flaws (50%) */}
      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader className="pb-2 pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <CardTitle className="text-sm">Quantitative Stylometry</CardTitle>
                <InfoTooltip
                  title="Clamped Readability Targets"
                  content="Targets preserve your cadence while clamping extreme sentence or paragraph lengths so prose stays clear and readable for reviewers."
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {sectionKeys.map((sk) => (
                  <button
                    key={sk}
                    type="button"
                    onClick={() => setMetricSection(sk)}
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-xs font-medium capitalize transition-colors",
                      metricSection === sk
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {sk}
                  </button>
                ))}
              </div>
            </div>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col space-y-2.5 pb-3.5 text-xs">
            {!rawMetric.sentence_count ? (
              <div className="flex min-h-[96px] flex-1 items-center justify-center rounded-lg border border-dashed border-border px-4 py-5 text-center text-muted-foreground">
                Add at least one writing sample to compute stylometric targets.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
                  <MetricTile
                    label="Median Sentence"
                    value={`${targetMetric.sentence_len_median ?? 0}w`}
                    sub={
                      rawMetric.sentence_len_median !== targetMetric.sentence_len_median
                        ? `raw ${rawMetric.sentence_len_median}w (clamped)`
                        : `IQR ${targetMetric.sentence_len_p25}–${targetMetric.sentence_len_p75}w`
                    }
                    clamped={rawMetric.sentence_len_median !== targetMetric.sentence_len_median}
                  />
                  <MetricTile
                    label="Sentence Variation (SD)"
                    value={`${targetMetric.sentence_len_std ?? 0}w`}
                    sub={`spread around median`}
                  />
                  <MetricTile
                    label="Active 'We'"
                    value={`${Math.round((targetMetric.active_we_ratio ?? 0) * 100)}%`}
                    sub="vs passive verbs"
                  />
                  <MetricTile
                    label="Para Length"
                    value={`${targetMetric.paragraph_sentences_median ?? 0} sents`}
                    sub={`${rawMetric.word_count ?? 0} words`}
                    clamped={rawMetric.paragraph_sentences_median !== targetMetric.paragraph_sentences_median}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Hedges:
                    </span>
                    {Object.entries(rawMetric.hedging_counts ?? {}).length === 0 ? (
                      <span className="text-muted-foreground">None yet</span>
                    ) : (
                      Object.entries(rawMetric.hedging_counts ?? {}).slice(0, 6).map(([k, v]) => (
                        <Tag key={k}>
                          {k} ({v})
                        </Tag>
                      ))
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-muted-foreground">
                    <span>, {rawMetric.punctuation_per_100w?.commas ?? 0}</span>
                    <span>; {rawMetric.punctuation_per_100w?.semicolons ?? 0}</span>
                    <span>: {rawMetric.punctuation_per_100w?.colons ?? 0}</span>
                    <span>( {rawMetric.punctuation_per_100w?.parentheses ?? 0}</span>
                    <span>— {rawMetric.punctuation_per_100w?.em_dashes ?? 0}</span>
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card className={cn("flex flex-col", profile.filtered_out_flaws.length > 0 && "border-warning-fill/40")}>
          <CardHeader className="pb-2 pt-3.5">
            <CardTitle className="flex items-center gap-2 text-sm">
              {profile.filtered_out_flaws.length > 0 ? (
                <AlertTriangle className="h-4 w-4 text-warning" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />
              )}
              <span>Filtered Flaws</span>
              <Status tone={profile.filtered_out_flaws.length > 0 ? "warning" : "success"}>
                {profile.filtered_out_flaws.length}
              </Status>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col pb-3.5 text-xs">
            {profile.filtered_out_flaws.length === 0 ? (
              <div className="flex min-h-[96px] flex-1 items-center justify-center rounded-lg border border-dashed border-border px-4 py-5 text-center text-muted-foreground">
                No overclaims, run-ons, or readability clamps triggered.
              </div>
            ) : (
              <div className="relative min-h-[96px] flex-1">
                <div className="ors-scroll max-h-[210px] space-y-1.5 overflow-auto lg:absolute lg:inset-0 lg:max-h-none lg:pr-1">
                  {profile.filtered_out_flaws.map((f, idx) => (
                    <div
                      key={`${f.kind}-${idx}`}
                      className="rounded-md border border-warning-fill/30 bg-warning-fill/8 px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-warning">
                        <span className="capitalize">{f.kind.replace(/_/g, " ")}</span>
                        <span className="truncate font-normal">{f.scope}</span>
                      </div>
                      <p className="mt-0.5 text-xs text-foreground">{f.message}</p>
                      {f.snippet && (
                        <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                          “{f.snippet}”
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Row 3: Verified Clean Exemplars (50%) + Editable Voice Rules (50%) */}
      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader className="pb-2 pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <span>Clean Section Exemplars</span>
                <Status tone="success">{allExemplars.length} clean</Status>
              </CardTitle>
              {exemplarSectionKeys.length > 1 && (
                <div className="flex flex-wrap gap-1">
                  {["all", ...exemplarSectionKeys].map((sk) => (
                    <button
                      key={sk}
                      type="button"
                      onClick={() => setExemplarSection(sk)}
                      className={cn(
                        "rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize transition-colors",
                        activeExemplarSection === sk
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-background text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {sk}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col pb-3.5 text-xs">
            {visibleExemplars.length === 0 ? (
              <div className="flex min-h-[120px] flex-1 items-center justify-center rounded-lg border border-dashed border-border px-4 py-5 text-center text-muted-foreground">
                No clean exemplars yet. Paragraphs passing Science-First filtering appear here.
              </div>
            ) : (
              <div className="relative min-h-[120px] flex-1">
                <div className="ors-scroll max-h-[245px] space-y-2 overflow-auto lg:absolute lg:inset-0 lg:max-h-none lg:pr-1">
                  {visibleExemplars.map((ex) => {
                    const isExpanded = expandedExemplars.has(ex.id);
                    return (
                      <div key={ex.id} className="space-y-1 rounded-lg border border-border bg-background p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <Tag className="capitalize">{ex.section}</Tag>
                            <span className="truncate text-[11px] font-medium text-muted-foreground">
                              {ex.sample_title} ({ex.weight}×)
                            </span>
                          </div>
                          <button
                            type="button"
                            aria-label={`Disable exemplar ${ex.id}`}
                            onClick={() =>
                              patchPrefsM.mutate({
                                disabled_exemplar_ids: [...profile.disabled_exemplar_ids, ex.id],
                              })
                            }
                            className="shrink-0 rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedExemplars((prev) => {
                              const next = new Set(prev);
                              if (next.has(ex.id)) next.delete(ex.id);
                              else next.add(ex.id);
                              return next;
                            })
                          }
                          className="block w-full rounded text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        >
                          <p className={cn("leading-relaxed text-foreground/90", !isExpanded && "line-clamp-3")}>
                            {ex.text}
                          </p>
                          <span className="mt-0.5 inline-block text-[11px] font-medium text-primary hover:underline">
                            {isExpanded ? "Show less" : "Show full excerpt"}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="flex flex-col">
          <CardHeader className="pb-2 pt-3.5">
            <CardTitle className="text-sm">Voice Rules, Terms &amp; Banned Clichés</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col space-y-2.5 pb-3.5 text-xs">
            <div className="space-y-1">
              <label htmlFor="voice-custom-rules" className="text-xs font-medium text-muted-foreground">
                Custom rules (one per line)
              </label>
              <textarea
                id="voice-custom-rules"
                rows={2}
                value={effectiveRulesText}
                onChange={(e) => setRulesText(e.target.value)}
                placeholder={"Prefer 'use' over 'utilize'\nState exact N before percentages"}
                className="w-full rounded-md border border-input bg-background p-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="voice-locked-terms" className="text-xs font-medium text-muted-foreground">
                  Locked terminology
                </label>
                <Input
                  id="voice-locked-terms"
                  className="h-8 text-xs"
                  value={effectiveLockedText}
                  onChange={(e) => setLockedText(e.target.value)}
                  placeholder="subject-grouped CV, AUROC"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="voice-banned" className="text-xs font-medium text-muted-foreground">
                  Banned clichés
                </label>
                <Input
                  id="voice-banned"
                  className="h-8 text-xs"
                  value={effectiveBannedText}
                  onChange={(e) => setBannedText(e.target.value)}
                  placeholder="delve, tapestry"
                />
              </div>
            </div>
            <div className="mt-auto flex items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-muted-foreground">
                {rulesDirty
                  ? "Unsaved changes"
                  : profile.skill_synced
                    ? "Synced with voice skill"
                    : "Not synced yet"}
              </span>
              <Button
                size="sm"
                className="h-7 gap-1.5 px-3 text-xs"
                disabled={patchPrefsM.isPending}
                onClick={() =>
                  patchPrefsM.mutate({
                    custom_rules: effectiveRulesText
                      .split("\n")
                      .map((s) => s.trim())
                      .filter(Boolean),
                    locked_terms: effectiveLockedText
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean),
                    banned_phrases: effectiveBannedText
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save &amp; Sync Skill
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Bottom Full-Width Strip: Learn from Your Edits */}
      <Card>
        <CardHeader className="py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <CardTitle className="flex items-center gap-1.5 text-sm">
              <GitCompareArrows className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>Learn from Your Edits</span>
              <InfoTooltip
                title="PRELUDE / CIPHER Human-Edit Diff Learning"
                content="Every manual save in Studio creates an ORS-Agent-Role: human git commit — pure single-author ground truth with zero co-author noise. Overclaim edits are ignored automatically."
              />
            </CardTitle>
            <div className="flex flex-wrap items-center gap-1.5">
              <select
                aria-label="Project for edit diff scan"
                value={learnProject}
                onChange={(e) => setLearnProject(e.target.value)}
                className="h-7 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="">All projects</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.slug}>
                    {p.name}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1 px-2.5 text-xs"
                disabled={learnM.isPending}
                onClick={() => learnM.mutate(false)}
                data-testid="scan-edit-diffs-btn"
              >
                <GitCompareArrows className="h-3 w-3" aria-hidden="true" />
                Scan My Edit Diffs
              </Button>
              {diffScan && diffScan.candidate_rules.length > 0 &&
                (diffScan.applied ? (
                  <Status tone="success">
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    Applied
                  </Status>
                ) : (
                  <Button
                    size="sm"
                    className="h-7 px-2.5 text-xs"
                    disabled={learnM.isPending}
                    onClick={() => learnM.mutate(true)}
                  >
                    Apply {plural(diffScan.candidate_rules.length, "Rule")}
                  </Button>
                ))}
            </div>
          </div>
        </CardHeader>
        {diffScan && (
          <CardContent className="space-y-2 border-t border-border/60 pb-3 pt-2.5 text-xs">
            <div className="text-[11px] font-medium tabular-nums text-muted-foreground">
              Scanned {plural(diffScan.commits_scanned, "human commit")} across {plural(diffScan.files_scanned, "prose file")}.
            </div>
            {diffScan.candidate_rules.length === 0 ? (
              <p className="text-muted-foreground">
                No repeated style shifts detected yet.
              </p>
            ) : (
              <ul className="space-y-1">
                {diffScan.candidate_rules.map((r) => (
                  <li key={r.id} className="flex items-start gap-2 rounded border border-border bg-muted/20 px-2 py-1">
                    <Tag className="shrink-0">{r.kind.replace(/_/g, " ")}</Tag>
                    <span className="text-foreground">{r.rule}</span>
                  </li>
                ))}
              </ul>
            )}
            {diffScan.diff_snippets.slice(0, 2).map((sn, i) => (
              <div key={i} className="space-y-0.5 rounded border border-border bg-muted/15 p-2 font-mono text-[11px]">
                <div className="text-muted-foreground">
                  {sn.project} /{" "}
                  <ProjectFileLink slug={sn.project} path={sn.file} showMissingState={false} />
                </div>
                <div className="truncate text-danger">− {sn.before}</div>
                <div className="truncate text-success">+ {sn.after}</div>
              </div>
            ))}
          </CardContent>
        )}
      </Card>
      </div>
      )}
    </div>
  );
}

function MetricTile({
  label,
  value,
  sub,
  clamped,
}: {
  label: string;
  value: string;
  sub: string;
  clamped?: boolean;
}) {
  return (
    <div
      className={cn(
        "rounded-lg border p-2.5",
        clamped ? "border-warning-fill/40 bg-warning-fill/8" : "border-border bg-card"
      )}
    >
      <div className="truncate text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-foreground">
        {value}
      </div>
      <div className={cn("truncate text-[11px]", clamped ? "text-warning" : "text-muted-foreground")}>
        {sub}
      </div>
    </div>
  );
}

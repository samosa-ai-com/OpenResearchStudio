import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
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
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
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

const TIER_META: Record<string, { label: string; badge: string; desc: string }> = {
  sole_author: {
    label: "Sole-Author / Thesis / Notes",
    badge: "1.0×",
    desc: "Pure single-author signal (thesis, personal notes, solo drafts, rebuttals).",
  },
  first_author_sections: {
    label: "First-Author (My Sections Only)",
    badge: "0.8×",
    desc: "Extracts ONLY the sections you wrote — excludes PI & co-author rewrites.",
  },
  co_authored_shared: {
    label: "Co-Authored Shared",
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
  const [learnProject, setLearnProject] = useState<string>("");
  const [diffScan, setDiffScan] = useState<LearnDiffsResponse | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [expandedExemplars, setExpandedExemplars] = useState<Set<string>>(() => new Set());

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
            : `Uploaded ${okCount}/${files.length} writing sample(s) & synced skill`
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
        pushToast(`Applied ${res.candidate_rules.length} learned rule(s) to profile`);
        invalidateAll();
      } else {
        pushToast(
          `Scanned ${res.commits_scanned} human commit(s) · found ${res.candidate_rules.length} pattern(s)`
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

  const allExemplars = useMemo(() => {
    const map = profile?.exemplars ?? {};
    return Object.values(map).flat();
  }, [profile]);

  const toggleSection = (sec: string) => {
    setSelectedSections((prev) =>
      prev.includes(sec) ? prev.filter((s) => s !== sec) : [...prev, sec]
    );
  };

  if (profileQ.isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (profileQ.isError || !profile) {
    return (
      <Card className="border-destructive/40">
        <CardContent className="p-6 text-xs text-destructive">
          Unable to load Author Voice profile.
        </CardContent>
      </Card>
    );
  }

  const effectiveRulesText = rulesText ?? profile.custom_rules.join("\n");
  const effectiveBannedText = bannedText ?? profile.banned_phrases.join(", ");
  const effectiveLockedText = lockedText ?? profile.locked_terms.join(", ");

  return (
    <div className="space-y-5" data-testid="author-voice-panel">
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

      {/* Science-First Guardrail Banner */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-emerald-500/35 bg-emerald-500/8 p-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">
              Science-First Author Voice Profiler
            </h2>
            <Badge variant={profile.skill_synced ? "healthy" : "outline"} className="text-[10px]">
              {profile.skill_synced ? `${profile.skill_id} synced` : "Not synced yet"}
            </Badge>
            <InfoTooltip
              title="Strict 3-Tier Precedence"
              content="1) Scientific accuracy, statistics & reporting checklists ALWAYS win. 2) Grammar, clarity & ICMJE AI-use disclosure ALWAYS win. 3) Your voice rhythm, terminology & clean exemplars apply only when 1 & 2 stay intact."
            />
          </div>
          <p className="max-w-3xl text-xs text-muted-foreground">
            Adopt your natural scholarly voice — <strong>never adopt flaws</strong>. Overclaims, run-on sentences (&gt;45w), repeated words, and extreme readability metrics are automatically filtered out and shown below.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.refineAuthorVoice()}
            label="Refine Voice with Agent"
            size="xs"
            variant="secondary"
            testId="ask-agent-refine-voice"
          />
        </div>
      </div>

      {/* Add Writing Sample + Registered Samples */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-6">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <PenTool className="h-4 w-4 text-primary" aria-hidden="true" />
                Add Authorship-Weighted Sample
              </CardTitle>
              <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-[11px]">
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
          <CardContent className="space-y-3 text-xs">
            <div className="space-y-1">
              <label htmlFor="voice-sample-title" className="text-[11px] font-medium text-muted-foreground">
                Sample label
              </label>
              <Input
                id="voice-sample-title"
                placeholder="e.g., MSc Thesis Ch. 3 or JBHI 2024 (Methods)"
                value={sampleTitle}
                onChange={(e) => setSampleTitle(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">
                Authorship weight (prevents multi-author contamination)
              </div>
              <div className="grid gap-1.5">
                {Object.entries(TIER_META).map(([key, meta]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTier(key)}
                    className={cn(
                      "flex items-start justify-between gap-2 rounded-lg border p-2.5 text-left transition-colors",
                      tier === key
                        ? "border-primary bg-primary/8"
                        : "border-border bg-background hover:bg-muted/40"
                    )}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-foreground">{meta.label}</div>
                      <div className="text-[11px] text-muted-foreground">{meta.desc}</div>
                    </div>
                    <Badge variant={tier === key ? "default" : "outline"} className="shrink-0 font-mono text-[10px]">
                      {meta.badge}
                    </Badge>
                  </button>
                ))}
              </div>
            </div>

            {tier === "first_author_sections" && (
              <div className="space-y-1.5 rounded-md border border-border bg-muted/20 p-2.5">
                <div className="text-[11px] font-medium text-foreground">
                  Extract ONLY the sections you personally wrote:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {SECTIONS.map((sec) => {
                    const active = selectedSections.includes(sec);
                    return (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => toggleSection(sec)}
                        className={cn(
                          "rounded-full border px-2.5 py-0.5 text-[11px] font-medium capitalize transition-colors",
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
                  "flex flex-col items-center gap-2 rounded-lg border-2 border-dashed p-4 text-center transition-colors",
                  dragActive
                    ? "border-primary bg-primary/8"
                    : "border-border bg-muted/15"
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
                <FileUp className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                <p className="text-[11px] text-muted-foreground">
                  Drag &amp; drop one or more <strong>.pdf</strong>, <strong>.tex</strong>, <strong>.md</strong>, or <strong>.txt</strong> files (PDFs parsed locally via <code>pdftotext</code>).
                </p>
                <Button
                  size="sm"
                  disabled={uploadingFiles || (tier === "first_author_sections" && selectedSections.length === 0)}
                  onClick={() => fileRef.current?.click()}
                >
                  <FileUp className="h-3.5 w-3.5" />
                  {uploadingFiles ? "Analyzing..." : "Choose File(s) & Profile"}
                </Button>
              </div>
            )}

            {inputMode === "browse" && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-dashed border-border bg-muted/15 p-4">
                <p className="text-[11px] text-muted-foreground">
                  Pick a thesis, draft, or published PDF straight from your workstation.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={localM.isPending || (tier === "first_author_sections" && selectedSections.length === 0)}
                  onClick={() => setBrowserOpen(true)}
                >
                  <FolderSearch className="h-3.5 w-3.5" />
                  Browse Files
                </Button>
              </div>
            )}

            {inputMode === "paste" && (
              <div className="space-y-2">
                <textarea
                  rows={5}
                  value={sampleText}
                  onChange={(e) => setSampleText(e.target.value)}
                  placeholder="Paste prose you wrote (Markdown headings or LaTeX \section{} supported)..."
                  aria-label="Writing sample text"
                  className="w-full rounded-md border border-input bg-background p-2.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                />
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    disabled={
                      !sampleText.trim() ||
                      addPasteM.isPending ||
                      (tier === "first_author_sections" && selectedSections.length === 0)
                    }
                    onClick={() => addPasteM.mutate()}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {addPasteM.isPending ? "Profiling..." : "Analyze & Add Sample"}
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Registered Samples */}
        <Card className="lg:col-span-6">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-primary" aria-hidden="true" />
                Registered Samples
              </span>
              <Badge variant="outline" className="font-mono text-[10px]">
                {profile.samples.length} sample(s)
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {profile.samples.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground">
                No samples added yet. Add a thesis excerpt, solo draft, or section-tagged first-author paper on the left.
              </div>
            ) : (
              profile.samples.map((s) => (
                <div
                  key={s.id}
                  className="flex items-start justify-between gap-3 rounded-lg border border-border bg-background p-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-semibold text-foreground">{s.title}</span>
                      <Badge variant="secondary" className="font-mono text-[10px]">
                        {s.weight}×
                      </Badge>
                      <Badge variant="outline" className="text-[10px]">
                        {s.authorship_tier.replace(/_/g, " ")}
                      </Badge>
                    </div>
                    <div className="text-[11px] text-muted-foreground tabular-nums">
                      {s.word_count} words · Sections: {s.authored_sections.join(", ")} · Source: {s.source_name}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${s.title}`}
                    onClick={() => deleteSampleM.mutate(s.id)}
                    className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Quantitative Stylometry + Science-First Filtered Flaws */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-sm">Quantitative Stylometry (Clamped Targets)</CardTitle>
              <div className="flex flex-wrap gap-1">
                {sectionKeys.map((sk) => (
                  <button
                    key={sk}
                    type="button"
                    onClick={() => setMetricSection(sk)}
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[10.5px] font-medium capitalize transition-colors",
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
          <CardContent className="space-y-4 text-xs">
            {!rawMetric.sentence_count ? (
              <p className="py-6 text-center text-muted-foreground">
                Add at least one writing sample to compute stylometric targets.
              </p>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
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
                    label="Burstiness (SD)"
                    value={`${targetMetric.sentence_len_std ?? 0}w`}
                    sub={`raw ${rawMetric.sentence_len_std ?? 0}w`}
                  />
                  <MetricTile
                    label="Active 'We' Ratio"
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

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-border bg-muted/20 p-3">
                    <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Preferred Valid Hedges
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(rawMetric.hedging_counts ?? {}).length === 0 ? (
                        <span className="text-muted-foreground">None detected yet</span>
                      ) : (
                        Object.entries(rawMetric.hedging_counts ?? {}).slice(0, 6).map(([k, v]) => (
                          <Badge key={k} variant="outline" className="text-[10.5px]">
                            {k} ({v})
                          </Badge>
                        ))
                      )}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-muted/20 p-3">
                    <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Punctuation / 100 Words
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 font-mono text-[11px] tabular-nums">
                      <span>, {rawMetric.punctuation_per_100w?.commas ?? 0}</span>
                      <span>; {rawMetric.punctuation_per_100w?.semicolons ?? 0}</span>
                      <span>: {rawMetric.punctuation_per_100w?.colons ?? 0}</span>
                      <span>( {rawMetric.punctuation_per_100w?.parentheses ?? 0}</span>
                      <span>— {rawMetric.punctuation_per_100w?.em_dashes ?? 0}</span>
                    </div>
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* Science-First Filtered Flaws */}
        <Card className={cn("lg:col-span-5", profile.filtered_out_flaws.length > 0 && "border-amber-500/40")}>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              {profile.filtered_out_flaws.length > 0 ? (
                <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              )}
              Science-First Filtered Flaws
              <Badge variant={profile.filtered_out_flaws.length > 0 ? "degraded" : "healthy"} className="text-[10px]">
                {profile.filtered_out_flaws.length}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="ors-scroll max-h-[260px] space-y-2 overflow-auto text-xs">
            {profile.filtered_out_flaws.length === 0 ? (
              <p className="py-4 text-muted-foreground">
                No overclaims, run-ons, repeated words, or readability clamps triggered.
              </p>
            ) : (
              profile.filtered_out_flaws.map((f, idx) => (
                <div
                  key={`${f.kind}-${idx}`}
                  className="rounded-md border border-amber-500/30 bg-amber-500/8 p-2.5"
                >
                  <div className="flex items-center justify-between gap-2 text-[10.5px] font-semibold text-amber-800 dark:text-amber-300">
                    <span>{f.kind.replace(/_/g, " ")}</span>
                    <span className="truncate font-normal opacity-80">{f.scope}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-foreground">{f.message}</p>
                  {f.snippet && (
                    <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
                      “{f.snippet}”
                    </p>
                  )}
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Learn from My Studio Edits (PRELUDE / CIPHER) */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              <GitCompareArrows className="h-4 w-4 text-primary" aria-hidden="true" />
              Learn Style from My Studio Edits (PRELUDE / CIPHER)
            </CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Project for edit diff scan"
                value={learnProject}
                onChange={(e) => setLearnProject(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2.5 text-xs"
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
                disabled={learnM.isPending}
                onClick={() => learnM.mutate(false)}
                data-testid="scan-edit-diffs-btn"
              >
                <GitCompareArrows className="h-3.5 w-3.5" />
                Scan My Edit Diffs
              </Button>
              {diffScan && diffScan.candidate_rules.length > 0 &&
                (diffScan.applied ? (
                  <Badge variant="healthy" className="gap-1 text-[11px]">
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    Applied
                  </Badge>
                ) : (
                  <Button
                    size="sm"
                    disabled={learnM.isPending}
                    onClick={() => learnM.mutate(true)}
                  >
                    Apply {diffScan.candidate_rules.length} Rule(s)
                  </Button>
                ))}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          <p className="text-muted-foreground">
            Every manual save you make in Studio creates an <code>ORS-Agent-Role: human</code> git commit — 100% pure single-author ground truth with zero co-author noise. Overclaim edits are ignored automatically.
          </p>
          {diffScan && (
            <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
              <div className="text-[11px] font-medium text-muted-foreground tabular-nums">
                Scanned {diffScan.commits_scanned} human commit(s) across {diffScan.files_scanned} prose file(s).
              </div>
              {diffScan.candidate_rules.length === 0 ? (
                <p className="text-muted-foreground">
                  No strong repeated style shifts detected yet. Edit a few AI drafts and scan again!
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {diffScan.candidate_rules.map((r) => (
                    <li key={r.id} className="flex items-start gap-2 rounded bg-background px-2.5 py-1.5 border border-border">
                      <Badge variant="outline" className="shrink-0 text-[9.5px]">
                        {r.kind.replace(/_/g, " ")}
                      </Badge>
                      <span className="text-foreground">{r.rule}</span>
                    </li>
                  ))}
                </ul>
              )}
              {diffScan.diff_snippets.slice(0, 3).map((sn, i) => (
                <div key={i} className="space-y-0.5 rounded border border-border bg-background p-2 font-mono text-[10.5px]">
                  <div className="text-[10px] text-muted-foreground">{sn.project} / {sn.file}</div>
                  <div className="truncate text-rose-700 dark:text-rose-400">− {sn.before}</div>
                  <div className="truncate text-emerald-700 dark:text-emerald-400">+ {sn.after}</div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Clean Exemplar Bank & Editable Rules */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-6">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center justify-between text-sm">
              <span>Verified Clean Section Exemplars</span>
              <Badge variant="healthy" className="text-[10px]">{allExemplars.length} clean</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="ors-scroll max-h-[280px] space-y-2.5 overflow-auto text-xs">
            {allExemplars.length === 0 ? (
              <p className="py-6 text-center text-muted-foreground">
                No clean exemplars yet. Paragraphs that pass the Science-First filter appear here.
              </p>
            ) : (
              allExemplars.map((ex) => {
                const isExpanded = expandedExemplars.has(ex.id);
                return (
                  <div key={ex.id} className="space-y-1.5 rounded-lg border border-border bg-background p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="capitalize text-[10px]">{ex.section}</Badge>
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
                        className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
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
                      className="block w-full text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded"
                    >
                      <p className={cn("leading-relaxed text-foreground/90", !isExpanded && "line-clamp-4")}>
                        {ex.text}
                      </p>
                      <span className="mt-1 inline-block text-[10.5px] font-medium text-primary hover:underline">
                        {isExpanded ? "Show less" : "Show full excerpt"}
                      </span>
                    </button>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-6">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Editable Voice Rules, Terms &amp; Banned Clichés</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="space-y-1">
              <label htmlFor="voice-custom-rules" className="text-[11px] font-medium text-muted-foreground">
                Custom rules (one per line)
              </label>
              <textarea
                id="voice-custom-rules"
                rows={3}
                value={effectiveRulesText}
                onChange={(e) => setRulesText(e.target.value)}
                placeholder="e.g., Prefer 'use' over 'utilize'&#10;State exact sample size N before percentages"
                className="w-full rounded-md border border-input bg-background p-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="voice-locked-terms" className="text-[11px] font-medium text-muted-foreground">
                Locked terminology (comma-separated)
              </label>
              <Input
                id="voice-locked-terms"
                value={effectiveLockedText}
                onChange={(e) => setLockedText(e.target.value)}
                placeholder="subject-grouped CV, AUROC, dysphonia"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="voice-banned" className="text-[11px] font-medium text-muted-foreground">
                Banned clichés (comma-separated)
              </label>
              <Input
                id="voice-banned"
                value={effectiveBannedText}
                onChange={(e) => setBannedText(e.target.value)}
              />
            </div>
            <div className="flex justify-end">
              <Button
                size="sm"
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
                <Save className="h-3.5 w-3.5" />
                Save &amp; Sync Skill
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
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
        "rounded-lg border p-3",
        clamped ? "border-amber-500/40 bg-amber-500/8" : "border-border bg-card"
      )}
    >
      <div className="truncate text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="mt-1 font-mono text-lg font-bold tabular-nums text-foreground">
        {value}
      </div>
      <div className={cn("truncate text-[10.5px]", clamped ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
        {sub}
      </div>
    </div>
  );
}

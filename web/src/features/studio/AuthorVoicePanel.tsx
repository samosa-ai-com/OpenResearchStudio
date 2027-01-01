import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { plural } from "@/lib/labels";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { LocalFsBrowserModal } from "./LocalFsBrowserModal";
import { Field, selectClass } from "./pipeline/Field";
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

/** Who wrote a text, from the one that says most about a person's style to the one that says least. */
const AUTHORS = [
  { tier: "sole_author", label: "I wrote it alone", about: "Counts fully" },
  { tier: "first_author_sections", label: "I wrote some sections", about: "Only those count" },
  { tier: "co_authored_shared", label: "We wrote it together", about: "Counts a little" },
];

const textareaClass =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const summaryClass =
  "w-fit cursor-pointer rounded-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const words = (value: number | undefined) => `${Math.round(value ?? 0)} words`;
const splitTerms = (text: string) =>
  text
    .split(",")
    .map((term) => term.trim())
    .filter(Boolean);

/** One number of the style agents aim for, and the person's own when it was corrected. */
function StyleFact({ label, aim, own }: { label: string; aim: string; own?: string }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums text-foreground">{aim}</dd>
      {own && own !== aim && <dd className="text-xs text-muted-foreground">Yours: {own}</dd>}
    </div>
  );
}

export function AuthorVoicePanel() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [pasting, setPasting] = useState(false);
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
  const [adding, setAdding] = useState(false);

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
    void qc.invalidateQueries({ queryKey: ["studio", "custom-skills"] });
    void qc.invalidateQueries({ queryKey: ["studio", "skill-detail", "lab:my-author-voice"] });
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
      pushToast("Added. Agents use your updated style now.");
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
            ? "Added. Agents use your updated style now."
            : `Added ${okCount} of ${plural(files.length, "text")}`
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
      pushToast("Added. Agents use your updated style now.");
      setSampleTitle("");
      setBrowserOpen(false);
      invalidateAll();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const deleteSampleM = useMutation({
    mutationFn: (sampleId: string) => studioApi.del(`/voice-profile/samples/${sampleId}`),
    onSuccess: () => {
      pushToast("Removed the text");
      invalidateAll();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const patchPrefsM = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      studioApi.patch("/voice-profile", payload),
    onSuccess: () => {
      pushToast("Saved. Agents follow it from now on.");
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
        pushToast(`Added ${plural(res.candidate_rules.length, "rule")}`);
        invalidateAll();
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
    return <div className="h-64 animate-pulse rounded-lg bg-muted/30" aria-busy="true" />;
  }
  if (profileQ.isError || !profile) {
    return (
      <LoadError
        what="your writing style"
        error={profileQ.error}
        onRetry={() => void profileQ.refetch()}
      />
    );
  }

  const samples = profile.samples;
  const rules = rulesText ?? profile.custom_rules.join("\n");
  const banned = bannedText ?? profile.banned_phrases.join(", ");
  const locked = lockedText ?? profile.locked_terms.join(", ");
  const rulesChanged = rulesText !== null || bannedText !== null || lockedText !== null;
  const noSections = tier === "first_author_sections" && selectedSections.length === 0;
  const hedges = Object.entries(rawMetric.hedging_counts ?? {}).slice(0, 6);
  const punctuation = rawMetric.punctuation_per_100w;

  return (
    <div className="space-y-10" data-testid="author-voice-panel">
      <LocalFsBrowserModal
        open={browserOpen}
        onClose={() => setBrowserOpen(false)}
        title="Choose a text you wrote (.pdf, .tex, .md, .txt)"
        onSelect={(item) => {
          if (item.is_dir) {
            pushToast("Please choose a file (.pdf, .tex, .md or .txt)", "destructive");
            return;
          }
          localM.mutate(item.path);
        }}
      />

      <section aria-label="Your texts" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-[60ch] text-sm text-muted-foreground">
            Add texts you wrote, and agents draft in your style. Correct facts and clear sentences
            always come first.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <AgentPromptButton
              prompt={agentPrompts.refineAuthorVoice()}
              label="Refine Voice with Agent"
              testId="ask-agent-refine-voice"
            />
            {samples.length > 0 && (
              <Button aria-expanded={adding} onClick={() => setAdding((was) => !was)}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add a text
              </Button>
            )}
          </div>
        </div>

        {(adding || samples.length === 0) && (
          <div className="space-y-5 rounded-lg border border-border bg-card p-4 md:p-5">
            <h2 className="text-base font-semibold">
              {samples.length === 0 ? "Add your first text" : "Add a text"}
            </h2>
            <fieldset className="space-y-2">
              <legend className="pb-1 text-xs font-medium text-foreground">Who wrote it?</legend>
              {AUTHORS.map(({ tier: value, label, about }) => (
                <label key={value} className="flex w-fit cursor-pointer items-center gap-2.5 text-sm">
                  <input
                    type="radio"
                    name="voice-author"
                    checked={tier === value}
                    onChange={() => setTier(value)}
                    className="accent-primary"
                  />
                  <span>
                    {label} <span className="text-muted-foreground">({about.toLowerCase()})</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {tier === "first_author_sections" && (
              <fieldset>
                <legend className="pb-2 text-xs font-medium text-foreground">
                  Sections you wrote
                </legend>
                <div className="flex flex-wrap gap-x-5 gap-y-1.5">
                  {SECTIONS.map((sec) => (
                    <label
                      key={sec}
                      className="flex cursor-pointer items-center gap-2 text-sm capitalize"
                    >
                      <input
                        type="checkbox"
                        checked={selectedSections.includes(sec)}
                        onChange={() => toggleSection(sec)}
                        className="accent-primary"
                      />
                      {sec}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <Field label="Name (optional)" className="md:max-w-md">
              <Input
                placeholder="e.g., Master's thesis, chapter 3"
                value={sampleTitle}
                onChange={(e) => setSampleTitle(e.target.value)}
              />
            </Field>

            {pasting ? (
              <div className="space-y-3">
                <textarea
                  rows={6}
                  value={sampleText}
                  onChange={(e) => setSampleText(e.target.value)}
                  placeholder="Paste the text here"
                  aria-label="Text you wrote"
                  className={textareaClass}
                />
                <div className="flex items-center gap-4">
                  <Button
                    disabled={!sampleText.trim() || addPasteM.isPending || noSections}
                    onClick={() => addPasteM.mutate()}
                  >
                    {addPasteM.isPending ? "Reading..." : "Add text"}
                  </Button>
                  <TextButton onClick={() => setPasting(false)}>Choose a file instead</TextButton>
                </div>
              </div>
            ) : (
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
                  if (noSections) return;
                  const dropped = Array.from(e.dataTransfer.files);
                  if (dropped.length > 0) void uploadMultipleSamples(dropped);
                }}
                className={cn(
                  "flex flex-wrap items-center gap-x-5 gap-y-3 rounded-lg border-2 border-dashed p-4 text-sm",
                  dragActive ? "border-primary bg-primary/10" : "border-border"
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
                <Button
                  disabled={uploadingFiles || noSections}
                  onClick={() => fileRef.current?.click()}
                >
                  {uploadingFiles ? "Reading..." : "Choose files"}
                </Button>
                <span className="text-muted-foreground">
                  or drop them here (PDF, LaTeX, Markdown, text)
                </span>
                <TextButton
                  disabled={localM.isPending || noSections}
                  onClick={() => setBrowserOpen(true)}
                >
                  Browse the studio&apos;s computer
                </TextButton>
                <TextButton onClick={() => setPasting(true)}>Paste text</TextButton>
              </div>
            )}
          </div>
        )}

        {samples.length > 0 && (
          <ul className="divide-y divide-border border-y border-border">
            {samples.map((sample) => (
              <li key={sample.id} className="flex items-center gap-4 py-3">
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-sm font-medium text-foreground">{sample.title}</h3>
                  <div className="flex flex-wrap items-center gap-x-2">
                    <Tag>
                      {AUTHORS.find((a) => a.tier === sample.authorship_tier)?.label ??
                        sample.authorship_tier.replace(/_/g, " ")}
                    </Tag>
                    <Tag className="tabular-nums">{words(sample.word_count)}</Tag>
                    {sample.authored_sections.length > 0 && (
                      <Tag>{sample.authored_sections.join(", ")}</Tag>
                    )}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove ${sample.title}`}
                  disabled={deleteSampleM.isPending}
                  onClick={() => deleteSampleM.mutate(sample.id)}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {Boolean(rawMetric.sentence_count) && (
        <section aria-labelledby="voice-style-title" className="space-y-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h2 id="voice-style-title" className="text-base font-semibold">
              The style agents aim for
            </h2>
            {sectionKeys.length > 1 && (
              <select
                aria-label="Style of which section"
                value={metricSection}
                onChange={(e) => setMetricSection(e.target.value)}
                className={cn(selectClass, "w-auto capitalize")}
              >
                {sectionKeys.map((key) => (
                  <option key={key} value={key}>
                    {key === "overall" ? "All sections" : key}
                  </option>
                ))}
              </select>
            )}
            {profile.skill_synced && <Status tone="success">Agents use it now</Status>}
          </div>
          <dl className="grid grid-cols-2 gap-x-8 gap-y-4 md:grid-cols-4">
            <StyleFact
              label="Usual sentence"
              aim={words(targetMetric.sentence_len_median)}
              own={words(rawMetric.sentence_len_median)}
            />
            <StyleFact
              label="Sentences vary by"
              aim={words(targetMetric.sentence_len_std)}
              own={words(rawMetric.sentence_len_std)}
            />
            <StyleFact
              label="Usual paragraph"
              aim={`${targetMetric.paragraph_sentences_median ?? 0} sentences`}
              own={`${rawMetric.paragraph_sentences_median ?? 0} sentences`}
            />
            <StyleFact
              label="Says “we”"
              aim={`${Math.round((targetMetric.active_we_ratio ?? 0) * 100)}%`}
            />
          </dl>

          <div className="space-y-3 text-sm">
            {profile.filtered_out_flaws.length > 0 && (
              <details>
                <summary className={summaryClass}>
                  {plural(profile.filtered_out_flaws.length, "habit")} agents will not copy
                </summary>
                <ul className="mt-2 max-w-[80ch] space-y-3 pl-4">
                  {profile.filtered_out_flaws.map((flaw, idx) => (
                    <li key={`${flaw.kind}-${idx}`}>
                      <p className="text-foreground">{flaw.message}</p>
                      {flaw.snippet && (
                        <p className="truncate text-muted-foreground">“{flaw.snippet}”</p>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {allExemplars.length > 0 && (
              <details>
                <summary className={summaryClass}>
                  {plural(allExemplars.length, "paragraph")} of yours used as an example
                </summary>
                <ul className="mt-2 max-w-[80ch] space-y-4 pl-4">
                  {allExemplars.map((ex) => (
                    <li key={ex.id} className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-foreground">{ex.text}</p>
                        <div className="flex flex-wrap items-center gap-x-2">
                          <Tag className="capitalize">{ex.section}</Tag>
                          <Tag>{ex.sample_title}</Tag>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Do not use this paragraph from ${ex.sample_title}`}
                        disabled={patchPrefsM.isPending}
                        onClick={() =>
                          patchPrefsM.mutate({
                            disabled_exemplar_ids: [...profile.disabled_exemplar_ids, ex.id],
                          })
                        }
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <details>
              <summary className={summaryClass}>More numbers</summary>
              <dl className="mt-2 grid w-fit grid-cols-[auto_auto] gap-x-6 gap-y-1 pl-4">
                <dt className="text-muted-foreground">Careful words you use</dt>
                <dd>{hedges.map(([word, n]) => `${word} (${n})`).join(", ") || "None found"}</dd>
                <dt className="text-muted-foreground">In 100 words</dt>
                <dd className="tabular-nums">
                  {punctuation?.commas ?? 0} commas, {punctuation?.semicolons ?? 0} semicolons,{" "}
                  {punctuation?.colons ?? 0} colons, {punctuation?.parentheses ?? 0} brackets,{" "}
                  {punctuation?.em_dashes ?? 0} dashes
                </dd>
              </dl>
            </details>
          </div>
        </section>
      )}

      <section aria-labelledby="voice-rules-title" className="space-y-4">
        <h2 id="voice-rules-title" className="text-base font-semibold">
          Your rules
        </h2>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Rules, one per line" className="md:row-span-2">
            <textarea
              rows={5}
              value={rules}
              onChange={(e) => setRulesText(e.target.value)}
              placeholder="e.g., Prefer 'use' over 'utilize'"
              className={textareaClass}
            />
          </Field>
          <Field label="Terms to keep as they are, separated by commas">
            <Input
              value={locked}
              onChange={(e) => setLockedText(e.target.value)}
              placeholder="e.g., AUROC, dysphonia"
            />
          </Field>
          <Field label="Phrases to avoid, separated by commas">
            <Input value={banned} onChange={(e) => setBannedText(e.target.value)} />
          </Field>
        </div>
        <Button
          variant="outline"
          disabled={!rulesChanged || patchPrefsM.isPending}
          onClick={() =>
            patchPrefsM.mutate({
              custom_rules: rules
                .split("\n")
                .map((rule) => rule.trim())
                .filter(Boolean),
              locked_terms: splitTerms(locked),
              banned_phrases: splitTerms(banned),
            })
          }
        >
          Save rules
        </Button>
      </section>

      <section aria-labelledby="voice-learn-title" className="space-y-3">
        <h2 id="voice-learn-title" className="text-base font-semibold">
          Learn from your edits
        </h2>
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Learn from edits in"
            value={learnProject}
            onChange={(e) => setLearnProject(e.target.value)}
            className={cn(selectClass, "w-auto max-w-full")}
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.slug}>
                {p.name}
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            disabled={learnM.isPending}
            onClick={() => learnM.mutate(false)}
            data-testid="scan-edit-diffs-btn"
          >
            {learnM.isPending ? "Looking..." : "Look for patterns"}
          </Button>
        </div>
        {diffScan && diffScan.candidate_rules.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No pattern yet in {plural(diffScan.commits_scanned, "edit")}. Correct a few drafts, then
            look again.
          </p>
        )}
        {diffScan && diffScan.candidate_rules.length > 0 && (
          <div className="space-y-3">
            <ul className="max-w-[80ch] divide-y divide-border border-y border-border text-sm">
              {diffScan.candidate_rules.map((rule) => (
                <li key={rule.id} className="py-2">
                  {rule.rule}
                </li>
              ))}
            </ul>
            {diffScan.diff_snippets.length > 0 && (
              <details className="text-sm">
                <summary className={summaryClass}>Show the edits behind this</summary>
                <ul className="mt-2 max-w-[80ch] space-y-3 pl-4">
                  {diffScan.diff_snippets.slice(0, 3).map((edit, idx) => (
                    <li key={idx}>
                      <p className="text-xs text-muted-foreground">{edit.file}</p>
                      <p className="text-danger">
                        <del className="no-underline">− {edit.before}</del>
                      </p>
                      <p className="text-success">
                        <ins className="no-underline">+ {edit.after}</ins>
                      </p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {diffScan.applied ? (
              <Status tone="success">Added to your rules</Status>
            ) : (
              <Button disabled={learnM.isPending} onClick={() => learnM.mutate(true)}>
                Add {plural(diffScan.candidate_rules.length, "rule")}
              </Button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

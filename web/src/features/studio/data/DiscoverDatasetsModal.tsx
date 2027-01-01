import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ExternalLink, Search } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { FullscreenModal } from "@/components/ui/FullscreenModal";
import { Input } from "@/components/ui/input";
import { Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { plural } from "@/lib/labels";
import { moveAndSelect } from "@/lib/moveFocus";
import { safeExternalHref } from "@/lib/urls";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { studioApi } from "../studioApi";

interface DiscoveredDataset {
  source: string;
  dataset_id: string;
  title: string;
  doi?: string;
  license?: string;
  downloads?: number;
  url: string;
}

interface MinedPaperRef {
  title: string;
  year: number | null;
  venue: string;
  doi: string | null;
  pmid: string | null;
  citation_count: number;
  publisher_url: string;
  from_saved_library: boolean;
  code_urls: string[];
  code_url_detected: boolean;
  metric_snippets: string[];
}

interface MinedDatasetCandidate {
  dataset_key: string;
  name: string;
  registry: string;
  url: string | null;
  access_type: "open" | "open_account" | "credentialed" | "unverified" | string;
  modality: string;
  source_confidence: string;
  lookup_query: string;
  papers: MinedPaperRef[];
  paper_count: number;
  total_citations: number;
  code_available_papers: number;
  comparison_note: string;
}

interface MinedLiteratureResponse {
  topic: string;
  queries_run: string[];
  papers_analyzed: number;
  saved_papers_scanned: number;
  papers_with_datasets: number;
  datasets: MinedDatasetCandidate[];
  errors: Array<{ source: string; error: string }>;
}

const ACCESS_BADGE_MAP: Record<string, { label: string; variant: "success" | "warning" | "neutral" }> = {
  open: { label: "Open Download", variant: "success" },
  open_account: { label: "Account Required", variant: "warning" },
  credentialed: { label: "Credentialed DUA", variant: "neutral" },
  unverified: { label: "Verify URL", variant: "neutral" },
};

export interface DiscoverDatasetsModalProps {
  open: boolean;
  slug?: string;
  onClose: () => void;
}

export function DiscoverDatasetsModal({ open, slug, onClose }: DiscoverDatasetsModalProps) {
  const [discoverTab, setDiscoverTab] = useState<"literature" | "repos">("literature");
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [discoverResults, setDiscoverResults] = useState<DiscoveredDataset[]>([]);
  const [discoverErrors, setDiscoverErrors] = useState<Array<{ source: string; error: string }>>([]);
  const [minedData, setMinedData] = useState<MinedLiteratureResponse | null>(null);
  const [expandedMinedKey, setExpandedMinedKey] = useState<string | null>(null);

  const discoverM = useMutation({
    mutationFn: () =>
      studioApi.post<{
        topic: string;
        candidates: DiscoveredDataset[];
        errors: Array<{ source: string; error: string }>;
      }>("/datasets/discover", { query: discoverQuery.trim(), limit_per_source: 4 }),
    onSuccess: (res) => {
      setDiscoverResults(res.candidates ?? []);
      setDiscoverErrors(res.errors ?? []);
      pushToast(`Found ${plural((res.candidates ?? []).length, "candidate open dataset")}`);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const mineLitM = useMutation({
    mutationFn: (opts: { query: string; includeSavedOnly?: boolean }) =>
      studioApi.post<MinedLiteratureResponse>("/datasets/mine-literature", {
        query: opts.includeSavedOnly ? "" : opts.query.trim(),
        project_id: slug ?? null,
        include_saved_papers: true,
        limit_per_source: 8,
      }),
    onSuccess: (res) => {
      setMinedData(res);
      pushToast(
        `Scanned ${plural(res.papers_analyzed, "paper")} · found ${plural(res.datasets.length, "benchmark dataset")}`
      );
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <FullscreenModal
      open={open}
      title="Discover Open Datasets (From Similar Papers & Repositories)"
      onClose={onClose}
      bodyClassName="ors-scroll overflow-y-auto p-5"
    >
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            onKeyDown={moveAndSelect}
            aria-label="Dataset discovery mode"
            className="inline-flex rounded-lg border border-border bg-muted p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              id="discover-tab-literature"
              aria-controls="discover-panel-literature"
              aria-selected={discoverTab === "literature"}
              tabIndex={discoverTab === "literature" ? 0 : -1}
              onClick={() => setDiscoverTab("literature")}
              className={cn(
                "rounded-md px-3 py-1 font-medium transition-colors",
                discoverTab === "literature"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              From Similar Papers (Benchmark Mining)
            </button>
            <button
              type="button"
              role="tab"
              id="discover-tab-repos"
              aria-controls="discover-panel-repos"
              aria-selected={discoverTab === "repos"}
              tabIndex={discoverTab === "repos" ? 0 : -1}
              onClick={() => setDiscoverTab("repos")}
              className={cn(
                "rounded-md px-3 py-1 font-medium transition-colors",
                discoverTab === "repos"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              Direct Repositories (Zenodo / HF / OpenML)
            </button>
          </div>
          <AgentPromptButton
            prompt={agentPrompts.mineLiteratureDatasets(slug)}
            label="Ask Agent to Mine Benchmarks"
            size="xs"
            variant="outline"
          />
        </div>

        {discoverTab === "literature" ? (
          <div
            role="tabpanel"
            id="discover-panel-literature"
            aria-labelledby="discover-tab-literature"
            className="space-y-3"
          >
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (discoverQuery.trim() || slug) {
                  mineLitM.mutate({ query: discoverQuery });
                }
              }}
            >
              <Input
                value={discoverQuery}
                onChange={(e) => setDiscoverQuery(e.target.value)}
                placeholder="Topic e.g. Parkinson voice classification, EEG seizure detection, sleep staging..."
                className="min-w-[240px] flex-1"
              />
              <Button
                type="submit"
                size="sm"
                disabled={mineLitM.isPending || (!discoverQuery.trim() && !slug)}
              >
                <Search className="h-3.5 w-3.5" />
                {mineLitM.isPending ? "Mining..." : "Mine Similar Papers"}
              </Button>
              {slug && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={mineLitM.isPending}
                  onClick={() => mineLitM.mutate({ query: "", includeSavedOnly: true })}
                >
                  Mine Saved Project Papers
                </Button>
              )}
            </form>

            {minedData && (
              <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground tabular-nums">
                <span>
                  Analyzed <strong className="text-foreground">{minedData.papers_analyzed}</strong> papers
                  {minedData.saved_papers_scanned > 0
                    ? ` (${minedData.saved_papers_scanned} from saved library)`
                    : ""}
                </span>
                <span>
                  · <strong className="text-foreground">{minedData.papers_with_datasets}</strong> mentioned datasets
                </span>
                <span>
                  · <strong className="text-foreground">{minedData.datasets.length}</strong> unique benchmarks
                </span>
              </div>
            )}

            {mineLitM.isError && (
              <div className="rounded-md border border-danger-fill/40 bg-danger-fill/10 px-3 py-2 text-xs text-danger">
                {mineLitM.error instanceof Error
                  ? mineLitM.error.message
                  : "Failed to mine similar papers."}
              </div>
            )}

            {minedData && minedData.errors.length > 0 && (
              <div className="flex flex-wrap gap-2 text-xs text-warning">
                {minedData.errors.map((err, idx) => (
                  <span key={`${err.source}-${idx}`}>
                    {err.source}: {err.error}
                  </span>
                ))}
              </div>
            )}

            {minedData && minedData.datasets.length > 0 ? (
              <div className="space-y-2.5">
                {minedData.datasets.map((ds) => {
                  const accessMeta = ACCESS_BADGE_MAP[ds.access_type] ?? ACCESS_BADGE_MAP.unverified;
                  const expanded = expandedMinedKey === ds.dataset_key;
                  const benchmarkPrompt = [
                    `Download and register the literature-mined benchmark dataset "${ds.name}" (${ds.registry}) into OpenResearchStudio${slug ? ` project \`${slug}\`` : ""}.`,
                    ds.url ? `- Official URL: ${ds.url}` : `- Verify official download URL for: ${ds.lookup_query}`,
                    `- Access tier: \`${ds.access_type}\` | Used by ${ds.paper_count} similar paper(s) (${ds.total_citations} total citations).`,
                    "1. Load skill `ors:baseline-comparison-and-replication` via `studio__skills_load`.",
                    "2. Verify license and run `studio__scan_phi` before registering with `studio__link_local_dataset`.",
                    "3. Record prior studies in `protocol/baseline_comparison.md` (Tier 1 direct re-run if code is reproducible, Tier 2 faithful re-implementation, or Tier 3 audited reported-number comparison disclosing exact split/leakage differences).",
                  ].join("\n");

                  return (
                    <div
                      key={ds.dataset_key}
                      className="rounded-lg border border-border bg-card p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {(() => {
                              const href = safeExternalHref(ds.url);
                              return href ? (
                                <a
                                  href={href}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-semibold text-foreground hover:text-primary hover:underline"
                                >
                                  <span>{ds.name}</span>
                                  <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                                </a>
                              ) : (
                                <span className="font-semibold text-foreground">{ds.name}</span>
                              );
                            })()}
                            <Tag>{ds.registry}</Tag>
                            <Status tone={accessMeta.variant}>{accessMeta.label}</Status>
                            {ds.modality && ds.modality !== "unknown" && <Tag>{ds.modality}</Tag>}
                          </div>
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            {ds.comparison_note}
                          </p>
                          <button
                            type="button"
                            onClick={() => setExpandedMinedKey(expanded ? null : ds.dataset_key)}
                            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                          >
                            {expanded ? (
                              <ChevronDown className="h-3 w-3" />
                            ) : (
                              <ChevronRight className="h-3 w-3" />
                            )}
                            Used by {plural(ds.paper_count, "similar paper")} ·{" "}
                            {ds.total_citations.toLocaleString()} citations
                          </button>
                        </div>
                        <AgentPromptButton
                          prompt={benchmarkPrompt}
                          label="Copy Download & Benchmark Prompt"
                          size="xs"
                          variant="secondary"
                        />
                      </div>

                      {expanded && (
                        <div className="mt-2.5 space-y-2 border-t border-border/60 pt-2.5">
                          {ds.papers.map((p, idx) => (
                            <div
                              key={`${p.doi ?? p.title}-${idx}`}
                              className="space-y-1 rounded border border-border/60 bg-muted/20 p-2 text-xs"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                {(() => {
                                  const href = safeExternalHref(p.publisher_url);
                                  return href ? (
                                    <a
                                      href={href}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="font-medium text-foreground hover:text-primary hover:underline"
                                    >
                                      {p.title}
                                    </a>
                                  ) : (
                                    <span className="font-medium text-foreground">{p.title}</span>
                                  );
                                })()}
                                {p.year && <span className="text-muted-foreground">({p.year})</span>}
                                {p.from_saved_library && <Tag>Saved library</Tag>}
                                {p.code_url_detected && <Tag>Code linked</Tag>}
                                <span className="text-muted-foreground tabular-nums">
                                  {p.citation_count} cites
                                </span>
                              </div>
                              {p.metric_snippets.length > 0 && (
                                <p className="italic text-muted-foreground">
                                  &ldquo;{p.metric_snippets[0]}&rdquo;
                                </p>
                              )}
                              {p.code_urls.length > 0 && (
                                <div className="flex flex-wrap gap-2">
                                  {p.code_urls.map((cu) => (
                                    <a
                                      key={cu}
                                      href={safeExternalHref(cu)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="font-mono text-xs text-primary hover:underline"
                                    >
                                      {cu}
                                    </a>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : mineLitM.isSuccess ? (
              <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                No open benchmark datasets matched those papers. Try broader keywords or switch to Direct Repositories.
              </p>
            ) : (
              <p className="rounded-md border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                Enter a research topic{slug ? " or click Mine Saved Project Papers" : ""} to discover benchmark datasets used by similar peer-reviewed studies.
              </p>
            )}
          </div>
        ) : (
          <div
            role="tabpanel"
            id="discover-panel-repos"
            aria-labelledby="discover-tab-repos"
            className="space-y-3"
          >
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (discoverQuery.trim()) discoverM.mutate();
              }}
            >
              <Input
                value={discoverQuery}
                onChange={(e) => setDiscoverQuery(e.target.value)}
                placeholder="Search e.g. gait kinematics, EEG sleep, parkinson voice..."
                className="min-w-[220px] flex-1"
              />
              <Button
                type="submit"
                size="sm"
                disabled={!discoverQuery.trim() || discoverM.isPending}
              >
                <Search className="h-3.5 w-3.5" />
                {discoverM.isPending ? "Searching..." : "Discover"}
              </Button>
            </form>

            {discoverM.isError && (
              <div className="rounded-md border border-danger-fill/40 bg-danger-fill/10 px-3 py-2 text-xs text-danger">
                {discoverM.error instanceof Error
                  ? discoverM.error.message
                  : "Failed to search open repositories."}
              </div>
            )}

            {discoverErrors.length > 0 && (
              <div className="flex flex-wrap gap-2 text-xs text-warning">
                {discoverErrors.map((err, idx) => (
                  <span key={`${err.source}-${idx}`}>
                    {err.source}: {err.error}
                  </span>
                ))}
              </div>
            )}

            {discoverResults.length > 0 ? (
              <div className="space-y-2">
                {discoverResults.map((cand) => {
                  const downloadPrompt = [
                    `Download and register the open dataset "${cand.title}" from ${cand.source} into OpenResearchStudio${slug ? ` project \`${slug}\`` : ""}.`,
                    `- URL: ${cand.url}`,
                    cand.doi ? `- DOI: ${cand.doi}` : "",
                    "1. Verify license and check for PHI headers before linking or registering.",
                    "2. Download into an approved local directory and register via `studio__link_local_dataset` (tier: `public`).",
                  ]
                    .filter(Boolean)
                    .join("\n");
                  return (
                    <div
                      key={`${cand.source}:${cand.dataset_id}`}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Tag className="capitalize">{cand.source}</Tag>
                          {(() => {
                            const href = safeExternalHref(cand.url);
                            return href ? (
                              <a
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex min-w-0 items-center gap-1 font-medium text-foreground hover:text-primary hover:underline"
                              >
                                <span className="truncate">{cand.title}</span>
                                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                              </a>
                            ) : (
                              <span className="truncate font-medium text-foreground">
                                {cand.title}
                              </span>
                            );
                          })()}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
                          {cand.license && <span>License: {cand.license}</span>}
                          {typeof cand.downloads === "number" && (
                            <span>{cand.downloads.toLocaleString()} downloads</span>
                          )}
                          {cand.doi && <span className="font-mono">{cand.doi}</span>}
                        </div>
                      </div>
                      <AgentPromptButton
                        prompt={downloadPrompt}
                        label="Copy Download Prompt"
                        size="xs"
                        variant="secondary"
                      />
                    </div>
                  );
                })}
              </div>
            ) : discoverM.isSuccess ? (
              <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                No matching open datasets returned. Try broader keywords.
              </p>
            ) : (
              <p className="rounded-md border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                Search Zenodo, Hugging Face, and OpenML for public datasets ready to download and register.
              </p>
            )}
          </div>
        )}
      </div>
    </FullscreenModal>
  );
}

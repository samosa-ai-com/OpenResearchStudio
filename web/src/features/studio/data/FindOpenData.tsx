import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { factLinkClass, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { safeExternalHref } from "@/lib/urls";
import { joinWords, plural } from "@/lib/labels";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { Field } from "../pipeline/Field";
import { studioApi } from "../studioApi";
import { accessLabel, archivePrompt, benchmarkPrompt, sourceLabel } from "./helpers";
import type {
  DiscoveredDataset,
  MinedLiteratureResponse,
} from "./types";

export function FindOpenData({ slug }: { slug?: string }) {
  const [tab, setTab] = useState<"literature" | "repos">("literature");
  const [query, setQuery] = useState("");
  const [discoverResults, setDiscoverResults] = useState<DiscoveredDataset[]>([]);
  const [discoverErrors, setDiscoverErrors] = useState<Array<{ source: string; error: string }>>([]);
  const [minedData, setMinedData] = useState<MinedLiteratureResponse | null>(null);

  const discoverM = useMutation({
    mutationFn: () =>
      studioApi.post<{
        topic: string;
        candidates: DiscoveredDataset[];
        errors: Array<{ source: string; error: string }>;
      }>("/datasets/discover", { query: query.trim(), limit_per_source: 4 }),
    onSuccess: (res) => {
      setDiscoverResults(res.candidates ?? []);
      setDiscoverErrors(res.errors ?? []);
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
    onSuccess: (res) => setMinedData(res),
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const pending = tab === "literature" ? mineLitM.isPending : discoverM.isPending;

  const search = () => {
    if (!query.trim() || pending) return;
    if (tab === "literature") mineLitM.mutate({ query });
    else discoverM.mutate();
  };

  const errors = tab === "literature" ? (minedData?.errors ?? []) : discoverErrors;
  const failedSources = joinWords(errors.map((e) => sourceLabel(e.source)));

  return (
      <Fold
        title="Find open data"
        hint="from similar papers or public archives"
        className="border-t border-border pt-5"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              onKeyDown={moveAndSelect}
              aria-label="Where to look"
              className="inline-flex rounded-lg border border-border bg-muted p-0.5 text-xs"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === "literature"}
                tabIndex={tab === "literature" ? 0 : -1}
                onClick={() => setTab("literature")}
                className={cn(
                  "rounded-md px-3 py-1 font-medium transition-colors",
                  tab === "literature"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                Similar papers
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "repos"}
                tabIndex={tab === "repos" ? 0 : -1}
                onClick={() => setTab("repos")}
                className={cn(
                  "rounded-md px-3 py-1 font-medium transition-colors",
                  tab === "repos"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                Public archives
              </button>
            </div>
            <AgentPromptButton
              prompt={agentPrompts.mineLiteratureDatasets(slug)}
              label="Ask your agent to search"
            />
          </div>

          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              search();
            }}
          >
            <Field label="Topic" className="min-w-52 flex-1 md:max-w-sm">
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="For example sleep staging"
              />
            </Field>
            <Button
              type="submit"
              size="sm"
              className="h-9"
              disabled={!query.trim() || pending}
            >
              {pending ? "Searching..." : "Search"}
            </Button>
            {slug && tab === "literature" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9"
                disabled={mineLitM.isPending}
                onClick={() => mineLitM.mutate({ query: "", includeSavedOnly: true })}
              >
                Use this project&apos;s papers
              </Button>
            )}
          </form>

          {errors.length > 0 && (
            <div className="space-y-1">
              <p className="text-sm text-warning">{failedSources} did not answer.</p>
              <Fold title="What they said">
                <ul className="divide-y divide-border">
                  {errors.map((err, idx) => (
                    <li key={`${err.source}-${idx}`} className="py-2 text-sm text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {sourceLabel(err.source)}:
                      </span>{" "}
                      {err.error}
                    </li>
                  ))}
                </ul>
              </Fold>
            </div>
          )}

          {tab === "literature" ? (
            minedData && minedData.datasets.length > 0 ? (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground tabular-nums">
                  {plural(minedData.datasets.length, "dataset")} in{" "}
                  {plural(minedData.papers_analyzed, "paper")}
                </p>
                <ul className="divide-y divide-border">
                  {minedData.datasets.map((ds) => (
                    <li
                      key={ds.dataset_key}
                      className="flex items-start justify-between gap-3 py-3"
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="text-sm">
                          {safeExternalHref(ds.url) ? (
                            <a
                              href={safeExternalHref(ds.url)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={cn(factLinkClass, "gap-1")}
                            >
                              <span className="break-words">{ds.name}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                            </a>
                          ) : (
                            <span className="font-medium text-foreground">{ds.name}</span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <Tag>{ds.registry}</Tag>
                          <Tag>{accessLabel(ds.access_type)}</Tag>
                          {ds.modality && ds.modality !== "unknown" && (
                            <Tag>{ds.modality}</Tag>
                          )}
                        </div>
                        <Fold
                          title={`Used in ${plural(ds.paper_count, "paper")}`}
                          hint={`${ds.total_citations.toLocaleString()} citations`}
                        >
                          <ul className="divide-y divide-border">
                            {ds.papers.map((paper, idx) => (
                              <li
                                key={`${paper.doi ?? paper.title}-${idx}`}
                                className="space-y-1 py-2 text-sm"
                              >
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                  {safeExternalHref(paper.publisher_url) ? (
                                    <a
                                      href={safeExternalHref(paper.publisher_url)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className={factLinkClass}
                                    >
                                      {paper.title}
                                    </a>
                                  ) : (
                                    <span className="font-medium text-foreground">
                                      {paper.title}
                                    </span>
                                  )}
                                  {paper.year && <Tag>{paper.year}</Tag>}
                                  {paper.from_saved_library && <Tag>in your library</Tag>}
                                  {paper.code_url_detected && <Tag>has code</Tag>}
                                </div>
                                {paper.metric_snippets.length > 0 && (
                                  <p className="text-sm italic text-muted-foreground">
                                    &ldquo;{paper.metric_snippets[0]}&rdquo;
                                  </p>
                                )}
                                {paper.code_urls.length > 0 && (
                                  <div className="flex flex-wrap gap-2">
                                    {paper.code_urls.map((codeUrl) => {
                                      const safeCode = safeExternalHref(codeUrl);
                                      return safeCode ? (
                                        <a
                                          key={codeUrl}
                                          href={safeCode}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className={cn(factLinkClass, "break-all")}
                                        >
                                          {codeUrl}
                                        </a>
                                      ) : null;
                                    })}
                                  </div>
                                )}
                              </li>
                            ))}
                          </ul>
                        </Fold>
                      </div>
                      <AgentPromptButton
                        prompt={benchmarkPrompt(ds, slug)}
                        label="Ask your agent to get it"
                        size="xs"
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ) : mineLitM.isSuccess ? (
              <p className="text-sm text-muted-foreground">
                Nothing found. Try a broader topic.
              </p>
            ) : null
          ) : discoverResults.length > 0 ? (
            <ul className="divide-y divide-border">
              {discoverResults.map((cand) => (
                <li
                  key={`${cand.source}:${cand.dataset_id}`}
                  className="flex items-start justify-between gap-3 py-3"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="text-sm">
                      {safeExternalHref(cand.url) ? (
                        <a
                          href={safeExternalHref(cand.url)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={cn(factLinkClass, "gap-1")}
                        >
                          <span className="break-words">{cand.title}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                        </a>
                      ) : (
                        <span className="font-medium text-foreground">{cand.title}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Tag>{sourceLabel(cand.source)}</Tag>
                      {cand.license && <Tag>{cand.license}</Tag>}
                      {typeof cand.downloads === "number" && (
                        <Tag>{cand.downloads.toLocaleString()} downloads</Tag>
                      )}
                      {cand.doi && <Tag className="break-all font-mono">{cand.doi}</Tag>}
                    </div>
                  </div>
                  <AgentPromptButton
                    prompt={archivePrompt(cand, slug)}
                    label="Ask your agent to get it"
                    size="xs"
                  />
                </li>
              ))}
            </ul>
          ) : discoverM.isSuccess ? (
            <p className="text-sm text-muted-foreground">
              Nothing found. Try a broader topic.
            </p>
          ) : null}
          <Link to="/servers?category=data" className={cn(factLinkClass, "text-sm")}>
            Connect a data source
          </Link>
        </div>
      </Fold>
  );
}

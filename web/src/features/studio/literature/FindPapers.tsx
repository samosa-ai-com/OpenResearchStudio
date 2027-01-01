import { useMemo, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { joinWords, plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { safeExternalHref } from "@/lib/urls";
import { studioApi } from "../studioApi";
import {
  buildQueuedSet,
  buildSavedSet,
  errorSourceLabel,
  hasPaperKey,
  useAllPapers,
  useLiteratureRefresh,
  usePaywallQueue,
} from "./helpers";
import type { SearchPaperResult, SearchResponse } from "./types";

function FoundRow({
  slug,
  paper: r,
  saved,
  queued,
  onFocusList,
}: {
  slug: string;
  paper: SearchPaperResult;
  saved: boolean;
  queued: boolean;
  onFocusList: () => void;
}) {
  const refresh = useLiteratureRefresh(slug);
  const url = r.publisher_url || (r.doi ? `https://doi.org/${r.doi}` : r.oa_pdf_url || "");

  const focusIfGone = () => {
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) onFocusList();
  };

  const saveM = useMutation({
    mutationFn: () =>
      studioApi.post(`/projects/${slug}/papers`, {
        title: r.title,
        authors: r.authors ?? [],
        year: r.year ?? null,
        venue: r.venue ?? "",
        doi: r.doi ?? null,
        pmid: r.pmid ?? null,
        arxiv_id: r.arxiv_id ?? null,
        abstract: r.abstract ?? "",
        source_db: r.source_db ?? "openalex",
        oa_pdf_url: r.oa_pdf_url ?? null,
        purpose: "core-cited",
      }),
    onSuccess: async () => {
      await refresh();
      focusIfGone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const queueM = useMutation({
    mutationFn: () =>
      studioApi.post(`/projects/${slug}/paywall-queue`, {
        items: [
          {
            title: r.title,
            authors: r.authors ?? [],
            doi: r.doi ?? null,
            publisher_url: url,
            priority: 2,
          },
        ],
      }),
    onSuccess: async () => {
      await refresh();
      focusIfGone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-60 space-y-1.5">
        {safeExternalHref(url) ? (
          <a
            href={safeExternalHref(url)}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(factLinkClass, "break-words text-sm font-medium text-foreground")}
          >
            {r.title}
          </a>
        ) : (
          <span className="break-words text-sm font-medium text-foreground">{r.title}</span>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {r.venue && <Tag>{r.venue}</Tag>}
          {typeof r.year === "number" && <Tag>{r.year}</Tag>}
          <Tag>{r.is_oa ? "Free PDF" : "Behind a paywall"}</Tag>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {saved ? (
          <span className="text-sm text-muted-foreground">Saved</span>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`Save ${r.title}`}
            disabled={saveM.isPending}
            onClick={() => saveM.mutate()}
          >
            {saveM.isPending ? "Saving..." : "Save"}
          </Button>
        )}
        {!r.is_oa &&
          (queued ? (
            <span className="text-sm text-muted-foreground">In missing PDFs</span>
          ) : (
            <TextButton disabled={queueM.isPending} onClick={() => queueM.mutate()}>
              Add to missing PDFs
            </TextButton>
          ))}
      </div>
    </li>
  );
}

export function FindPapers({ slug }: { slug: string }) {
  const [query, setQuery] = useState("");
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [showAll, setShowAll] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  const allQ = useAllPapers(slug);
  const paywallQ = usePaywallQueue(slug);
  const savedSet = useMemo(
    () => buildSavedSet(allQ.data?.papers ?? []),
    [allQ.data?.papers]
  );
  const queuedSet = useMemo(
    () => buildQueuedSet(paywallQ.data?.items ?? []),
    [paywallQ.data?.items]
  );

  const searchM = useMutation({
    mutationFn: () =>
      studioApi.post<SearchResponse>("/literature/search", {
        query,
        limit_per_source: 20,
      }),
    onSuccess: (data) => {
      setResponse(data);
      setShowAll(false);
    },
    onError: () => {
      setResponse(null);
      setShowAll(false);
    },
  });

  const focusList = () => listRef.current?.focus();
  const closeResults = () => {
    setResponse(null);
    setShowAll(false);
    inputRef.current?.focus();
  };

  const papers = response?.papers ?? [];
  const errors = response?.errors ?? [];
  const errorNames = errors.map((item) => errorSourceLabel(item.source));
  const shown = showAll ? papers : papers.slice(0, 10);
  const remaining = Math.max(0, papers.length - 10);

  return (
    <section aria-label="Find papers on the internet" className="space-y-3">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim() && !searchM.isPending) searchM.mutate();
        }}
      >
        <Input
          ref={inputRef}
          aria-label="Find papers"
          placeholder="A topic, a title or a DOI"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="min-w-0 flex-1 basis-60"
        />
        <Button type="submit" disabled={!query.trim() || searchM.isPending}>
          {searchM.isPending ? "Searching..." : "Search"}
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        Your words go to OpenAlex, Europe PMC, arXiv and Crossref.
      </p>

      {searchM.isError && !response && (
        <LoadError
          what="the results"
          error={searchM.error}
          onRetry={() => {
            if (query.trim()) searchM.mutate();
          }}
        />
      )}

      {response && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {papers.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing found. Try other words.</p>
              ) : (
                <p className="text-sm tabular-nums">{plural(papers.length, "paper")} found</p>
              )}
              {errorNames.length > 0 && (
                <Status tone="warning">No answer from {joinWords(errorNames)}.</Status>
              )}
            </div>
            <TextButton onClick={closeResults}>Close the results</TextButton>
          </div>
          {papers.length > 0 && (
            <>
              <ul
                ref={listRef}
                tabIndex={-1}
                aria-label="Found papers"
                className="divide-y divide-border border-y border-border focus:outline-none"
              >
                {shown.map((r, i) => (
                  <FoundRow
                    key={`${r.doi ?? r.title}-${i}`}
                    slug={slug}
                    paper={r}
                    saved={hasPaperKey(savedSet, r.doi, r.title)}
                    queued={hasPaperKey(queuedSet, r.doi, r.title)}
                    onFocusList={focusList}
                  />
                ))}
              </ul>
              {!showAll && remaining > 0 && (
                <div className="pt-1">
                  <TextButton onClick={() => setShowAll(true)}>
                    Show {remaining} more
                  </TextButton>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

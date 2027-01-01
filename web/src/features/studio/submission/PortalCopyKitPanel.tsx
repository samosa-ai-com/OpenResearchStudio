import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { copyRichTextToClipboard, copyToClipboard } from "@/lib/clipboard";
import { plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { ProjectFileLink } from "../AutoLinkProjectFiles";
import { studioApi } from "../studioApi";

export type CopyFormat = "plain" | "html" | "latex";

export interface PortalFieldFormats {
  found: boolean;
  plain: string;
  html: string;
  latex: string;
}

export interface PortalAuthor {
  name: string;
  affiliation?: string;
  orcid?: string;
  email?: string;
  corresponding?: boolean;
}

export interface PortalDeclaration extends PortalFieldFormats {
  key: string;
  label: string;
  source: string | null;
}

export interface PortalKitResponse {
  project_slug: string;
  target_journal: {
    id: string;
    name: string;
    short_name: string;
    abstract_max_words: number | null;
  } | null;
  manuscript_source: string | null;
  fields: {
    title: PortalFieldFormats & { char_count: number };
    running_title: PortalFieldFormats & { char_count: number; recommended_max_chars: number };
    authors: PortalFieldFormats & { count: number; authors_list: PortalAuthor[] };
    abstract: PortalFieldFormats & {
      word_count: number;
      word_limit: number | null;
      within_limit: boolean | null;
    };
    keywords: PortalFieldFormats & { count: number; items: string[] };
    cover_letter: PortalFieldFormats & { source: string | null; word_count: number };
  };
  declarations: PortalDeclaration[];
  populated_count: number;
  total_fields_count: number;
}

const FORMAT_LABELS: Record<CopyFormat, string> = {
  plain: "Plain Text",
  html: "Rich HTML",
  latex: "LaTeX",
};

function CopyTripletButtons({
  id,
  label,
  field,
  defaultFormat,
  copiedKey,
  onCopy,
}: {
  id: string;
  label: string;
  field: PortalFieldFormats;
  defaultFormat: CopyFormat;
  copiedKey: string | null;
  onCopy: (key: string, label: string, format: CopyFormat, field: PortalFieldFormats) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  if (!field.found) return null;
  const primaryKey = `${id}:${defaultFormat}`;
  const isCopied = copiedKey === primaryKey || (copiedKey?.startsWith(`${id}:`) ?? false);
  const shortLabel = defaultFormat === "html" ? "Rich" : defaultFormat === "latex" ? "LaTeX" : "Plain";

  return (
    <div ref={wrapRef} className="relative inline-flex items-center">
      <div className="inline-flex items-center overflow-hidden rounded-md border border-border">
        <Button
          type="button"
          size="sm"
          variant="default"
          className="h-7 gap-1 rounded-none px-2.5 text-xs"
          aria-label={`Copy ${label} as ${FORMAT_LABELS[defaultFormat]}`}
          onClick={() => onCopy(primaryKey, label, defaultFormat, field)}
        >
          {isCopied ? (
            <Check className="h-3 w-3" aria-hidden="true" />
          ) : (
            <Copy className="h-3 w-3" aria-hidden="true" />
          )}
          {isCopied ? "Copied" : `Copy ${shortLabel}`}
        </Button>
        <button
          type="button"
          aria-label={`More copy formats for ${label}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((o) => !o)}
          className="inline-flex h-7 w-6 items-center justify-center border-l border-primary-foreground/20 bg-primary text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>
      {menuOpen && (
        <div
          role="menu"
          aria-label={`Copy formats for ${label}`}
          className="absolute right-0 top-8 z-30 w-36 rounded-md border border-border bg-popover p-1 shadow-md"
        >
          {(["plain", "html", "latex"] as CopyFormat[]).map((fmt) => (
            <button
              key={fmt}
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onCopy(`${id}:${fmt}`, label, fmt, field);
              }}
              className={cn(
                "flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs text-popover-foreground hover:bg-accent",
                fmt === defaultFormat && "font-medium"
              )}
            >
              <span>{FORMAT_LABELS[fmt]}</span>
              {fmt === defaultFormat && <Check className="h-3 w-3 text-primary" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function PortalCopyKitPanel({ slug }: { slug: string }) {
  const [defaultFormat, setDefaultFormat] = useState<CopyFormat>("plain");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [coverOpen, setCoverOpen] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const kitQ = useQuery({
    queryKey: ["studio", "portal-kit", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<PortalKitResponse>(
        `/projects/${encodeURIComponent(slug)}/submission/portal-kit`
      ),
  });

  const handleCopy = async (
    key: string,
    label: string,
    format: CopyFormat,
    field: PortalFieldFormats
  ) => {
    const res =
      format === "html"
        ? await copyRichTextToClipboard(field.plain, field.html, {
            label: `${label} (Rich HTML)`,
            silent: true,
          })
        : await copyToClipboard(format === "latex" ? field.latex : field.plain, {
            label: `${label} (${FORMAT_LABELS[format]})`,
            silent: true,
          });
    if (res.ok) {
      setCopiedKey(key);
      pushToast(`Copied ${label} as ${FORMAT_LABELS[format]}`);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
        copyTimerRef.current = null;
      }, 1800);
    } else {
      pushToast(res.error || "Clipboard unavailable", "destructive");
    }
  };

  if (kitQ.isPending) {
    return (
      <div className="space-y-3" aria-busy="true">
        <Skeleton className="h-14 w-full" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-36 w-full" />
        </div>
      </div>
    );
  }

  if (kitQ.isError || !kitQ.data) {
    return (
      <Card className="border-danger-fill/40">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
          <span className="text-danger">Failed to extract portal copy-paste kit.</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void kitQ.refetch()}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const kit = kitQ.data;
  const { title, running_title: runningTitle, authors, abstract, keywords, cover_letter: coverLetter } =
    kit.fields;
  const absPct =
    abstract.word_limit && abstract.word_limit > 0
      ? Math.min(100, Math.round((abstract.word_count / abstract.word_limit) * 100))
      : null;

  return (
    <div className="space-y-4">
      {/* Top control strip */}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Status
              tone={
                kit.populated_count === kit.total_fields_count
                  ? "success"
                  : kit.populated_count > 0
                    ? "info"
                    : "neutral"
              }
            >
              {kit.populated_count}/{kit.total_fields_count} fields ready
            </Status>
            {kit.manuscript_source ? (
              <span className="text-muted-foreground">
                Source:{" "}
                <ProjectFileLink
                  slug={slug}
                  path={kit.manuscript_source}
                  forceExists
                />
              </span>
            ) : (
              <span className="text-muted-foreground">
                No manuscript draft found in <code className="font-mono">manuscript/</code> yet.
              </span>
            )}
            {kit.target_journal && (
              <Tag>
                {kit.target_journal.short_name}
                {kit.target_journal.abstract_max_words
                  ? ` · ≤${kit.target_journal.abstract_max_words}w abstract`
                  : ""}
              </Tag>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-muted-foreground">
              <span>Primary format:</span>
              <select
                aria-label="Default copy format"
                value={defaultFormat}
                onChange={(e) => setDefaultFormat(e.target.value as CopyFormat)}
                className="h-7 rounded border border-input bg-background px-2 text-xs text-foreground"
              >
                <option value="plain">Plain Text</option>
                <option value="html">Rich HTML</option>
                <option value="latex">LaTeX</option>
              </select>
            </label>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={kitQ.isFetching}
              onClick={() => void kitQ.refetch()}
            >
              <RefreshCw
                className={cn("h-3 w-3", kitQ.isFetching && "animate-spin")}
                aria-hidden="true"
              />
              Refresh
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Primary metadata cards */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Title */}
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-2.5">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm">Title</CardTitle>
              <span className="text-xs text-muted-foreground tabular-nums">
                {title.char_count} chars
              </span>
            </div>
            <CopyTripletButtons
              id="title"
              label="Title"
              field={title}
              defaultFormat={defaultFormat}
              copiedKey={copiedKey}
              onCopy={(k, l, f, fd) => void handleCopy(k, l, f, fd)}
            />
          </CardHeader>
          <CardContent className="text-xs">
            {title.found ? (
              <p className="rounded-md border border-border bg-background p-2.5 font-medium leading-relaxed text-foreground">
                {title[defaultFormat]}
              </p>
            ) : (
              <p className="text-muted-foreground">Add a title in your manuscript or frontmatter.</p>
            )}
          </CardContent>
        </Card>

        {/* Running / Short Title */}
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-2.5">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm">Running / Short Title</CardTitle>
              <span
                className={cn(
                  "text-xs tabular-nums",
                  runningTitle.char_count > runningTitle.recommended_max_chars
                    ? "text-warning"
                    : "text-muted-foreground"
                )}
              >
                {runningTitle.char_count}/{runningTitle.recommended_max_chars} chars
              </span>
            </div>
            <CopyTripletButtons
              id="running_title"
              label="Running Title"
              field={runningTitle}
              defaultFormat={defaultFormat}
              copiedKey={copiedKey}
              onCopy={(k, l, f, fd) => void handleCopy(k, l, f, fd)}
            />
          </CardHeader>
          <CardContent className="text-xs">
            {runningTitle.found ? (
              <p className="rounded-md border border-border bg-background p-2.5 leading-relaxed text-foreground">
                {runningTitle[defaultFormat]}
              </p>
            ) : (
              <p className="text-muted-foreground">
                Not found yet (add <code className="font-mono">\shorttitle&#123;...&#125;</code> or frontmatter <code className="font-mono">short_title</code>).
              </p>
            )}
          </CardContent>
        </Card>

        {/* Abstract with Word Budget Bar */}
        <Card className="lg:col-span-2">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-sm">Abstract</CardTitle>
              <Tag className="tabular-nums">
                {plural(abstract.word_count, "word")}
                {abstract.word_limit ? ` / ${abstract.word_limit} limit` : ""}
              </Tag>
              {abstract.within_limit === true && <Status tone="success">Within limit</Status>}
              {abstract.within_limit === false && <Status tone="danger">Over limit</Status>}
            </div>
            <CopyTripletButtons
              id="abstract"
              label="Abstract"
              field={abstract}
              defaultFormat={defaultFormat}
              copiedKey={copiedKey}
              onCopy={(k, l, f, fd) => void handleCopy(k, l, f, fd)}
            />
          </CardHeader>
          <CardContent className="space-y-2.5 text-xs">
            {absPct !== null && (
              <div className="space-y-1">
                <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={cn(
                      "h-full transition-all",
                      abstract.within_limit === false ? "bg-danger-fill" : "bg-primary"
                    )}
                    style={{ width: `${absPct}%` }}
                  />
                </div>
                <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
                  <span>{absPct}% of journal abstract budget</span>
                  <span>
                    {abstract.word_limit! - abstract.word_count >= 0
                      ? `${abstract.word_limit! - abstract.word_count} words remaining`
                      : `${abstract.word_count - abstract.word_limit!} words over`}
                  </span>
                </div>
              </div>
            )}
            {abstract.found ? (
              <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-background p-3 font-sans text-xs leading-relaxed text-foreground">
                {abstract[defaultFormat]}
              </pre>
            ) : (
              <p className="text-muted-foreground">
                No Abstract section detected. Add <code className="font-mono">\begin&#123;abstract&#125;</code> or <code className="font-mono">## Abstract</code> in your manuscript.
              </p>
            )}
          </CardContent>
        </Card>

        {/* Authors & Affiliations */}
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-2.5">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm">Authors &amp; Affiliations</CardTitle>
              <Tag className="tabular-nums">{authors.count}</Tag>
            </div>
            <CopyTripletButtons
              id="authors"
              label="Authors"
              field={authors}
              defaultFormat={defaultFormat}
              copiedKey={copiedKey}
              onCopy={(k, l, f, fd) => void handleCopy(k, l, f, fd)}
            />
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {authors.found ? (
              <div className="space-y-1.5">
                {authors.authors_list.map((a, idx) => (
                  <div
                    key={`${a.name}-${idx}`}
                    className="rounded border border-border bg-background px-2.5 py-1.5"
                  >
                    <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                      <span>{a.name}</span>
                      {a.corresponding && <Status tone="info">Corresponding</Status>}
                      {a.orcid && <span className="font-mono text-xs text-muted-foreground">{a.orcid}</span>}
                    </div>
                    {(a.affiliation || a.email) && (
                      <div className="text-xs text-muted-foreground">
                        {[a.affiliation, a.email].filter(Boolean).join(" · ")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-muted-foreground">
                No author list found. Add <code className="font-mono">\author&#123;...&#125;</code>, YAML frontmatter <code className="font-mono">authors</code>, or <code className="font-mono">CITATION.cff</code>.
              </p>
            )}
          </CardContent>
        </Card>

        {/* Keywords */}
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-2.5">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm">Keywords</CardTitle>
              <Tag className="tabular-nums">{keywords.count}</Tag>
            </div>
            <CopyTripletButtons
              id="keywords"
              label="Keywords"
              field={keywords}
              defaultFormat={defaultFormat}
              copiedKey={copiedKey}
              onCopy={(k, l, f, fd) => void handleCopy(k, l, f, fd)}
            />
          </CardHeader>
          <CardContent className="text-xs">
            {keywords.found ? (
              <div className="flex flex-wrap gap-1.5">
                {keywords.items.map((kw) => (
                  <Tag key={kw}>{kw}</Tag>
                ))}
              </div>
            ) : (
              <p className="text-muted-foreground">
                No keywords found. Add <code className="font-mono">\keywords&#123;...&#125;</code> or <code className="font-mono">Keywords: ...</code>.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Required Declarations */}
      <Card>
        <CardHeader className="pb-2.5">
          <CardTitle className="text-sm">
            Declarations ({kit.declarations.filter((d) => d.found).length}/{kit.declarations.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="divide-y divide-border text-xs">
          {kit.declarations.map((decl) => (
            <div key={decl.key} className="space-y-1.5 py-2.5 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-foreground">{decl.label}</span>
                  <Status tone={decl.found ? "success" : "neutral"}>
                    {decl.found ? "Found" : "Missing"}
                  </Status>
                  {decl.source && (
                    <ProjectFileLink slug={slug} path={decl.source} forceExists />
                  )}
                </div>
                <CopyTripletButtons
                  id={`decl-${decl.key}`}
                  label={decl.label}
                  field={decl}
                  defaultFormat={defaultFormat}
                  copiedKey={copiedKey}
                  onCopy={(k, l, f, fd) => void handleCopy(k, l, f, fd)}
                />
              </div>
              {decl.found && (
                <p className="line-clamp-3 rounded border border-border/60 bg-background px-2.5 py-1.5 text-xs text-muted-foreground">
                  {decl.plain}
                </p>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Cover Letter */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-sm">Cover Letter</CardTitle>
            {coverLetter.found ? (
              <>
                <Tag className="tabular-nums">{plural(coverLetter.word_count, "word")}</Tag>
                {coverLetter.source && (
                  <ProjectFileLink slug={slug} path={coverLetter.source} forceExists />
                )}
              </>
            ) : (
              <Status tone="neutral">Missing</Status>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {coverLetter.found && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 gap-1 px-2 text-xs"
                aria-expanded={coverOpen}
                onClick={() => setCoverOpen((v) => !v)}
              >
                {coverOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {coverOpen ? "Hide" : "Preview"}
              </Button>
            )}
            <CopyTripletButtons
              id="cover_letter"
              label="Cover Letter"
              field={coverLetter}
              defaultFormat={defaultFormat}
              copiedKey={copiedKey}
              onCopy={(k, l, f, fd) => void handleCopy(k, l, f, fd)}
            />
          </div>
        </CardHeader>
        <CardContent className="text-xs">
          {coverLetter.found ? (
            coverOpen ? (
              <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-background p-3 font-sans text-xs leading-relaxed text-foreground">
                {coverLetter[defaultFormat]}
              </pre>
            ) : (
              <p className="line-clamp-2 text-muted-foreground">{coverLetter.plain}</p>
            )
          ) : (
            <p className="text-muted-foreground">
              Add <code className="font-mono">submission/cover_letter.md</code> or <code className="font-mono">manuscript/cover_letter.md</code> to copy it here.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

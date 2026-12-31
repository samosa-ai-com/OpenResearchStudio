import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { FullscreenModal } from "@/components/ui/FullscreenModal";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass, Tag } from "@/components/ui/status";
import { plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { CsvQuickChart, JsonQuickVisualizer } from "./files/DataQuickVisualizer";
import { parseCsv } from "./files/fileTreeUtils";
import { HtmlBriefViewer } from "./files/HtmlBriefViewer";
import { RichMarkdownViewer } from "./files/RichMarkdownViewer";
import { studioApi } from "./studioApi";

export interface GatePacketBrief {
  path: string;
  name: string;
  kind: "html" | "markdown" | string;
  size: number;
  source: "attached" | "auto" | string;
}

export interface GatePacketArtifact {
  path: string;
  name: string;
  exists: boolean;
  size: number;
  kind: string;
}

export interface GatePacketFigure {
  path: string;
  name: string;
  size: number;
  raw_url: string;
}

export interface GatePacketResponse {
  gate: {
    gate_key: string;
    title: string;
    status: string;
    summary: string;
    brief_path?: string;
  };
  brief_candidates: GatePacketBrief[];
  artifacts: GatePacketArtifact[];
  figures: GatePacketFigure[];
  snapshot: Record<string, unknown>;
}

interface GateReviewPacketProps {
  slug: string;
  gateKey: string;
  gateTitle: string;
  onBriefDetected?: (hasBrief: boolean) => void;
}

const FIGURES_TAB_ID = "__figures__";

function cleanValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  const lower = text.toLowerCase();
  if (text === "—" || text === "-" || lower === "missing" || lower === "not set") return null;
  return text;
}

function factsFor(gateKey: string, snap: Record<string, unknown>): string[] {
  const facts: string[] = [];
  if (gateKey === "gate_1_direction") {
    const total = Number(snap.papers_total ?? 0);
    const byPurpose = (snap.papers_by_purpose as Record<string, number>) ?? {};
    const core = Number(byPurpose["core-cited"] ?? 0);
    const paywall = Number(snap.paywall_open_count ?? 0);
    const openComments = Number(snap.open_comments ?? 0);
    if (total > 0) facts.push(`${total} saved ${total === 1 ? "paper" : "papers"}`);
    if (core > 0) facts.push(`${core} core ${core === 1 ? "paper" : "papers"}`);
    if (paywall > 0) facts.push(`${paywall} behind a paywall`);
    if (openComments > 0) {
      facts.push(`${openComments} open ${openComments === 1 ? "comment" : "comments"}`);
    }
    return facts;
  }
  if (gateKey === "gate_2_data_prereg") {
    const datasets = Number(snap.datasets_total ?? 0);
    if (datasets > 0) facts.push(`${datasets} ${datasets === 1 ? "dataset" : "datasets"}`);
    const pilot = (snap.pilot_report as Record<string, unknown> | null) ?? null;
    if (pilot) {
      const verdict = cleanValue(pilot.recommendation ?? pilot.verdict);
      const rawScore = cleanValue(pilot.feasibility_score ?? pilot.score);
      const parts: string[] = [];
      if (verdict) parts.push(verdict);
      if (rawScore) {
        parts.push(/\d\s*(?:of|\/)\s*100/i.test(rawScore) ? rawScore : `${rawScore} of 100`);
      }
      if (parts.length > 0) facts.push(`Pilot: ${parts.join(", ")}`);
    }
    return facts;
  }
  if (gateKey === "gate_3_analysis_lock") {
    const figures = Number(snap.figures_count ?? 0);
    const commits = Number(snap.commits_count ?? 0);
    const batches = Number(snap.batches_count ?? 0);
    if (figures > 0) facts.push(`${figures} ${figures === 1 ? "figure" : "figures"}`);
    if (commits > 0) {
      facts.push(`${commits} saved ${commits === 1 ? "change" : "changes"}`);
    }
    if (batches > 0) {
      facts.push(`${batches} checked ${batches === 1 ? "batch" : "batches"}`);
    }
    const metrics = (snap.metrics_preview as Record<string, unknown> | null) ?? null;
    if (metrics) {
      const entry = Object.entries(metrics).find(([, value]) => typeof value === "number");
      if (entry) facts.push(`${entry[0]} ${Number(entry[1]).toFixed(3)}`);
    }
    return facts;
  }
  if (gateKey === "gate_4_journal") {
    const journal = cleanValue(snap.target_journal);
    const standard = cleanValue(snap.reporting_standard);
    const templates = Number(snap.open_templates_count ?? 0);
    if (journal) facts.push(`Journal: ${journal}`);
    if (standard) facts.push(`Standard: ${standard}`);
    if (templates > 0) {
      facts.push(`${templates} ${templates === 1 ? "template" : "templates"} to add`);
    }
    return facts;
  }
  const rounds = Number(snap.review_packets_count ?? 0);
  if (rounds > 0) facts.push(`${rounds} review ${rounds === 1 ? "round" : "rounds"}`);
  const verdicts = Array.isArray(snap.review_verdicts)
    ? (snap.review_verdicts as Array<{ verdict?: string }>)
        .map((item) => cleanValue(item.verdict))
        .filter((word): word is string => Boolean(word))
    : [];
  if (verdicts.length > 0) facts.push(`Verdicts: ${verdicts.slice(0, 2).join(", ")}`);
  const openComments = Number(snap.open_comments ?? 0);
  if (openComments > 0) {
    facts.push(`${openComments} open ${openComments === 1 ? "comment" : "comments"}`);
  }
  const bundles = Number(snap.bundles_count ?? 0);
  if (bundles > 0) facts.push(`${bundles} exported ${bundles === 1 ? "bundle" : "bundles"}`);
  return facts;
}

interface FileTab {
  id: string;
  label: string;
  kind: string;
  isFigures?: boolean;
}

export function GateReviewPacket({
  slug,
  gateKey,
  gateTitle,
  onBriefDetected,
}: GateReviewPacketProps) {
  const packetQ = useQuery({
    queryKey: ["studio", "gate-packet", slug, gateKey],
    enabled: Boolean(slug && gateKey),
    queryFn: () =>
      studioApi.get<GatePacketResponse>(`/projects/${slug}/gate-packet/${gateKey}`),
  });

  const data = packetQ.data;

  useEffect(() => {
    if (data && onBriefDetected) {
      onBriefDetected(data.brief_candidates.length > 0);
    }
  }, [data, onBriefDetected]);

  const existingTabs = useMemo(() => {
    if (!data) return [] as FileTab[];
    const items: FileTab[] = [];
    for (const brief of data.brief_candidates) {
      items.push({ id: brief.path, label: brief.name, kind: brief.kind });
    }
    for (const artifact of data.artifacts) {
      if (items.some((item) => item.id === artifact.path)) continue;
      if (artifact.exists) {
        items.push({ id: artifact.path, label: artifact.name, kind: artifact.kind });
      }
    }
    if (data.figures.length > 0) {
      items.push({
        id: FIGURES_TAB_ID,
        label: `Figures (${data.figures.length})`,
        kind: "figures",
        isFigures: true,
      });
    }
    return items;
  }, [data]);

  const missingNames = useMemo(() => {
    if (!data) return [] as string[];
    const known = new Set([
      ...data.brief_candidates.map((brief) => brief.path),
      ...data.artifacts.filter((artifact) => artifact.exists).map((artifact) => artifact.path),
    ]);
    return data.artifacts
      .filter((artifact) => !artifact.exists && !known.has(artifact.path))
      .map((artifact) => artifact.name);
  }, [data]);

  const [selectedTab, setSelectedTab] = useState<string>("");
  const [csvViewMode, setCsvViewMode] = useState<"table" | "chart">("table");
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const activeTabId = useMemo(() => {
    if (selectedTab && existingTabs.some((tab) => tab.id === selectedTab)) return selectedTab;
    return existingTabs[0]?.id ?? "";
  }, [selectedTab, existingTabs]);

  const activeTab = existingTabs.find((tab) => tab.id === activeTabId) ?? null;
  const shouldFetchFile = Boolean(
    activeTab &&
      !activeTab.isFigures &&
      activeTab.kind !== "image" &&
      activeTab.kind !== "pdf"
  );

  const fileQ = useQuery({
    queryKey: ["studio", "file", slug, activeTabId],
    enabled: Boolean(slug && shouldFetchFile),
    queryFn: () =>
      studioApi.get<{ path: string; content: string; is_binary?: boolean }>(
        `/projects/${slug}/file?path=${encodeURIComponent(activeTabId)}`
      ),
  });

  if (packetQ.isPending) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-5 w-64" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (packetQ.isError || !data) {
    return (
      <LoadError what="the evidence" error={packetQ.error} onRetry={() => void packetQ.refetch()} />
    );
  }

  const facts = factsFor(gateKey, data.snapshot);
  const hasBrief = data.brief_candidates.length > 0;

  const renderPreview = (isFullscreen = false) => {
    if (!activeTab) {
      return (
        <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
          <p className="text-sm text-muted-foreground">Nothing to look at yet.</p>
          <AgentPromptButton
            prompt={agentPrompts.explainVisually(slug, gateTitle)}
            label="Ask for a visual summary"
            size="xs"
          />
        </div>
      );
    }

    if (activeTab.isFigures) {
      return (
        <div
          className={cn(
            "ors-scroll grid grid-cols-1 gap-3 overflow-auto p-4 sm:grid-cols-2 lg:grid-cols-3",
            isFullscreen ? "h-full flex-1 content-start" : "max-h-[70vh]"
          )}
        >
          {data.figures.map((fig) => (
            <Link
              key={fig.path}
              to={`/projects/${slug}/files?path=${encodeURIComponent(fig.path)}`}
              className="group overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-primary/50"
            >
              <div className={cn("flex items-center justify-center bg-white p-2", isFullscreen ? "h-56" : "h-44")}>
                <img
                  src={fig.raw_url}
                  alt={fig.name}
                  className="max-h-full max-w-full object-contain"
                />
              </div>
              <div className="border-t border-border px-2.5 py-1.5 text-xs">
                <span className="break-words font-mono text-foreground group-hover:text-primary">
                  {fig.name}
                </span>
              </div>
            </Link>
          ))}
        </div>
      );
    }

    if (activeTab.kind === "image") {
      const imgUrl = `/api/v1/studio/projects/${encodeURIComponent(slug)}/file-raw?path=${encodeURIComponent(activeTab.id)}`;
      return (
        <div
          className={cn(
            "flex items-center justify-center overflow-auto bg-white p-4",
            isFullscreen ? "h-full min-h-0 flex-1" : "max-h-[70vh]"
          )}
        >
          <img
            src={imgUrl}
            alt={activeTab.label}
            className={cn(
              "max-w-full object-contain",
              isFullscreen ? "max-h-full" : "max-h-[calc(70vh-2rem)]"
            )}
          />
        </div>
      );
    }

    if (activeTab.kind === "pdf") {
      const pdfUrl = `/api/v1/studio/projects/${encodeURIComponent(slug)}/file-raw?path=${encodeURIComponent(activeTab.id)}`;
      return (
        <div
          className={cn(
            "flex flex-col overflow-hidden",
            isFullscreen ? "h-full min-h-0 flex-1" : "h-[70vh]"
          )}
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-3 py-1.5 text-xs">
            <span className="text-muted-foreground">PDF</span>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={pdfUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                Open in a new tab
              </a>
              <a
                href={`${pdfUrl}&download=1`}
                download
                className="text-primary hover:underline"
              >
                Download
              </a>
            </div>
          </div>
          <iframe
            title={activeTab.label}
            src={pdfUrl}
            data-testid={isFullscreen ? "gate-pdf-iframe-modal" : "gate-pdf-iframe"}
            className="min-h-0 w-full flex-1 border-0 bg-muted/20"
          />
        </div>
      );
    }

    if (fileQ.isPending) {
      return (
        <div className="space-y-2 p-4">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      );
    }

    if (fileQ.isError || !fileQ.data) {
      return (
        <div className="p-4 text-sm text-destructive">
          Unable to load preview for {activeTab.id}.
        </div>
      );
    }

    const content = fileQ.data.content ?? "";
    if (activeTab.kind === "html") {
      return (
        <HtmlBriefViewer
          html={content}
          title={activeTab.label}
          minHeightClass={isFullscreen ? "h-full" : "h-[70vh]"}
          showExpandButton={!isFullscreen}
        />
      );
    }
    if (activeTab.kind === "markdown") {
      return (
        <div
          className={cn(
            "ors-scroll overflow-auto bg-background px-6 py-5",
            isFullscreen ? "h-full min-h-0 flex-1" : "max-h-[70vh]"
          )}
        >
          <RichMarkdownViewer content={content} projectSlug={slug} filePath={activeTab.id} />
        </div>
      );
    }
    if (activeTab.kind === "json") {
      return (
        <div
          className={cn(
            "ors-scroll overflow-auto",
            isFullscreen ? "h-full min-h-0 flex-1" : "max-h-[70vh]"
          )}
        >
          <JsonQuickVisualizer rawText={content} filePath={activeTab.id} />
        </div>
      );
    }
    if (activeTab.kind === "csv") {
      const parsed = parseCsv(content, 300);
      return (
        <div
          className={cn(
            "flex flex-col overflow-hidden",
            isFullscreen ? "h-full min-h-0 flex-1" : "max-h-[70vh]"
          )}
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5 text-xs">
            <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
              {(["table", "chart"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setCsvViewMode(mode)}
                  className={cn(
                    "rounded px-2 py-0.5 text-xs font-medium capitalize transition-colors",
                    csvViewMode === mode
                      ? "bg-background text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {mode}
                </button>
              ))}
            </div>
            <span className="tabular-nums text-xs text-muted-foreground">
              {plural(parsed.totalRows, "row")}, {plural(parsed.headers.length, "column")}
            </span>
          </div>
          {csvViewMode === "chart" ? (
            <div className="ors-scroll min-h-0 flex-1 overflow-auto">
              <CsvQuickChart headers={parsed.headers} rows={parsed.rows} />
            </div>
          ) : (
            <div className="ors-scroll min-h-0 flex-1 overflow-auto">
              <table className="w-full border-collapse text-left font-mono text-xs">
                <thead className="sticky top-0 z-10 bg-muted">
                  <tr>
                    <th className="border-b border-r border-border px-2 py-1.5 text-right text-xs font-medium text-muted-foreground">
                      #
                    </th>
                    {parsed.headers.map((h, i) => (
                      <th
                        key={`${h}-${i}`}
                        className="whitespace-nowrap border-b border-r border-border px-2.5 py-1.5 font-semibold text-foreground"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {parsed.rows.map((row, ri) => (
                    <tr key={ri} className="hover:bg-muted/40">
                      <td className="border-b border-r border-border bg-muted/20 px-2 py-1 text-right text-xs tabular-nums text-muted-foreground">
                        {ri + 1}
                      </td>
                      {parsed.headers.map((_, ci) => (
                        <td
                          key={ci}
                          className="max-w-[260px] break-words border-b border-r border-border px-2.5 py-1 text-foreground/90 tabular-nums"
                          title={row[ci] ?? ""}
                        >
                          {row[ci] ?? ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      );
    }
    return (
      <pre
        className={cn(
          "ors-scroll overflow-auto bg-background p-4 font-mono text-xs leading-relaxed text-foreground",
          isFullscreen ? "h-full min-h-0 flex-1" : "max-h-[70vh]"
        )}
      >
        {content}
      </pre>
    );
  };

  return (
    <div className="w-full space-y-3" data-testid={`gate-packet-${gateKey}`}>
      {facts.length > 0 && (
        <div className="flex flex-wrap gap-x-2 gap-y-1">
          {facts.map((fact) => (
            <Tag key={fact}>{fact}</Tag>
          ))}
        </div>
      )}

      {existingTabs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {existingTabs.map((tab) => {
              const active = tab.id === activeTabId;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedTab(tab.id)}
                  className={cn(
                    "inline-flex max-w-full items-center rounded-md border px-2.5 py-1 text-left text-xs font-medium break-words whitespace-normal transition-colors",
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {activeTab && (
              <TextButton onClick={() => setFullscreenOpen(true)}>Full screen</TextButton>
            )}
            {activeTab && !activeTab.isFigures && (
              <Link
                to={`/projects/${slug}/files?path=${encodeURIComponent(activeTab.id)}`}
                className={`${factLinkClass} text-sm`}
              >
                Open in Files
              </Link>
            )}
            {!hasBrief && (
              <AgentPromptButton
                prompt={agentPrompts.explainVisually(slug, gateTitle)}
                label="Ask for a visual summary"
                size="xs"
              />
            )}
          </div>
        </div>
      )}

      {missingNames.length > 0 && (
        <p className="text-sm text-muted-foreground">{`Not there yet: ${missingNames.join(", ")}`}</p>
      )}

      {existingTabs.length === 0 ? (
        <div className="rounded-md border border-border bg-background">
          {renderPreview(false)}
        </div>
      ) : (
        <div className="overflow-hidden rounded-md border border-border bg-background">
          {fullscreenOpen ? (
            <div className="flex items-center justify-center p-8 text-sm text-muted-foreground">
              Viewing {activeTab?.label ?? "preview"} in fullscreen…
            </div>
          ) : (
            renderPreview(false)
          )}
        </div>
      )}

      <FullscreenModal
        open={fullscreenOpen}
        title={`${gateTitle} — ${activeTab?.label ?? "Preview"}`}
        onClose={() => setFullscreenOpen(false)}
        headerExtra={
          activeTab && !activeTab.isFigures ? (
            <Link
              to={`/projects/${slug}/files?path=${encodeURIComponent(activeTab.id)}`}
              className={`${factLinkClass} text-sm`}
            >
              Open in Files
            </Link>
          ) : undefined
        }
      >
        {renderPreview(true)}
      </FullscreenModal>
    </div>
  );
}

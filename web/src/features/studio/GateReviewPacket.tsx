import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  FileImage,
  FileText,
  Globe,
  Maximize2,
  Sparkles,
} from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Status, Tag } from "@/components/ui/status";
import { FullscreenModal } from "@/components/ui/FullscreenModal";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import { SectionErrorBoundary } from "@/components/ui/RouteErrorBoundary";
import { Skeleton } from "@/components/ui/skeleton";
import { plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { ProjectFileLink } from "./AutoLinkProjectFiles";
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

  const tabItems = useMemo(() => {
    if (!data) return [] as Array<{ id: string; label: string; kind: string; exists: boolean; isBrief?: boolean; isFigures?: boolean }>;
    const items: Array<{ id: string; label: string; kind: string; exists: boolean; isBrief?: boolean; isFigures?: boolean }> = [];
    for (const b of data.brief_candidates) {
      items.push({
        id: b.path,
        label: b.name,
        kind: b.kind,
        exists: true,
        isBrief: true,
      });
    }
    for (const a of data.artifacts) {
      if (items.some((it) => it.id === a.path)) continue;
      items.push({
        id: a.path,
        label: a.name,
        kind: a.kind,
        exists: a.exists,
      });
    }
    if (data.figures.length > 0) {
      items.push({
        id: FIGURES_TAB_ID,
        label: `Figures (${data.figures.length})`,
        kind: "figures",
        exists: true,
        isFigures: true,
      });
    }
    return items;
  }, [data]);

  const [selectedTab, setSelectedTab] = useState<string>("");
  const [csvViewMode, setCsvViewMode] = useState<"table" | "chart">("table");
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const activeTabId = useMemo(() => {
    if (selectedTab && tabItems.some((t) => t.id === selectedTab)) return selectedTab;
    const firstExisting = tabItems.find((t) => t.exists);
    return firstExisting?.id ?? tabItems[0]?.id ?? "";
  }, [selectedTab, tabItems]);

  const activeTab = tabItems.find((t) => t.id === activeTabId) ?? null;
  const shouldFetchFile = Boolean(
    activeTab &&
      activeTab.exists &&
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
      <div className="mt-3 space-y-2 rounded-lg border border-border bg-muted/20 p-4">
        <Skeleton className="h-5 w-64" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (packetQ.isError || !data) {
    return (
      <div className="mt-3">
        <QueryErrorState
          compact
          title="Failed to load review evidence packet"
          error={packetQ.error}
          onRetry={() => void packetQ.refetch()}
        />
      </div>
    );
  }

  const snap = data.snapshot;

  const renderSnapshotStrip = () => {
    if (gateKey === "gate_1_direction") {
      const total = Number(snap.papers_total ?? 0);
      const byPurpose = (snap.papers_by_purpose as Record<string, number>) ?? {};
      const pw = Number(snap.paywall_open_count ?? 0);
      const openComments = Number(snap.open_comments ?? 0);
      return (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <KpiTile label="Saved Papers" value={String(total)} />
          <KpiTile label="Core-Cited" value={String(byPurpose["core-cited"] ?? 0)} />
          <KpiTile label="Paywall Queued" value={String(pw)} tone={pw > 0 ? "amber" : "default"} />
          <KpiTile label="Open Comments" value={String(openComments)} tone={openComments > 0 ? "amber" : "default"} />
        </div>
      );
    }
    if (gateKey === "gate_2_data_prereg") {
      const dsTotal = Number(snap.datasets_total ?? 0);
      const pilot = (snap.pilot_report as Record<string, unknown> | null) ?? null;
      const verdict = pilot ? String(pilot.recommendation ?? pilot.verdict ?? "—") : "Missing";
      const score = pilot ? String(pilot.feasibility_score ?? pilot.score ?? "—") : "—";
      return (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <KpiTile label="Linked Datasets" value={String(dsTotal)} />
          <KpiTile label="Pilot Verdict" value={verdict} tone={verdict.toUpperCase() === "GO" ? "emerald" : "amber"} />
          <KpiTile label="Feasibility Score" value={score !== "—" ? `${score}/100` : "—"} />
        </div>
      );
    }
    if (gateKey === "gate_3_analysis_lock") {
      const metrics = (snap.metrics_preview as Record<string, unknown> | null) ?? null;
      const metricEntries = metrics
        ? Object.entries(metrics).filter(([, v]) => typeof v === "number").slice(0, 1)
        : [];
      return (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <KpiTile label="Figures" value={String(Number(snap.figures_count ?? 0))} />
          <KpiTile label="Git Commits" value={String(Number(snap.commits_count ?? 0))} />
          <KpiTile label="QC Batches" value={String(Number(snap.batches_count ?? 0))} />
          <KpiTile
            label={
              metricEntries[0]?.[0] ?? (
                <ProjectFileLink
                  slug={slug}
                  path="results/metrics.json"
                  label="metrics.json"
                  forceExists={Boolean(metrics)}
                  showMissingState
                  className="normal-case"
                />
              )
            }
            value={metricEntries[0] ? String(Number(metricEntries[0][1]).toFixed(3)) : metrics ? "Present" : "Missing"}
          />
        </div>
      );
    }
    if (gateKey === "gate_4_journal") {
      return (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <KpiTile label="Target Journal" value={String(snap.target_journal || "Not set")} />
          <KpiTile label="Standard" value={String(snap.reporting_standard || "Not set")} />
          <KpiTile label="Templates Queued" value={String(Number(snap.open_templates_count ?? 0))} />
          <KpiTile
            label={
              <ProjectFileLink
                slug={slug}
                path="protocol/journal_selection.yaml"
                label="journal_selection.yaml"
                forceExists={Boolean(snap.journal_selection_exists)}
                showMissingState
                className="normal-case"
              />
            }
            value={snap.journal_selection_exists ? "Ready" : "Missing"}
            tone={snap.journal_selection_exists ? "emerald" : "amber"}
          />
        </div>
      );
    }
    const verdicts = (snap.review_verdicts as Array<{ reviewer_role: string; verdict: string }>) ?? [];
    return (
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <KpiTile label="Review Rounds" value={String(Number(snap.review_packets_count ?? 0))} />
        <KpiTile
          label="Verdicts"
          value={verdicts.length > 0 ? verdicts.map((v) => v.verdict).slice(0, 2).join(", ") : "None"}
        />
        <KpiTile label="Open Comments" value={String(Number(snap.open_comments ?? 0))} />
        <KpiTile label="Exported Bundles" value={String(Number(snap.bundles_count ?? 0))} />
      </div>
    );
  };

  const renderPreview = (isFullscreen = false) => {
    if (!activeTab) {
      return (
        <div className="flex flex-col items-center justify-center gap-2 py-10 text-center text-xs text-muted-foreground">
          <Sparkles className="h-5 w-5 opacity-60" />
          <p>No visual brief or artifacts yet for this gate.</p>
          <AgentPromptButton
            prompt={agentPrompts.explainVisually(slug, gateTitle)}
            label="Ask Agent for Visual Brief"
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
              <div className="flex items-center justify-between border-t border-border px-2.5 py-1.5 text-xs">
                <span className="truncate font-mono text-foreground group-hover:text-primary">
                  {fig.name}
                </span>
                <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />
              </div>
            </Link>
          ))}
        </div>
      );
    }

    if (!activeTab.exists) {
      return (
        <div className="flex flex-col items-center justify-center gap-2 px-6 py-8 text-center text-xs text-muted-foreground">
          <AlertCircle className="h-5 w-5 text-warning" />
          <p>
            Required artifact <code className="rounded bg-muted px-1 py-0.5 font-mono">{activeTab.id}</code> has not been created yet.
          </p>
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
          <div className="flex shrink-0 items-center justify-between border-b border-border bg-muted/25 px-3 py-1.5 text-xs">
            <span className="text-muted-foreground">PDF Document Preview</span>
            <div className="flex items-center gap-2">
              <a
                href={pdfUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                <ExternalLink className="h-3 w-3" /> Open in Tab
              </a>
              <a
                href={`${pdfUrl}&download=1`}
                download
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                Download PDF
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
        <div className="p-4">
          <QueryErrorState
            compact
            title={`Unable to load preview for ${activeTab.id}`}
            error={fileQ.error}
            onRetry={() => void fileQ.refetch()}
          />
        </div>
      );
    }

    const content = fileQ.data.content ?? "";
    if (activeTab.kind === "html") {
      return (
        <SectionErrorBoundary title="Could not render HTML brief" resetKeys={[activeTab.id]}>
          <HtmlBriefViewer
            html={content}
            title={activeTab.label}
            minHeightClass={isFullscreen ? "h-full" : "h-[70vh]"}
            showExpandButton={!isFullscreen}
          />
        </SectionErrorBoundary>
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
          <SectionErrorBoundary title="Could not render Markdown brief" resetKeys={[activeTab.id]}>
            <RichMarkdownViewer content={content} projectSlug={slug} filePath={activeTab.id} />
          </SectionErrorBoundary>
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
          <SectionErrorBoundary title="Could not render JSON summary" resetKeys={[activeTab.id]}>
            <JsonQuickVisualizer rawText={content} filePath={activeTab.id} />
          </SectionErrorBoundary>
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
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5 text-xs">
            <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
              {(["table", "chart"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setCsvViewMode(m)}
                  className={cn(
                    "rounded px-2 py-0.5 text-xs font-medium capitalize transition-colors",
                    csvViewMode === m
                      ? "bg-background text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {m}
                </button>
              ))}
            </div>
            <span className="tabular-nums text-xs text-muted-foreground">
              {plural(parsed.totalRows, "row")} × {plural(parsed.headers.length, "col")}
            </span>
          </div>
          {csvViewMode === "chart" ? (
            <div className="ors-scroll min-h-0 flex-1 overflow-auto">
              <SectionErrorBoundary title="Could not render CSV chart" resetKeys={[activeTab.id, csvViewMode]}>
                <CsvQuickChart headers={parsed.headers} rows={parsed.rows} />
              </SectionErrorBoundary>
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
                          className="max-w-[260px] truncate whitespace-nowrap border-b border-r border-border px-2.5 py-1 text-foreground/90 tabular-nums"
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
    <div
      className="mt-3 w-full space-y-3 rounded-lg border border-border bg-muted/20 p-3.5"
      data-testid={`gate-packet-${gateKey}`}
    >
      {/* Live Snapshot Strip */}
      {renderSnapshotStrip()}

      {/* Brief / Artifact Switcher Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {tabItems.map((tab) => {
            const active = tab.id === activeTabId;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSelectedTab(tab.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : tab.isBrief
                      ? "border-hue-pink/40 bg-hue-pink/10 text-hue-pink hover:bg-hue-pink/20"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
              >
                {tab.isBrief ? (
                  tab.kind === "html" ? (
                    <Globe className="h-3 w-3 shrink-0" />
                  ) : (
                    <Sparkles className="h-3 w-3 shrink-0" />
                  )
                ) : tab.isFigures ? (
                  <FileImage className="h-3 w-3 shrink-0" />
                ) : (
                  <FileText className="h-3 w-3 shrink-0" />
                )}
                <span className="max-w-[180px] truncate">{tab.label}</span>
                {tab.isBrief && !active && (
                  <Tag>Brief</Tag>
                )}
                {!tab.isBrief && !tab.isFigures && (
                  tab.exists ? (
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-success" />
                  ) : (
                    <Status tone="warning">
                      missing
                    </Status>
                  )
                )}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {activeTab && activeTab.exists && (
            <button
              type="button"
              onClick={() => setFullscreenOpen(true)}
              aria-label="Expand preview fullscreen"
              title="Expand preview fullscreen"
              className="inline-flex h-6 items-center gap-1 rounded border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-muted"
            >
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
              <span className="hidden sm:inline">Fullscreen</span>
            </button>
          )}
          {activeTab && !activeTab.isFigures && activeTab.exists && (
            <Link
              to={`/projects/${slug}/files?path=${encodeURIComponent(activeTab.id)}`}
              className="inline-flex h-6 items-center gap-1 rounded border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-muted"
            >
              Open in Files
              <ExternalLink className="h-3 w-3" />
            </Link>
          )}
          <AgentPromptButton
            prompt={agentPrompts.explainVisually(slug, gateTitle)}
            label="Visual Brief"
            size="xs"
            variant="secondary"
          />
        </div>
      </div>

      {/* Inline Preview Canvas */}
      <div className="overflow-hidden rounded-md border border-border bg-background">
        {fullscreenOpen ? (
          <div className="flex items-center justify-center p-8 text-xs text-muted-foreground">
            Viewing {activeTab?.label ?? "preview"} in fullscreen…
          </div>
        ) : (
          renderPreview(false)
        )}
      </div>

      <FullscreenModal
        open={fullscreenOpen}
        title={`${gateTitle} — ${activeTab?.label ?? "Preview"}`}
        onClose={() => setFullscreenOpen(false)}
        headerExtra={
          activeTab && !activeTab.isFigures && activeTab.exists ? (
            <Link
              to={`/projects/${slug}/files?path=${encodeURIComponent(activeTab.id)}`}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted"
            >
              Open in Files
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </Link>
          ) : undefined
        }
      >
        <SectionErrorBoundary
          title="Could not render fullscreen brief"
          resetKeys={[activeTab?.id, fullscreenOpen]}
        >
          {renderPreview(true)}
        </SectionErrorBoundary>
      </FullscreenModal>
    </div>
  );
}

function KpiTile({
  label,
  value,
  tone = "default",
}: {
  label: ReactNode;
  value: string;
  tone?: "default" | "emerald" | "amber";
}) {
  return (
    <div className="rounded-md border border-border bg-card px-3 py-2">
      <div className="truncate text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div
        className={cn(
          "mt-0.5 truncate text-sm font-semibold tabular-nums",
          tone === "emerald"
            ? "text-success"
            : tone === "amber"
              ? "text-warning"
              : "text-foreground"
        )}
        title={value}
      >
        {value}
      </div>
    </div>
  );
}

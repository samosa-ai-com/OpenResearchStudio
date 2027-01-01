import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Calendar, ExternalLink, FileText } from "lucide-react";
import { Status, Tag } from "@/components/ui/status";
import { safeExternalHref } from "@/lib/urls";
import { QuickFeedbackBar } from "@/features/feedback";
import { cn } from "@/lib/utils";

export interface ConstellationPaper {
  id: string;
  title: string;
  year: number | null;
  venue: string;
  doi: string | null;
  purpose: string;
  symlink_path: string | null;
  oa_pdf_url?: string | null;
  is_retracted: boolean;
}

const LANES: ReadonlyArray<{
  key: string;
  label: string;
  color: string;
}> = [
  { key: "core-cited", label: "Core cited", color: "#3b82f6" },
  { key: "protocol-advisory", label: "Protocol", color: "#8b5cf6" },
  { key: "background", label: "Background", color: "#14b8a6" },
  { key: "excluded", label: "Excluded", color: "#94a3b8" },
];

export interface LiteratureConstellationProps {
  papers: ConstellationPaper[];
  projectSlug?: string;
  onSelectPaper?: (paper: ConstellationPaper) => void;
  className?: string;
}

function truncateLabel(text: string, maxLen: number): string {
  const clean = (text || "").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Interactive SVG Literature Constellation Map plotting papers by Publication Year
 * (x-axis) × Purpose lane (y-axis), with pinpoint hover callout, clickable year ticks,
 * and a same-year papers explorer below the chart.
 */
export function LiteratureConstellation({
  papers,
  projectSlug,
  onSelectPaper,
  className,
}: LiteratureConstellationProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const layout = useMemo(() => {
    const W = 780;
    const H = 340;
    const padL = 96;
    const padR = 32;
    const padT = 36;
    const padB = 46;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const validYears = papers
      .map((p) => p.year)
      .filter((y): y is number => typeof y === "number" && Number.isFinite(y) && y > 1800 && y < 2100);
    const minYear = validYears.length > 0 ? Math.min(...validYears) : new Date().getFullYear() - 5;
    const maxYear = validYears.length > 0 ? Math.max(...validYears) : new Date().getFullYear();
    const yearSpan = Math.max(1, maxYear - minYear);

    const laneIdx = new Map<string, number>();
    LANES.forEach((l, i) => laneIdx.set(l.key, i));

    // Dynamically weight lane heights so dominant lanes stay roomy while empty lanes stay compact
    const rawCounts = LANES.map((l) =>
      papers.filter((p) => (laneIdx.has(p.purpose) ? p.purpose : "background") === l.key).length
    );
    const totalWeights = rawCounts.map((c) =>
      c === 0 ? 0.5 : Math.min(3.8, 0.9 + Math.sqrt(c) * 0.34)
    );
    const weightSum = totalWeights.reduce((acc, w) => acc + w, 0) || 1;
    const laneBounds: Array<{ top: number; bottom: number; center: number; height: number }> = [];
    let cursorY = padT;
    for (let i = 0; i < LANES.length; i++) {
      const h = (totalWeights[i] / weightSum) * plotH;
      laneBounds.push({ top: cursorY, bottom: cursorY + h, center: cursorY + h / 2, height: h });
      cursorY += h;
    }

    const byYearLane = new Map<string, number>();
    const byYearLaneTotal = new Map<string, number>();
    for (const paper of papers) {
      const lKey = laneIdx.has(paper.purpose) ? paper.purpose : "background";
      const li = laneIdx.get(lKey) ?? 2;
      const yr = paper.year && paper.year > 1800 && paper.year < 2100 ? paper.year : maxYear;
      const slotKey = `${yr}:${li}`;
      byYearLaneTotal.set(slotKey, (byYearLaneTotal.get(slotKey) ?? 0) + 1);
    }

    const nodes = papers.map((paper) => {
      const lKey = laneIdx.has(paper.purpose) ? paper.purpose : "background";
      const li = laneIdx.get(lKey) ?? 2;
      const lb = laneBounds[li];
      const yr = paper.year && paper.year > 1800 && paper.year < 2100 ? paper.year : maxYear;
      const slotKey = `${yr}:${li}`;
      const stackIdx = byYearLane.get(slotKey) ?? 0;
      const stackTotal = byYearLaneTotal.get(slotKey) ?? 1;
      byYearLane.set(slotKey, stackIdx + 1);

      // Keep every paper strictly inside its own purpose lane with clean spacing
      const usableHalfH = Math.max(10, lb.height / 2 - 12);
      const maxRowsPerCol = Math.max(1, Math.floor((usableHalfH * 2) / 11));
      const col = Math.floor(stackIdx / maxRowsPerCol);
      const row = stackIdx % maxRowsPerCol;
      const rowsInThisCol = Math.min(maxRowsPerCol, stackTotal - col * maxRowsPerCol);
      const rowStep = rowsInThisCol > 1 ? Math.min(11.5, (usableHalfH * 2) / (rowsInThisCol - 1)) : 0;
      const centeredRowY = rowsInThisCol > 1 ? (row - (rowsInThisCol - 1) / 2) * rowStep : 0;
      const totalCols = Math.ceil(stackTotal / maxRowsPerCol);
      const colOffsetX = totalCols > 1 ? (col - (totalCols - 1) / 2) * 9.5 : 0;

      const baseX = padL + ((yr - minYear) / yearSpan) * plotW;

      return {
        paper,
        lane: LANES[li],
        year: yr,
        x: Math.max(padL + 10, Math.min(W - padR - 10, baseX + colOffsetX)),
        y: Math.max(lb.top + 10, Math.min(lb.bottom - 10, lb.center + centeredRowY)),
      };
    });

    // Clean temporal backbone linking year centroids per lane (no cluttered intra-year zig-zags)
    const backboneEdges: Array<{ x1: number; y1: number; x2: number; y2: number; color: string }> = [];
    for (const lane of LANES) {
      const yearGroups = new Map<number, Array<{ x: number; y: number }>>();
      for (const n of nodes) {
        if (n.lane.key !== lane.key) continue;
        const arr = yearGroups.get(n.year) ?? [];
        arr.push({ x: n.x, y: n.y });
        yearGroups.set(n.year, arr);
      }
      const sortedYears = Array.from(yearGroups.keys()).sort((a, b) => a - b);
      for (let i = 1; i < sortedYears.length; i++) {
        const prev = yearGroups.get(sortedYears[i - 1])!;
        const curr = yearGroups.get(sortedYears[i])!;
        const px = prev.reduce((s, p) => s + p.x, 0) / prev.length;
        const py = prev.reduce((s, p) => s + p.y, 0) / prev.length;
        const cx = curr.reduce((s, p) => s + p.x, 0) / curr.length;
        const cy = curr.reduce((s, p) => s + p.y, 0) / curr.length;
        backboneEdges.push({ x1: px, y1: py, x2: cx, y2: cy, color: lane.color });
      }
    }

    // Well-spaced clickable year ticks that never collide with the final tick
    const uniqueYears = Array.from(new Set(nodes.map((n) => n.year))).sort((a, b) => a - b);
    const tickSet = new Set<number>();
    const tickCount = Math.min(6, uniqueYears.length);
    const ticks: number[] = [];
    if (uniqueYears.length <= 6) {
      for (const yr of uniqueYears) ticks.push(yr);
    } else {
      for (let i = 0; i < tickCount; i++) {
        const idx = Math.round((i / Math.max(1, tickCount - 1)) * (uniqueYears.length - 1));
        const val = uniqueYears[idx];
        if (!tickSet.has(val)) {
          tickSet.add(val);
          ticks.push(val);
        }
      }
    }

    return { W, H, padL, padR, padT, padB, plotW, plotH, minYear, maxYear, yearSpan, laneBounds, nodes, backboneEdges, ticks };
  }, [papers]);

  const selectedNode =
    layout.nodes.find((n) => n.paper.id === selectedId) ?? layout.nodes[0] ?? null;
  const activeNode =
    (hoveredId ? layout.nodes.find((n) => n.paper.id === hoveredId) : null) ?? selectedNode;
  const activeYear = selectedNode?.year ?? null;

  const sameYearNodes = useMemo(() => {
    if (activeYear === null) return [];
    return layout.nodes
      .filter((n) => n.year === activeYear)
      .sort((a, b) => a.paper.title.localeCompare(b.paper.title));
  }, [layout.nodes, activeYear]);

  const hoveredYearPeers = useMemo(() => {
    if (!activeNode) return [];
    return layout.nodes.filter(
      (n) => n.year === activeNode.year && n.paper.id !== activeNode.paper.id
    );
  }, [layout.nodes, activeNode]);

  if (papers.length === 0) {
    return (
      <div
        data-testid="literature-constellation-empty"
        className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground"
      >
        No papers available to plot yet. Save papers to explore the constellation map.
      </div>
    );
  }

  const activeYearX = activeNode
    ? layout.padL + ((activeNode.year - layout.minYear) / layout.yearSpan) * layout.plotW
    : 0;
  const calloutText = activeNode ? `${activeNode.year} · ${truncateLabel(activeNode.paper.title, 34)}` : "";
  const calloutW = Math.min(280, Math.max(120, calloutText.length * 6.2 + 18));
  const calloutX = activeNode
    ? Math.max(layout.padL + 2, Math.min(layout.W - layout.padR - calloutW - 2, activeNode.x - calloutW / 2))
    : 0;
  const calloutY = activeNode ? Math.max(6, activeNode.y - 30) : 6;

  const handleJumpToYear = (yr: number) => {
    const first = layout.nodes.find((n) => n.year === yr);
    if (first) {
      setSelectedId(first.paper.id);
      onSelectPaper?.(first.paper);
    }
  };

  return (
    <div data-testid="literature-constellation" className={cn("space-y-3", className)}>
      <div className="overflow-x-auto rounded-lg border border-border bg-gradient-to-b from-muted/20 via-background to-muted/15 p-2">
        <svg
          viewBox={`0 0 ${layout.W} ${layout.H}`}
          className="h-auto min-w-[580px] w-full text-foreground"
          role="group"
          aria-label="Literature constellation map by publication year and purpose"
        >
          {/* Active year vertical guide band */}
          {activeNode && (
            <rect
              x={activeYearX - 10}
              y={layout.padT}
              width={20}
              height={layout.plotH}
              rx={4}
              fill={activeNode.lane.color}
              fillOpacity={0.08}
            />
          )}

          {/* Lane guides */}
          {LANES.map((lane, i) => {
            const lb = layout.laneBounds[i];
            const cy = lb.center;
            const sepY = lb.bottom;
            return (
              <g key={lane.key}>
                <text
                  x={layout.padL - 12}
                  y={cy + 4}
                  textAnchor="end"
                  fontSize="11"
                  fill="currentColor"
                  fillOpacity={0.72}
                >
                  {lane.label}
                </text>
                <line
                  x1={layout.padL}
                  y1={cy}
                  x2={layout.W - layout.padR}
                  y2={cy}
                  stroke={lane.color}
                  strokeOpacity={0.14}
                  strokeDasharray="3 5"
                />
                {i < LANES.length - 1 && (
                  <line
                    x1={layout.padL}
                    y1={sepY}
                    x2={layout.W - layout.padR}
                    y2={sepY}
                    stroke="currentColor"
                    strokeOpacity={0.09}
                  />
                )}
              </g>
            );
          })}

          {/* Year axis */}
          <line
            x1={layout.padL}
            y1={layout.H - layout.padB}
            x2={layout.W - layout.padR}
            y2={layout.H - layout.padB}
            stroke="currentColor"
            strokeOpacity={0.2}
          />
          {layout.ticks.map((yr) => {
            const x = layout.padL + ((yr - layout.minYear) / layout.yearSpan) * layout.plotW;
            const isSelectedYear = activeYear === yr;
            return (
              <g
                key={yr}
                role="button"
                tabIndex={0}
                aria-label={`Jump to year ${yr}`}
                className="cursor-pointer focus:outline-none"
                onClick={() => handleJumpToYear(yr)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleJumpToYear(yr);
                  }
                }}
              >
                <line
                  x1={x}
                  y1={layout.H - layout.padB}
                  x2={x}
                  y2={layout.H - layout.padB + 6}
                  stroke={isSelectedYear ? "var(--primary)" : "currentColor"}
                  strokeOpacity={isSelectedYear ? 0.95 : 0.35}
                  strokeWidth={isSelectedYear ? 1.8 : 1}
                />
                <text
                  x={x}
                  y={layout.H - layout.padB + 21}
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight={isSelectedYear ? 700 : 400}
                  fill={isSelectedYear ? "var(--primary)" : "currentColor"}
                  fillOpacity={isSelectedYear ? 1 : 0.72}
                >
                  {yr}
                </text>
              </g>
            );
          })}

          {/* Clean lane centroid backbone */}
          {layout.backboneEdges.map((e, i) => (
            <line
              key={`bb-${i}`}
              x1={e.x1}
              y1={e.y1}
              x2={e.x2}
              y2={e.y2}
              stroke={e.color}
              strokeOpacity={0.24}
              strokeWidth={1.35}
            />
          ))}

          {/* Subtle spokes connecting active paper to same-year peers */}
          {activeNode &&
            hoveredYearPeers.map((peer) => (
              <line
                key={`peer-${peer.paper.id}`}
                x1={activeNode.x}
                y1={activeNode.y}
                x2={peer.x}
                y2={peer.y}
                stroke={activeNode.lane.color}
                strokeOpacity={0.42}
                strokeWidth={1.1}
                strokeDasharray="2 2"
              />
            ))}

          {/* Paper nodes with generous invisible hit target */}
          {layout.nodes.map((node) => {
            const isActive = activeNode?.paper.id === node.paper.id;
            const isSameYear = activeNode?.year === node.year;
            const hasPdf = Boolean(node.paper.symlink_path);
            const dimmed = Boolean(activeNode && !isSameYear && !isActive);
            return (
              <g
                key={node.paper.id}
                transform={`translate(${node.x}, ${node.y})`}
                className="cursor-pointer focus:outline-none"
                tabIndex={0}
                role="button"
                data-testid={`constellation-node-${node.paper.id}`}
                aria-label={`${node.paper.title} (${node.year}, ${node.paper.purpose})`}
                onMouseEnter={() => setHoveredId(node.paper.id)}
                onMouseLeave={() => setHoveredId((cur) => (cur === node.paper.id ? null : cur))}
                onFocus={() => setHoveredId(node.paper.id)}
                onBlur={() => setHoveredId((cur) => (cur === node.paper.id ? null : cur))}
                onClick={() => {
                  setSelectedId(node.paper.id);
                  onSelectPaper?.(node.paper);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedId(node.paper.id);
                    onSelectPaper?.(node.paper);
                  }
                }}
              >
                {/* Invisible hit area so dots are effortless to pinpoint & click */}
                <circle r={11} fill="transparent" />
                {isActive && (
                  <>
                    <circle r={12.5} fill={node.lane.color} fillOpacity={0.22} />
                    <circle r={8.5} fill="none" stroke={node.lane.color} strokeWidth={1.5} />
                  </>
                )}
                {node.paper.is_retracted && (
                  <circle r={8.5} fill="none" stroke="#ef4444" strokeWidth={1.6} />
                )}
                {hasPdf && !node.paper.is_retracted && (
                  <circle r={7.2} fill="none" stroke={node.lane.color} strokeOpacity={dimmed ? 0.25 : 0.65} strokeWidth={1.25} />
                )}
                <circle
                  r={isActive ? 5.8 : isSameYear ? 4.8 : 4.2}
                  fill={node.lane.color}
                  fillOpacity={dimmed ? 0.38 : hasPdf ? 0.98 : 0.8}
                  stroke="var(--background)"
                  strokeWidth={1.2}
                >
                  <title>{`${node.paper.title} (${node.year})`}</title>
                </circle>
              </g>
            );
          })}

          {/* Floating pinpoint callout pill near active paper */}
          {activeNode && (
            <g className="pointer-events-none" data-testid="constellation-callout">
              <rect
                x={calloutX}
                y={calloutY}
                width={calloutW}
                height={20}
                rx={10}
                fill="var(--popover)"
                stroke={activeNode.lane.color}
                strokeOpacity={0.7}
                strokeWidth={1}
              />
              <text
                x={calloutX + calloutW / 2}
                y={calloutY + 13.5}
                textAnchor="middle"
                fontSize="10.5"
                fontWeight={600}
                fill="var(--popover-foreground)"
              >
                {calloutText}
              </text>
            </g>
          )}
        </svg>
      </div>

      {/* Selected Paper Inspector + Same-Year Papers Explorer */}
      {selectedNode && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div
            data-testid="constellation-inspector"
            className="flex flex-col justify-between gap-2.5 rounded-lg border border-border bg-muted/25 p-3 text-xs lg:col-span-6"
          >
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Selected Paper
              </div>
              <div className="font-semibold leading-snug text-foreground">
                {selectedNode.paper.title}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                <span className="font-medium text-foreground tabular-nums">{selectedNode.year}</span>
                {selectedNode.paper.venue && (
                  <span className="max-w-[240px] truncate">· {selectedNode.paper.venue}</span>
                )}
                <Tag>{selectedNode.paper.purpose}</Tag>
                {selectedNode.paper.symlink_path && (
                  <Status tone="success">
                    <FileText className="h-3 w-3" aria-hidden="true" />
                    PDF linked
                  </Status>
                )}
                {selectedNode.paper.is_retracted && (
                  <Status tone="danger">
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    Retracted
                  </Status>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {selectedNode.paper.symlink_path && projectSlug && (
                <Link
                  to={`/projects/${encodeURIComponent(projectSlug)}/files?path=${encodeURIComponent(selectedNode.paper.symlink_path)}`}
                  data-testid="constellation-open-pdf"
                  className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/15"
                >
                  <FileText className="h-3 w-3" aria-hidden="true" />
                  Open PDF
                </Link>
              )}
              {selectedNode.paper.doi && safeExternalHref(`https://doi.org/${selectedNode.paper.doi}`) && (
                <a
                  href={safeExternalHref(`https://doi.org/${selectedNode.paper.doi}`) ?? undefined}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                >
                  DOI <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              )}
            </div>
          </div>

          <div
            data-testid="constellation-year-list"
            className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-xs lg:col-span-6"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                <Calendar className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>
                  Papers from {selectedNode.year}{" "}
                  <span className="font-normal text-muted-foreground tabular-nums">
                    ({sameYearNodes.length})
                  </span>
                </span>
              </div>
              <span className="text-[11px] text-muted-foreground">Click any row to pinpoint</span>
            </div>
            <div className="max-h-[148px] space-y-1 overflow-y-auto pr-1">
              {sameYearNodes.map((n) => {
                const isSel = n.paper.id === selectedNode.paper.id;
                return (
                  <button
                    key={n.paper.id}
                    type="button"
                    data-testid={`constellation-year-item-${n.paper.id}`}
                    onMouseEnter={() => setHoveredId(n.paper.id)}
                    onMouseLeave={() => setHoveredId((cur) => (cur === n.paper.id ? null : cur))}
                    onClick={() => {
                      setSelectedId(n.paper.id);
                      onSelectPaper?.(n.paper);
                    }}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left transition-colors",
                      isSel
                        ? "border-primary/50 bg-primary/10 text-foreground"
                        : "border-transparent bg-muted/30 text-muted-foreground hover:border-border hover:bg-muted/60 hover:text-foreground"
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: n.lane.color }}
                        aria-hidden="true"
                      />
                      <span className={cn("truncate", isSel && "font-medium text-foreground")}>
                        {n.paper.title}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {n.paper.symlink_path && (
                        <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                          PDF
                        </span>
                      )}
                      {n.paper.is_retracted && (
                        <span className="rounded bg-red-500/15 px-1 py-0.5 text-[10px] font-medium text-red-700 dark:text-red-300">
                          Retracted
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border border-teal-500/80 bg-teal-500" />
            Ring = PDF linked locally
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border border-red-500 bg-slate-400" />
            Red ring = retracted
          </span>
          <span>Click any dot or year tick to inspect papers from that year.</span>
        </div>
        <QuickFeedbackBar surface="literature_map" label="Map helpful?" />
      </div>
    </div>
  );
}

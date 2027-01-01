import { useMemo, useState } from "react";
import { AlertTriangle, ExternalLink, FileText } from "lucide-react";
import { Status, Tag } from "@/components/ui/status";
import { safeExternalHref } from "@/lib/urls";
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
  onSelectPaper?: (paper: ConstellationPaper) => void;
  className?: string;
}

/**
 * Interactive SVG Literature Constellation Map plotting papers by Publication Year
 * (x-axis) × Purpose lane (y-axis), with constellation links across adjacent years.
 */
export function LiteratureConstellation({
  papers,
  onSelectPaper,
  className,
}: LiteratureConstellationProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const layout = useMemo(() => {
    const W = 720;
    const H = 292;
    const padL = 96;
    const padR = 28;
    const padT = 26;
    const padB = 42;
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

    // Dynamically weight lane heights so a dominant lane stays spacious while empty lanes stay sleek
    const rawCounts = LANES.map((l) =>
      papers.filter((p) => (laneIdx.has(p.purpose) ? p.purpose : "background") === l.key).length
    );
    const totalWeights = rawCounts.map((c) => (c === 0 ? 0.55 : Math.min(3.2, 0.9 + Math.sqrt(c) * 0.28)));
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

      // Keep every paper strictly inside its own purpose lane band
      const usableHalfH = Math.max(8, lb.height / 2 - 10);
      const maxRowsPerCol = Math.max(1, Math.floor((usableHalfH * 2) / 9));
      const col = Math.floor(stackIdx / maxRowsPerCol);
      const row = stackIdx % maxRowsPerCol;
      const rowsInThisCol = Math.min(maxRowsPerCol, stackTotal - col * maxRowsPerCol);
      const rowStep = rowsInThisCol > 1 ? Math.min(9.5, (usableHalfH * 2) / (rowsInThisCol - 1)) : 0;
      const centeredRowY = rowsInThisCol > 1 ? (row - (rowsInThisCol - 1) / 2) * rowStep : 0;
      const totalCols = Math.ceil(stackTotal / maxRowsPerCol);
      const colOffsetX = totalCols > 1 ? (col - (totalCols - 1) / 2) * 8.5 : 0;

      const baseX = padL + ((yr - minYear) / yearSpan) * plotW;

      return {
        paper,
        lane: LANES[li],
        year: yr,
        x: Math.max(padL + 8, Math.min(W - padR - 8, baseX + colOffsetX)),
        y: Math.max(lb.top + 8, Math.min(lb.bottom - 8, lb.center + centeredRowY)),
      };
    });

    // Subtle constellation edges linking adjacent nodes inside each lane
    const edges: Array<{ x1: number; y1: number; x2: number; y2: number; color: string }> = [];
    for (const lane of LANES) {
      const laneNodes = nodes
        .filter((n) => n.lane.key === lane.key)
        .sort((a, b) => a.x - b.x || a.y - b.y);
      for (let i = 1; i < laneNodes.length; i++) {
        const prev = laneNodes[i - 1];
        const curr = laneNodes[i];
        if (Math.hypot(curr.x - prev.x, curr.y - prev.y) <= 135) {
          edges.push({ x1: prev.x, y1: prev.y, x2: curr.x, y2: curr.y, color: lane.color });
        }
      }
    }

    // Well-spaced year ticks that never collide with the final tick
    const tickSet = new Set<number>();
    const tickCount = Math.min(6, yearSpan + 1);
    const ticks: number[] = [];
    for (let i = 0; i < tickCount; i++) {
      const val = Math.round(minYear + (i / Math.max(1, tickCount - 1)) * yearSpan);
      if (!tickSet.has(val)) {
        tickSet.add(val);
        ticks.push(val);
      }
    }

    return { W, H, padL, padR, padT, padB, plotW, plotH, minYear, maxYear, yearSpan, laneBounds, nodes, edges, ticks };
  }, [papers]);

  const activeNode =
    layout.nodes.find((n) => n.paper.id === (hoveredId ?? selectedId)) ??
    layout.nodes[0] ??
    null;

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

  return (
    <div data-testid="literature-constellation" className={cn("space-y-3", className)}>
      <div className="overflow-x-auto rounded-lg border border-border bg-gradient-to-b from-muted/20 via-background to-muted/15 p-2">
        <svg
          viewBox={`0 0 ${layout.W} ${layout.H}`}
          className="h-auto min-w-[560px] w-full text-foreground"
          role="img"
          aria-label="Literature constellation map by publication year and purpose"
        >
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
                  fillOpacity={0.68}
                >
                  {lane.label}
                </text>
                <line
                  x1={layout.padL}
                  y1={cy}
                  x2={layout.W - layout.padR}
                  y2={cy}
                  stroke={lane.color}
                  strokeOpacity={0.12}
                  strokeDasharray="3 5"
                />
                {i < LANES.length - 1 && (
                  <line
                    x1={layout.padL}
                    y1={sepY}
                    x2={layout.W - layout.padR}
                    y2={sepY}
                    stroke="currentColor"
                    strokeOpacity={0.08}
                  />
                )}
              </g>
            );
          })}

          {/* Year axis ticks */}
          <line
            x1={layout.padL}
            y1={layout.H - layout.padB}
            x2={layout.W - layout.padR}
            y2={layout.H - layout.padB}
            stroke="currentColor"
            strokeOpacity={0.18}
          />
          {layout.ticks.map((yr) => {
            const x = layout.padL + ((yr - layout.minYear) / layout.yearSpan) * layout.plotW;
            return (
              <g key={yr}>
                <line
                  x1={x}
                  y1={layout.H - layout.padB}
                  x2={x}
                  y2={layout.H - layout.padB + 5}
                  stroke="currentColor"
                  strokeOpacity={0.35}
                />
                <text
                  x={x}
                  y={layout.H - layout.padB + 18}
                  textAnchor="middle"
                  fontSize="11"
                  fill="currentColor"
                  fillOpacity={0.68}
                >
                  {yr}
                </text>
              </g>
            );
          })}

          {/* Constellation edges */}
          {layout.edges.map((e, i) => (
            <line
              key={i}
              x1={e.x1}
              y1={e.y1}
              x2={e.x2}
              y2={e.y2}
              stroke={e.color}
              strokeOpacity={0.22}
              strokeWidth={1}
            />
          ))}

          {/* Paper nodes */}
          {layout.nodes.map((node) => {
            const isActive = activeNode?.paper.id === node.paper.id;
            const hasPdf = Boolean(node.paper.symlink_path);
            return (
              <g
                key={node.paper.id}
                transform={`translate(${node.x}, ${node.y})`}
                className="cursor-pointer"
                tabIndex={0}
                role="button"
                aria-label={`${node.paper.title} (${node.paper.year ?? "n.d."}, ${node.paper.purpose})`}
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
                {isActive && (
                  <circle r={11} fill={node.lane.color} fillOpacity={0.22} />
                )}
                {node.paper.is_retracted && (
                  <circle r={8.5} fill="none" stroke="#ef4444" strokeWidth={1.6} />
                )}
                {hasPdf && !node.paper.is_retracted && (
                  <circle r={7.5} fill="none" stroke={node.lane.color} strokeOpacity={0.55} strokeWidth={1.2} />
                )}
                <circle
                  r={isActive ? 5.6 : 4.4}
                  fill={node.lane.color}
                  fillOpacity={hasPdf ? 0.96 : 0.72}
                  stroke="var(--background)"
                  strokeWidth={1.2}
                >
                  <title>{`${node.paper.title} (${node.paper.year ?? "n.d."})`}</title>
                </circle>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Hover / Selected inspector strip */}
      {activeNode && (
        <div
          data-testid="constellation-inspector"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="truncate font-semibold text-foreground">{activeNode.paper.title}</div>
            <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
              <span>{activeNode.paper.year ?? "Year n.d."}</span>
              {activeNode.paper.venue && (
                <span className="truncate max-w-[260px]">· {activeNode.paper.venue}</span>
              )}
              <Tag>{activeNode.paper.purpose}</Tag>
              {activeNode.paper.symlink_path && (
                <Status tone="success">
                  <FileText className="h-3 w-3" aria-hidden="true" />
                  PDF linked
                </Status>
              )}
              {activeNode.paper.is_retracted && (
                <Status tone="danger">
                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                  Retracted
                </Status>
              )}
            </div>
          </div>
          {activeNode.paper.doi && safeExternalHref(`https://doi.org/${activeNode.paper.doi}`) && (
            <a
              href={safeExternalHref(`https://doi.org/${activeNode.paper.doi}`) ?? undefined}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-background px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            >
              DOI <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full border border-blue-500/70 bg-blue-500" />
          Ring = PDF linked locally
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full border border-red-500 bg-slate-400" />
          Red ring = retracted
        </span>
        <span>Hover or click any node to inspect paper details.</span>
      </div>
    </div>
  );
}

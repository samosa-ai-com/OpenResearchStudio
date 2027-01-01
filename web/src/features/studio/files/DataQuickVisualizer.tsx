import { useMemo, useState } from "react";
import { BarChart3, CheckCircle2, LineChart, AlertTriangle, XCircle } from "lucide-react";
import { Status } from "@/components/ui/status";
import { plural } from "@/lib/labels";
import { cn } from "@/lib/utils";

function toFiniteNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const cleaned = raw.trim().replace(/,/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function fmtNum(n: number): string {
  if (Math.abs(n) >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 1 });
  if (Math.abs(n) >= 10) return n.toFixed(2).replace(/\.00$/, "");
  if (Math.abs(n) >= 0.01 || n === 0) return n.toFixed(3).replace(/\.?0+$/, "");
  return n.toExponential(2);
}

export function CsvQuickChart({
  headers,
  rows,
}: {
  headers: string[];
  rows: string[][];
}) {
  const [chartType, setChartType] = useState<"bar" | "line">("bar");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const numericCols = useMemo(() => {
    const out: Array<{ idx: number; name: string }> = [];
    for (let ci = 0; ci < headers.length; ci += 1) {
      let nonEmpty = 0;
      let numeric = 0;
      for (const r of rows) {
        const val = (r[ci] ?? "").trim();
        if (!val) continue;
        nonEmpty += 1;
        if (toFiniteNumber(val) !== null) numeric += 1;
      }
      if (nonEmpty > 0 && numeric / nonEmpty >= 0.6) {
        out.push({ idx: ci, name: headers[ci] || `col_${ci + 1}` });
      }
    }
    return out;
  }, [headers, rows]);

  const defaultLabelIdx = useMemo(() => {
    const numericSet = new Set(numericCols.map((c) => c.idx));
    const firstNonNum = headers.findIndex((_, idx) => !numericSet.has(idx));
    return firstNonNum >= 0 ? firstNonNum : -1;
  }, [headers, numericCols]);

  const [yColIdx, setYColIdx] = useState<number>(() => numericCols[0]?.idx ?? -1);
  const [xColIdx, setXColIdx] = useState<number>(defaultLabelIdx);

  const resolvedY = numericCols.some((c) => c.idx === yColIdx)
    ? yColIdx
    : (numericCols[0]?.idx ?? -1);
  const resolvedX =
    xColIdx === -1 || (xColIdx >= 0 && xColIdx < headers.length) ? xColIdx : defaultLabelIdx;

  const series = useMemo(() => {
    if (resolvedY < 0) return [];
    const pts: Array<{ label: string; value: number }> = [];
    for (let ri = 0; ri < rows.length && pts.length < 40; ri += 1) {
      const row = rows[ri];
      if (!row) continue;
      const n = toFiniteNumber(row[resolvedY]);
      if (n === null || !Number.isFinite(n)) continue;
      const label =
        resolvedX >= 0 && row[resolvedX]
          ? String(row[resolvedX]).trim().slice(0, 18)
          : `#${ri + 1}`;
      pts.push({ label, value: n });
    }
    return pts;
  }, [rows, resolvedX, resolvedY]);

  const stats = useMemo(() => {
    if (series.length === 0) return null;
    const vals = series.map((s) => s.value).sort((a, b) => a - b);
    const sum = vals.reduce((acc, v) => acc + v, 0);
    const mid = Math.floor(vals.length / 2);
    const median =
      vals.length % 2 === 0 ? (vals[mid - 1] + vals[mid]) / 2 : vals[mid];
    return {
      n: vals.length,
      min: vals[0],
      max: vals[vals.length - 1],
      mean: sum / vals.length,
      median,
    };
  }, [series]);

  if (numericCols.length === 0 || !stats) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-muted-foreground">
        <BarChart3 className="h-6 w-6 opacity-50" aria-hidden="true" />
        <p className="font-medium text-foreground">No numeric columns detected</p>
        <p className="max-w-xs">
          Switch back to Table view to inspect text-only columns, or ask the agent to plot this table.
        </p>
      </div>
    );
  }

  const width = 680;
  const height = 276;
  const pad = { top: 20, right: 20, bottom: 68, left: 54 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const minVal = Math.min(0, stats.min);
  const rawMax = stats.max === minVal ? minVal + 1 : stats.max;
  const span = rawMax - minVal;
  const maxVal = Number.isFinite(span) && span > 0 ? rawMax : minVal + 1;
  const safeSpan = Number.isFinite(maxVal - minVal) && maxVal - minVal > 0 ? maxVal - minVal : 1;
  const yOf = (v: number) => {
    const ratio = (v - minVal) / safeSpan;
    const raw = pad.top + plotH - ratio * plotH;
    return Number.isFinite(raw) ? raw : pad.top + plotH;
  };
  const yZero = yOf(0);
  const stepX = plotW / Math.max(1, series.length);
  const barW = Math.max(6, Math.min(36, stepX * 0.66));
  const yTicks = [minVal, (minVal + maxVal) / 2, maxVal];
  const labelStride = Math.max(1, Math.ceil(series.length / 10));

  const linePoints = series
    .map((pt, i) => `${pad.left + stepX * i + stepX / 2},${yOf(pt.value)}`)
    .join(" ");

  const activePoint = hoverIdx !== null ? series[hoverIdx] : null;

  return (
    <div className="ors-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-auto bg-background p-5">
      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            <button
              type="button"
              onClick={() => setChartType("bar")}
              className={cn(
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors",
                chartType === "bar" ? "bg-background text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
              )}
            >
              <BarChart3 className="h-3 w-3" aria-hidden="true" />
              Bar
            </button>
            <button
              type="button"
              onClick={() => setChartType("line")}
              className={cn(
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors",
                chartType === "line" ? "bg-background text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
              )}
            >
              <LineChart className="h-3 w-3" aria-hidden="true" />
              Line
            </button>
          </div>

          <label className="flex items-center gap-1.5 text-muted-foreground">
            <span>X:</span>
            <select
              aria-label="X-axis column"
              value={resolvedX}
              onChange={(e) => setXColIdx(Number(e.target.value))}
              className="h-7 rounded border border-input bg-background px-2 text-xs text-foreground"
            >
              <option value={-1}>Row #</option>
              {headers.map((h, i) => (
                <option key={`${h}-${i}`} value={i}>
                  {h || `col_${i + 1}`}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-muted-foreground">
            <span>Y:</span>
            <select
              aria-label="Y-axis metric column"
              value={resolvedY}
              onChange={(e) => setYColIdx(Number(e.target.value))}
              className="h-7 rounded border border-input bg-background px-2 text-xs text-foreground"
            >
              {numericCols.map((c) => (
                <option key={c.idx} value={c.idx}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="text-xs tabular-nums text-muted-foreground">
          {activePoint ? (
            <span className="font-medium text-foreground">
              {activePoint.label}: {fmtNum(activePoint.value)}
            </span>
          ) : rows.length > 40 ? (
            "Showing first 40 numeric rows"
          ) : (
            `${series.length} plotted points`
          )}
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {[
          { label: "N", value: String(stats.n) },
          { label: "Min", value: fmtNum(stats.min) },
          { label: "Median", value: fmtNum(stats.median) },
          { label: "Mean", value: fmtNum(stats.mean) },
          { label: "Max", value: fmtNum(stats.max) },
        ].map((k) => (
          <div
            key={k.label}
            className="rounded-md border border-border bg-card px-3 py-2"
          >
            <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {k.label}
            </div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {k.value}
            </div>
          </div>
        ))}
      </div>

      {/* Responsive SVG Chart */}
      <div className="rounded-lg border border-border bg-card p-3">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full text-foreground"
          role="img"
          aria-label={`Chart of ${headers[resolvedY] ?? "metric"}`}
        >
          {yTicks.map((t, ti) => {
            const yy = yOf(t);
            return (
              <g key={ti}>
                <line
                  x1={pad.left}
                  x2={width - pad.right}
                  y1={yy}
                  y2={yy}
                  stroke="currentColor"
                  strokeOpacity={0.12}
                  strokeDasharray={t === 0 ? undefined : "3 3"}
                />
                <text
                  x={pad.left - 8}
                  y={yy + 4.5}
                  textAnchor="end"
                  fontSize="13"
                  fill="currentColor"
                  fillOpacity={0.75}
                >
                  {fmtNum(t)}
                </text>
              </g>
            );
          })}

          {chartType === "bar" ? (
            series.map((pt, i) => {
              const cx = pad.left + stepX * i + stepX / 2;
              const yTop = Math.min(yOf(pt.value), yZero);
              const bh = Math.max(2, Math.abs(yZero - yOf(pt.value)));
              const isHover = hoverIdx === i;
              return (
                <g
                  key={i}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                >
                  <rect
                    x={cx - barW / 2}
                    y={yTop}
                    width={barW}
                    height={bh}
                    rx={3}
                    fill="var(--hue-blue)"
                    fillOpacity={isHover ? 0.95 : 0.78}
                  />
                </g>
              );
            })
          ) : (
            <g>
              <polyline
                fill="none"
                stroke="var(--hue-blue)"
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={linePoints}
              />
              {series.map((pt, i) => {
                const cx = pad.left + stepX * i + stepX / 2;
                const cy = yOf(pt.value);
                const isHover = hoverIdx === i;
                return (
                  <circle
                    key={i}
                    cx={cx}
                    cy={cy}
                    r={isHover ? 5.5 : 3.5}
                    fill="var(--hue-blue)"
                    stroke="var(--card)"
                    strokeWidth="1.5"
                    onMouseEnter={() => setHoverIdx(i)}
                    onMouseLeave={() => setHoverIdx(null)}
                  />
                );
              })}
            </g>
          )}

          {series.map((pt, i) =>
            i % labelStride === 0 ? (
              <text
                key={`lbl-${i}`}
                x={pad.left + stepX * i + stepX / 2}
                y={height - pad.bottom + 16}
                textAnchor="end"
                fontSize="13"
                fill="currentColor"
                fillOpacity={0.75}
                transform={`rotate(-28 ${pad.left + stepX * i + stepX / 2} ${height - pad.bottom + 16})`}
              >
                {pt.label}
              </text>
            ) : null
          )}
        </svg>
      </div>
    </div>
  );
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function collectNumericMetrics(obj: Record<string, unknown>): Array<{ label: string; value: number }> {
  const out: Array<{ label: string; value: number }> = [];
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "number" && Number.isFinite(v)) {
      out.push({ label: k, value: v });
    } else if (isPlainRecord(v)) {
      for (const [sk, sv] of Object.entries(v)) {
        if (typeof sv === "number" && Number.isFinite(sv)) {
          out.push({ label: `${k}.${sk}`, value: sv });
        }
      }
    }
    if (out.length >= 24) break;
  }
  return out;
}

/**
 * Determine whether a JSON file should default to the Visual card/KPI view
 * (pilot report cards, metrics files, figure manifests, numeric objects).
 */
export function hasVisualJsonShape(rawText: string, filePath = ""): boolean {
  const lower = filePath.toLowerCase();
  if (
    lower.includes("pilot_report") ||
    lower.endsWith("metrics.json") ||
    lower.includes("figures_manifest")
  ) {
    return true;
  }
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (Array.isArray(parsed)) {
      return parsed.length > 0 && isPlainRecord(parsed[0]);
    }
    if (isPlainRecord(parsed)) {
      if (
        ("verdict" in parsed || "recommendation" in parsed) &&
        ("score" in parsed || "feasibility_score" in parsed || "checks" in parsed || "warnings" in parsed)
      ) {
        return true;
      }
      return collectNumericMetrics(parsed).length >= 2;
    }
  } catch {
    return false;
  }
  return false;
}

export function JsonQuickVisualizer({
  rawText,
  filePath = "",
}: {
  rawText: string;
  filePath?: string;
}) {
  const [showAllRows, setShowAllRows] = useState(false);

  const parsed = useMemo(() => {
    try {
      return { ok: true as const, data: JSON.parse(rawText) as unknown };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : "Invalid JSON" };
    }
  }, [rawText]);

  if (!parsed.ok) {
    return (
      <div className="p-6 text-xs text-destructive">
        Cannot render visual summary — JSON parse error: {parsed.error}
      </div>
    );
  }

  const data = parsed.data;

  // 1. Pilot Report Card
  if (
    isPlainRecord(data) &&
    ("verdict" in data || "recommendation" in data || filePath.toLowerCase().includes("pilot_report")) &&
    ("score" in data || "feasibility_score" in data || "checks" in data || "warnings" in data)
  ) {
    const rawScore = Number(data.feasibility_score ?? data.score ?? 0);
    const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, rawScore)) : 0;
    const verdict = String(data.recommendation ?? data.verdict ?? "UNKNOWN").toUpperCase();
    const rawChecks = Array.isArray(data.checks)
      ? data.checks
      : isPlainRecord(data.checks)
        ? Object.entries(data.checks).map(([name, val]) => ({
            name,
            ...(isPlainRecord(val) ? val : { value: val }),
          }))
        : [];
    const fallbackChecks: Array<Record<string, unknown>> = [];
    if (rawChecks.length === 0) {
      if (data.missing_pct !== undefined) {
        const mp = Number(data.missing_pct);
        fallbackChecks.push({ name: "Missingness", status: mp > 20 ? "fail" : mp > 5 ? "warn" : "pass", detail: `${mp}% missing cells in sample` });
      }
      if (data.has_group_id !== undefined) {
        fallbackChecks.push({ name: "Subject / Group ID", status: data.has_group_id ? "warn" : "pass", detail: data.has_group_id ? "Enforce GroupKFold / LOSO" : "None detected" });
      }
      if (Array.isArray(data.phi_findings)) {
        fallbackChecks.push({ name: "PHI Column Scan", status: data.phi_findings.length > 0 ? "warn" : "pass", detail: data.phi_findings.length > 0 ? plural(data.phi_findings.length, "finding") : "Clean" });
      }
      if (Array.isArray(data.warnings)) {
        for (const w of data.warnings) {
          fallbackChecks.push({ name: "Advisory", status: "warn", detail: String(w) });
        }
      }
    }
    const checks = rawChecks.length > 0 ? rawChecks : fallbackChecks;
    const variant =
      verdict === "GO" || verdict === "PASS"
        ? "success"
        : verdict === "CAUTION" || verdict === "WARN"
          ? "warning"
          : "neutral";

    return (
      <div className="ors-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-auto bg-background p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-card p-4">
          <div className="space-y-1">
            <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Pilot Feasibility Report Card
            </div>
            <div className="flex items-center gap-2.5">
              <Status tone={variant}>
                {verdict}
              </Status>
              <span className="font-mono text-2xl font-bold tabular-nums text-foreground">
                {score}/100
              </span>
            </div>
          </div>
          <div className="w-full max-w-xs space-y-1">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>Readiness Score</span>
              <span className="tabular-nums">{score}%</span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-muted">
              <div
                className={cn(
                  "h-full rounded-full transition-all",
                  score >= 75 ? "bg-success-fill" : score >= 50 ? "bg-warning-fill" : "bg-danger-fill"
                )}
                style={{ width: `${score}%` }}
              />
            </div>
          </div>
        </div>

        {checks.length > 0 && (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {checks.map((c, idx) => {
              const rec: Record<string, unknown> = isPlainRecord(c) ? c : { value: c };
              const status = String(rec.status ?? (rec.passed === true ? "pass" : rec.passed === false ? "fail" : "")).toLowerCase();
              const label = String(rec.name ?? rec.check ?? rec.label ?? `Check ${idx + 1}`);
              const detail = String(rec.detail ?? rec.message ?? rec.value ?? "");
              return (
                <div
                  key={`${label}-${idx}`}
                  className="flex items-start gap-2.5 rounded-lg border border-border bg-card p-3 text-xs"
                >
                  {status === "pass" || status === "ok" ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                  ) : status === "warn" ? (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                  ) : status === "fail" ? (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                  ) : (
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold text-foreground">{label}</div>
                    {detail && <div className="text-muted-foreground break-words">{detail}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // 2. Array of records (or {"figures": [...]} / {"runs": [...]} wrapper)
  const recordRows = Array.isArray(data)
    ? data
    : isPlainRecord(data) && Array.isArray(data.figures)
      ? data.figures
      : isPlainRecord(data) && Array.isArray(data.runs)
        ? data.runs
        : null;
  if (recordRows && recordRows.length > 0 && isPlainRecord(recordRows[0])) {
    const cols = Array.from(
      new Set(
        recordRows
          .slice(0, 100)
          .flatMap((row) => (isPlainRecord(row) ? Object.keys(row) : []))
      )
    );
    const visibleRows = showAllRows ? recordRows : recordRows.slice(0, 50);
    return (
      <div className="ors-scroll min-h-0 flex-1 overflow-auto bg-background p-5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
          <span>
            {visibleRows.length === recordRows.length
              ? plural(recordRows.length, "record")
              : `Showing ${visibleRows.length} of ${plural(recordRows.length, "record")}`}{" "}
            · {plural(cols.length, "col")}
          </span>
          {recordRows.length > 50 && (
            <button
              type="button"
              onClick={() => setShowAllRows((v) => !v)}
              className="rounded border border-border bg-card px-2 py-0.5 text-xs font-medium text-foreground hover:bg-muted"
            >
              {showAllRows ? "Show first 50 rows" : `Show all ${recordRows.length} rows`}
            </button>
          )}
        </div>
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-border bg-muted/50 text-muted-foreground">
              <tr>
                {cols.map((col) => (
                  <th key={col} className="whitespace-nowrap px-3 py-2 font-semibold">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {visibleRows.map((row, ri) => {
                const rec = isPlainRecord(row) ? row : {};
                return (
                  <tr key={ri} className="hover:bg-muted/30">
                    {cols.map((col) => {
                      const val = rec[col];
                      const text =
                        val === null || val === undefined
                          ? "—"
                          : typeof val === "object"
                            ? JSON.stringify(val)
                            : String(val);
                      return (
                        <td
                          key={col}
                          title={text}
                          className="max-w-[240px] truncate px-3 py-2 font-mono text-xs tabular-nums"
                        >
                          {text}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // 3. Metrics / KPI numeric object
  if (isPlainRecord(data)) {
    const metrics = collectNumericMetrics(data);
    const maxAbs = Math.max(1e-9, ...metrics.map((m) => Math.abs(m.value)));
    const textEntries = Object.entries(data).filter(
      ([, v]) => typeof v === "string" || typeof v === "boolean"
    );

    return (
      <div className="ors-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-auto bg-background p-5">
        {metrics.length > 0 && (
          <>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
              {metrics.map((m) => (
                <div
                  key={m.label}
                  className="rounded-lg border border-border bg-card p-3"
                >
                  <div className="truncate text-xs font-medium text-muted-foreground" title={m.label}>
                    {m.label}
                  </div>
                  <div className="mt-1 font-mono text-lg font-bold tabular-nums text-foreground">
                    {fmtNum(m.value)}
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-2 rounded-lg border border-border bg-card p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Normalized Metric Comparison
              </div>
              <div className="space-y-2">
                {metrics.map((m) => (
                  <div key={`bar-${m.label}`} className="grid grid-cols-[minmax(160px,260px)_1fr_72px] items-center gap-3 text-xs">
                    <span className="truncate font-mono text-xs text-foreground" title={m.label}>
                      {m.label}
                    </span>
                    <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn(
                          "h-full rounded-full",
                          m.value >= 0 ? "bg-primary" : "bg-danger-fill"
                        )}
                        style={{ width: `${Math.min(100, Math.max(2, (Math.abs(m.value) / maxAbs) * 100))}%` }}
                      />
                    </div>
                    <span className="text-right font-mono text-xs font-semibold tabular-nums text-foreground">
                      {fmtNum(m.value)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {textEntries.length > 0 && (
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <table className="w-full text-left text-xs">
              <tbody className="divide-y divide-border">
                {textEntries.slice(0, 20).map(([k, v]) => (
                  <tr key={k}>
                    <td className="w-48 bg-muted/30 px-3 py-2 font-mono text-xs font-medium text-muted-foreground">
                      {k}
                    </td>
                    <td className="px-3 py-2 text-foreground break-words">{String(v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {metrics.length === 0 && textEntries.length === 0 && (
          <div className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
            Switch to Formatted view to inspect nested JSON structure.
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="p-6 text-xs text-muted-foreground">
      Value: <code className="font-mono text-foreground">{String(data)}</code>
    </div>
  );
}

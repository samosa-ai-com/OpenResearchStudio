import { useMemo } from "react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Fold } from "@/components/ui/Fold";
import { agentPrompts } from "../agentPrompts";
import { useAllPapers } from "./helpers";

export function YearChart({ slug }: { slug: string }) {
  const allQ = useAllPapers(slug);
  const papers = allQ.data?.papers;

  const years = useMemo(() => {
    const map = new Map<number, number>();
    for (const paper of papers ?? []) {
      if (typeof paper.year === "number" && Number.isFinite(paper.year)) {
        map.set(paper.year, (map.get(paper.year) ?? 0) + 1);
      }
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([year, count]) => ({ year, count }));
  }, [papers]);

  if (years.length < 3) return null;

  const maxYearCount = Math.max(1, ...years.map((entry) => entry.count));
  const label = `Papers by year: ${years
    .map((entry) => `${entry.year} ${entry.count}`)
    .join(", ")}`;

  return (
    <Fold title="By year">
      <div className="space-y-4">
        <div className="flex flex-wrap justify-end">
          <AgentPromptButton
            prompt={agentPrompts.explainVisually(slug, "literature review & gap synthesis")}
            label="Ask for a visual summary"
            size="xs"
            testId="ask-agent-lit-visual-brief"
          />
        </div>
        <svg
          viewBox="0 0 320 84"
          className="h-[84px] w-full text-foreground"
          role="img"
          aria-label={label}
        >
          {years.map((entry, idx) => {
            const slot = 300 / Math.max(1, years.length);
            const barW = Math.max(8, Math.min(28, slot * 0.65));
            const h = Math.max(4, (entry.count / maxYearCount) * 40);
            const x = 10 + idx * slot + (slot - barW) / 2;
            const topY = 62 - h;
            const showLabel =
              years.length <= 8 ||
              idx === 0 ||
              idx === years.length - 1 ||
              idx % Math.ceil(years.length / 6) === 0;
            return (
              <g key={entry.year}>
                <rect
                  x={x}
                  y={topY}
                  width={barW}
                  height={h}
                  rx={2}
                  fill="var(--hue-blue)"
                  fillOpacity={0.85}
                >
                  <title>{`${entry.year}: ${entry.count}`}</title>
                </rect>
                <text
                  x={x + barW / 2}
                  y={topY - 5}
                  textAnchor="middle"
                  fontSize="13"
                  fill="currentColor"
                  fillOpacity={0.65}
                >
                  {entry.count}
                </text>
                {showLabel && (
                  <text
                    x={x + barW / 2}
                    y={79}
                    textAnchor="middle"
                    fontSize="13"
                    fill="currentColor"
                    fillOpacity={0.65}
                  >
                    {entry.year}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </Fold>
  );
}

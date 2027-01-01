import { cn } from "@/lib/utils";

export interface OscilloscopePulseProps {
  className?: string;
}

const BARS = [
  { x: 2, y: 4, h: 6, delay: "0ms" },
  { x: 6, y: 2, h: 10, delay: "130ms" },
  { x: 10, y: 1, h: 12, delay: "260ms" },
  { x: 14, y: 2.5, h: 9, delay: "390ms" },
  { x: 18, y: 4.5, h: 5, delay: "520ms" },
] as const;

/**
 * Compact 20×14px live oscilloscope micro-pulse for active agent MCP calls.
 */
export function OscilloscopePulse({ className }: OscilloscopePulseProps) {
  return (
    <svg
      viewBox="0 0 22 14"
      width="20"
      height="14"
      aria-hidden="true"
      data-testid="oscilloscope-pulse"
      className={cn("shrink-0 text-primary", className)}
    >
      {BARS.map((bar, idx) => (
        <rect
          key={idx}
          x={bar.x}
          y={bar.y}
          width="2"
          height={bar.h}
          rx="1"
          fill="currentColor"
          className="ors-wave-bar"
          style={{ animationDelay: bar.delay }}
        />
      ))}
    </svg>
  );
}

import { useId } from "react";
import { cn } from "@/lib/utils";
import "./brand-logo.css";

export type BrandLogoVariant = "static" | "idle" | "thinking" | "verified" | "launch";

export interface BrandLogoProps {
  variant?: BrandLogoVariant;
  size?: number;
  className?: string;
  label?: string;
  darkSurface?: boolean;
}

/**
 * Modular animated Hex Gate & Constellation brand mark (Tetrahedral Hub Core).
 * Uses `useId()` so gradient IDs never collide when multiple instances render.
 */
export function BrandLogo({
  variant = "idle",
  size = 28,
  className,
  label = "OpenResearchStudio",
  darkSurface = false,
}: BrandLogoProps) {
  const uid = useId().replace(/:/g, "");
  const hexGradId = `ors-hex-grad-${uid}`;
  const emeraldGradId = `ors-emerald-grad-${uid}`;
  const glowId = `ors-core-glow-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      width={size}
      height={size}
      role="img"
      aria-label={label}
      data-brand-variant={variant}
      className={cn(
        "ors-brand-logo",
        `ors-anim-${variant}`,
        darkSurface && "ors-surface-dark",
        className,
      )}
    >
      <defs>
        <linearGradient id={hexGradId} x1="16" y1="16" x2="112" y2="112" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6366F1" />
          <stop offset="52%" stopColor="#38BDF8" />
          <stop offset="100%" stopColor="#22D3EE" />
        </linearGradient>
        <linearGradient id={emeraldGradId} x1="76" y1="68" x2="96" y2="88" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#34D399" />
          <stop offset="100%" stopColor="#10B981" />
        </linearGradient>
        <radialGradient id={glowId} cx="64" cy="64" r="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.24" />
          <stop offset="55%" stopColor="#6366F1" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#0B1020" stopOpacity="0" />
        </radialGradient>
      </defs>

      <g data-layer="ambient-glow">
        <circle cx="64" cy="64" r="52" fill={`url(#${glowId})`} />
      </g>

      <g
        data-layer="outer-gate"
        fill="none"
        stroke={`url(#${hexGradId})`}
        strokeWidth="8"
        strokeLinecap="butt"
        strokeLinejoin="miter"
      >
        <path d="M 107.3 52 L 107.3 89 L 64 114 L 20.7 89 L 20.7 39 L 64 14 L 90 29" pathLength="100" />
      </g>

      <g data-layer="gate-latch" fill="none" stroke="#34D399" strokeWidth="4" strokeLinecap="round">
        <line x1="93" y1="31" x2="107.3" y2="47" pathLength="100" opacity="0.25" />
      </g>

      <g
        data-layer="constellation-edges"
        className="ors-edge-stroke"
        fill="none"
        strokeWidth="3.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.9"
      >
        <line data-layer="edge-lit-analysis" x1="64" y1="38" x2="42" y2="78" pathLength="100" />
        <line data-layer="edge-analysis-verify" x1="42" y1="78" x2="86" y2="78" pathLength="100" />
        <line data-layer="edge-verify-lit" x1="86" y1="78" x2="64" y2="38" pathLength="100" />
      </g>

      <g data-layer="core-motif">
        <g data-layer="tetra-spokes" fill="none" stroke="#38BDF8" strokeWidth="2.4" strokeLinecap="round" opacity="0.88">
          <line data-layer="spoke-top" x1="64" y1="38" x2="64" y2="57.5" pathLength="100" />
          <line data-layer="spoke-left" x1="42" y1="78" x2="58.4" y2="67.5" pathLength="100" />
          <line data-layer="spoke-right" x1="86" y1="78" x2="69.6" y2="67.5" pathLength="100" />
        </g>
        <circle data-layer="hub-ring" className="ors-hub-bg" cx="64" cy="64" r="6.5" stroke="#38BDF8" strokeWidth="2.8" />
        <circle data-layer="hub-dot" className="ors-node-fill" cx="64" cy="64" r="2.8" />
      </g>

      <g data-layer="agent-nodes">
        <g data-layer="node-literature">
          <circle className="ors-node-fill" cx="64" cy="38" r="7.5" />
        </g>
        <g data-layer="node-analysis">
          <circle className="ors-node-fill" cx="42" cy="78" r="7.5" />
        </g>
        <g data-layer="node-verified">
          <circle data-layer="verify-ripple" cx="86" cy="78" r="8" fill="none" stroke="#34D399" strokeWidth="2.5" opacity="0" />
          <circle cx="86" cy="78" r="8" fill={`url(#${emeraldGradId})`} />
        </g>
      </g>
    </svg>
  );
}

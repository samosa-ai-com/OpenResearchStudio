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

const RING_PATH =
  "M109.75 73.00A49 49 0 1 0 73.00 109.75V88.29A28.5 28.5 0 1 1 88.29 73.00Z";

/**
 * Animated Proof Mark: an open O, finished by the square that ends a proof.
 * Uses `useId()` so mask IDs never collide when multiple instances render.
 */
export function BrandLogo({
  variant = "idle",
  size = 28,
  className,
  label = "OpenResearchStudio",
  darkSurface = false,
}: BrandLogoProps) {
  const maskId = `ors-ring-mask-${useId().replace(/:/g, "")}`;
  // Only these two states draw part of the ring, so only they need the mask.
  const masked = variant === "launch" || variant === "thinking";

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
      {masked && (
        <mask id={maskId} maskUnits="userSpaceOnUse" x="-10" y="-10" width="150" height="150">
          <g data-layer="sweep">
            <circle data-layer="pen" cx="62" cy="62" r="38.75" pathLength="100" />
          </g>
        </mask>
      )}

      <path data-layer="ghost" d={RING_PATH} />
      <g mask={masked ? `url(#${maskId})` : undefined}>
        <path data-layer="ring" d={RING_PATH} />
      </g>
      <rect data-layer="echo" x="82" y="82" width="32" height="32" />
      <g data-layer="orbit">
        <g data-layer="square">
          <rect x="82" y="82" width="32" height="32" />
          <path data-layer="tick" d="M89.5 98.5l6 6L107 92" />
        </g>
      </g>
    </svg>
  );
}

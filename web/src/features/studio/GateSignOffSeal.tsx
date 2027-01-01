import { ShieldCheck } from "lucide-react";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { cn } from "@/lib/utils";

export interface GateSignOffSealProps {
  gateLabel: string;
  className?: string;
}

/**
 * Brief ceremonial seal displayed when a human approves a research gate.
 */
export function GateSignOffSeal({ gateLabel, className }: GateSignOffSealProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="gate-sign-off-seal"
      className={cn(
        "ors-seal-pop pointer-events-none relative flex items-center gap-3 overflow-hidden rounded-lg border border-emerald-500/45 bg-gradient-to-r from-emerald-500/15 via-card to-amber-400/15 px-3.5 py-2.5 shadow-sm",
        className
      )}
    >
      <div
        aria-hidden="true"
        className="ors-seal-shimmer pointer-events-none absolute inset-0"
      />
      <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 ring-1 ring-emerald-500/40">
        <BrandLogo variant="verified" size={24} label="Gate verified" />
      </div>
      <div className="relative min-w-0">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>HMAC Signed</span>
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {gateLabel} attested with provenance snapshot
        </p>
      </div>
    </div>
  );
}

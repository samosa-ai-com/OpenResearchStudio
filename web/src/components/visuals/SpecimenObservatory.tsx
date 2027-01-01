import { useEffect, useMemo, useRef, useState } from "react";
import { Eye, EyeOff, Pause, Play, SkipForward, Sparkles } from "lucide-react";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { InkParticleEngine } from "./inkParticleEngine";
import {
  findSpecimenIndexForDomain,
  orderSpecimensForDomains,
} from "./specimenShapes";

const STORAGE_KEY = "ors.observatory.hidden";

function readHidden(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export interface SpecimenObservatoryProps {
  activeDomainPacks: string[];
  hoveredDomainPack?: string | null;
  isRunning?: boolean;
  className?: string;
}

/**
 * Living Scientific Specimen Observatory — a compact 3D morphing stippled-ink
 * particle sculpture that cycles through 16 mathematical and scientific forms
 * tailored to the user's active research fields.
 */
export function SpecimenObservatory({
  activeDomainPacks,
  hoveredDomainPack,
  isRunning = false,
  className,
}: SpecimenObservatoryProps) {
  const { theme } = useTheme();
  const isDark = theme === "dark";
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<InkParticleEngine | null>(null);

  const [hidden, setHidden] = useState<boolean>(readHidden);
  const [paused, setPaused] = useState(false);
  const [index, setIndex] = useState(0);

  const domainKey = activeDomainPacks.join("|");
  const specimens = useMemo(
    () => orderSpecimensForDomains(domainKey ? domainKey.split("|") : []),
    [domainKey]
  );

  useEffect(() => {
    if (hidden) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new InkParticleEngine({
      canvas,
      specimens,
      points: 2600,
      holdSeconds: 6.5,
      morphSeconds: 1.4,
      isDark,
      onIndexChange: (nextIdx) => setIndex(nextIdx),
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
    // Re-create only when visibility or ordered specimen list changes.
    // Theme, pause, and boost are pushed dynamically below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden, specimens]);

  useEffect(() => {
    engineRef.current?.setTheme(isDark);
  }, [isDark]);

  useEffect(() => {
    engineRef.current?.setPaused(paused);
  }, [paused]);

  useEffect(() => {
    engineRef.current?.setActiveBoost(isRunning);
  }, [isRunning]);

  useEffect(() => {
    if (!hoveredDomainPack || hidden) return;
    const targetIdx = findSpecimenIndexForDomain(specimens, hoveredDomainPack);
    if (targetIdx < 0) return;
    const timer = window.setTimeout(() => {
      engineRef.current?.morphTo(targetIdx);
      setIndex(targetIdx);
    }, 140);
    return () => window.clearTimeout(timer);
  }, [hoveredDomainPack, hidden, specimens]);

  const toggleHidden = (nextHidden: boolean) => {
    setHidden(nextHidden);
    try {
      window.localStorage.setItem(STORAGE_KEY, nextHidden ? "true" : "false");
    } catch {
      /* ignore */
    }
  };

  const handleNext = () => {
    if (engineRef.current) {
      engineRef.current.next();
    } else {
      setIndex((i) => (i + 1) % specimens.length);
    }
  };

  if (hidden) {
    return (
      <div className={cn("flex justify-end", className)}>
        <button
          type="button"
          data-testid="observatory-show-btn"
          onClick={() => toggleHidden(false)}
          className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Eye className="h-3 w-3" aria-hidden="true" />
          Show Specimen
        </button>
      </div>
    );
  }

  const current = specimens[index % specimens.length] ?? specimens[0];

  return (
    <section
      aria-label="Scientific specimen observatory"
      data-testid="specimen-observatory"
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border border-border bg-card/90 shadow-xs backdrop-blur-xs",
        className
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <Sparkles className={cn("h-3 w-3 shrink-0", isRunning ? "text-cyan-500" : "text-primary")} aria-hidden="true" />
          <span className="truncate uppercase tracking-wider">Specimen Observatory</span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            data-testid="observatory-next-btn"
            onClick={handleNext}
            title="Cycle specimen"
            aria-label="Cycle specimen"
            className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <SkipForward className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="observatory-pause-btn"
            onClick={() => setPaused((p) => !p)}
            title={paused ? "Play animation" : "Pause animation"}
            aria-label={paused ? "Play animation" : "Pause animation"}
            aria-pressed={paused}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {paused ? (
              <Play className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Pause className="h-3 w-3" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            data-testid="observatory-hide-btn"
            onClick={() => toggleHidden(true)}
            title="Hide specimen observatory"
            aria-label="Hide specimen observatory"
            className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <EyeOff className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <canvas
          ref={canvasRef}
          onClick={handleNext}
          title="Click to morph to next scientific specimen"
          className="block min-h-[176px] w-full flex-1 cursor-pointer bg-gradient-to-b from-transparent via-primary/[0.025] to-primary/[0.05]"
        />
        <div className="pointer-events-none flex items-end justify-between gap-2 border-t border-border/60 bg-background/60 px-3 py-1.5 backdrop-blur-xs">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-foreground" data-testid="observatory-name">
              {current.name}
            </div>
            <div className="truncate text-[11px] text-muted-foreground">
              {current.fieldLabel}
            </div>
          </div>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
            {(index % specimens.length) + 1}/{specimens.length}
          </span>
        </div>
      </div>
    </section>
  );
}

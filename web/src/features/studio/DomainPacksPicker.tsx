import { useState } from "react";
import { Check, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { DomainPackInfo } from "./studioApi";

export const DEFAULT_ENABLED_FIELD_IDS = [
  "biomedical-engineering",
  "mathematics",
  "computer-science-ai",
] as const;

export const STEM_FIELD_IDS = [
  "biomedical-engineering",
  "biology-and-life-sciences",
  "neuroscience-and-psychology",
  "physics-and-engineering",
  "chemistry-and-materials",
  "earth-climate-and-environment",
  "mathematics",
  "computer-science-ai",
  "statistics-and-data-science",
] as const;

const GROUP_META: Array<{ id: string; title: string }> = [
  { id: "health_life", title: "Health & Life Sciences" },
  { id: "physical_earth", title: "Physical & Earth Sciences" },
  { id: "math_computing", title: "Math, Statistics & Computing" },
  { id: "social_humanities", title: "Social Sciences & Humanities" },
];

interface DomainPacksPickerProps {
  packs: DomainPackInfo[];
  selected: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  defaultShowDescriptions?: boolean;
}

function formatPackCounts(pack: DomainPackInfo): string {
  const parts: string[] = [];
  if (typeof pack.skills_count === "number") parts.push(`${pack.skills_count} skills`);
  if (typeof pack.journals_count === "number") parts.push(`${pack.journals_count} venues`);
  if (typeof pack.checklists_count === "number") parts.push(`${pack.checklists_count} checklists`);
  return parts.join(" · ");
}

export function DomainPacksPicker({
  packs,
  selected,
  onChange,
  disabled = false,
  defaultShowDescriptions = false,
}: DomainPacksPickerProps) {
  const [showDescriptions, setShowDescriptions] = useState(defaultShowDescriptions);
  const selectedSet = new Set(selected);

  const toggle = (packId: string) => {
    if (disabled) return;
    if (selectedSet.has(packId)) {
      onChange(selected.filter((id) => id !== packId));
    } else {
      onChange([...selected, packId]);
    }
  };

  const applyIds = (ids: readonly string[]) => {
    if (disabled) return;
    const available = new Set(packs.map((p) => p.id));
    onChange(ids.filter((id) => available.has(id)));
  };

  const grouped = GROUP_META.map((g) => ({
    ...g,
    items: packs.filter((p) => (p.group ?? "other") === g.id),
  })).filter((g) => g.items.length > 0);

  const ungrouped = packs.filter(
    (p) => !GROUP_META.some((g) => g.id === (p.group ?? "other"))
  );
  if (ungrouped.length > 0) {
    grouped.push({
      id: "other",
      title: "Other Fields",
      items: ungrouped,
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span className="font-medium tabular-nums text-foreground">
            {selected.length} of {packs.length} active
          </span>
          <span className="text-muted-foreground">· General always on</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            className="h-7 px-2 text-xs"
            onClick={() => applyIds(DEFAULT_ENABLED_FIELD_IDS)}
            data-testid="preset-core-3"
          >
            Core 3
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            className="h-7 px-2 text-xs"
            onClick={() => applyIds(STEM_FIELD_IDS)}
            data-testid="preset-all-stem"
          >
            All STEM
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            className="h-7 px-2 text-xs"
            onClick={() => applyIds(packs.map((p) => p.id))}
            data-testid="preset-enable-all"
          >
            All {packs.length}
          </Button>
          <button
            type="button"
            aria-pressed={showDescriptions}
            onClick={() => setShowDescriptions((v) => !v)}
            className="ml-1 rounded px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {showDescriptions ? "Hide descriptions" : "Show descriptions"}
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {grouped.map((group) => (
          <div key={group.id} className="space-y-1.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {group.title}
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {group.items.map((pack) => {
                const isOn = selectedSet.has(pack.id);
                const metaLine = formatPackCounts(pack);
                return (
                  <button
                    key={pack.id}
                    type="button"
                    role="checkbox"
                    aria-checked={isOn}
                    disabled={disabled}
                    title={pack.description || undefined}
                    data-testid={`toggle-field-pack-${pack.id}`}
                    onClick={() => toggle(pack.id)}
                    className={cn(
                      "flex flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                      isOn
                        ? "border-primary/80 bg-primary/[0.05] ring-1 ring-primary/25"
                        : "border-border bg-card hover:bg-accent/25"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-semibold leading-snug text-foreground">
                        {pack.label}
                      </span>
                      <span
                        aria-hidden="true"
                        className={cn(
                          "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
                          isOn
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-muted-foreground/40 bg-background"
                        )}
                      >
                        {isOn && <Check className="h-3 w-3" />}
                      </span>
                    </div>
                    {metaLine && (
                      <span className="text-[11px] tabular-nums text-muted-foreground">
                        {metaLine}
                      </span>
                    )}
                    {showDescriptions && pack.description && (
                      <p className="pt-0.5 text-xs leading-relaxed text-muted-foreground">
                        {pack.description}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

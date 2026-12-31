import { Check, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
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

const GROUP_META: Array<{ id: string; title: string; subtitle: string }> = [
  {
    id: "health_life",
    title: "Health & Life Sciences",
    subtitle: "Clinical AI, biomedical engineering, biology, neuroscience & psychology",
  },
  {
    id: "physical_earth",
    title: "Physical & Earth Sciences",
    subtitle: "Physics, engineering, chemistry, materials, climate & environment",
  },
  {
    id: "math_computing",
    title: "Math, Statistics & Computing",
    subtitle: "Pure/applied math, CS & AI/ML, Bayesian/causal statistics & data science",
  },
  {
    id: "social_humanities",
    title: "Social Sciences & Humanities",
    subtitle: "Economics, finance, sociology, policy, philosophy, law & STS",
  },
];

interface DomainPacksPickerProps {
  packs: DomainPackInfo[];
  selected: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}

export function DomainPacksPicker({
  packs,
  selected,
  onChange,
  disabled = false,
}: DomainPacksPickerProps) {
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
      title: "Other Installed Fields",
      subtitle: "Additional custom or extension domain packs",
      items: ungrouped,
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span className="font-medium text-foreground">
            General Research is always active
          </span>
          <span className="text-muted-foreground">
            ({selected.length} of {packs.length} specialized field packs active)
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => applyIds(DEFAULT_ENABLED_FIELD_IDS)}
            data-testid="preset-core-3"
          >
            Core 3 + General
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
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
            onClick={() => applyIds(packs.map((p) => p.id))}
            data-testid="preset-enable-all"
          >
            Enable All {packs.length}
          </Button>
        </div>
      </div>

      <div className="space-y-4">
        {grouped.map((group) => (
          <div key={group.id} className="space-y-2">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">
                {group.title}
              </h3>
              <p className="text-[11px] text-muted-foreground">{group.subtitle}</p>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {group.items.map((pack) => {
                const isOn = selectedSet.has(pack.id);
                return (
                  <button
                    key={pack.id}
                    type="button"
                    role="checkbox"
                    aria-checked={isOn}
                    disabled={disabled}
                    data-testid={`toggle-field-pack-${pack.id}`}
                    onClick={() => toggle(pack.id)}
                    className={cn(
                      "flex flex-col justify-between gap-2 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                      isOn
                        ? "border-primary bg-primary/[0.05] ring-1 ring-primary/30"
                        : "border-border bg-card hover:bg-accent/25"
                    )}
                  >
                    <div className="space-y-1">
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
                      {pack.description && (
                        <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                          {pack.description}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {typeof pack.skills_count === "number" && (
                        <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal tabular-nums">
                          {pack.skills_count} skills
                        </Badge>
                      )}
                      {typeof pack.journals_count === "number" && (
                        <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal tabular-nums">
                          {pack.journals_count} venues
                        </Badge>
                      )}
                      {typeof pack.checklists_count === "number" && (
                        <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal tabular-nums">
                          {pack.checklists_count} checklists
                        </Badge>
                      )}
                    </div>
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

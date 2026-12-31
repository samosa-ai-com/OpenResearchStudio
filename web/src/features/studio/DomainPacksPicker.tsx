import { Check } from "lucide-react";
import { factLinkClass } from "@/components/ui/status";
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

const GROUPS: Array<{ id: string; title: string }> = [
  { id: "health_life", title: "Health & life sciences" },
  { id: "physical_earth", title: "Physical & earth sciences" },
  { id: "math_computing", title: "Math & computing" },
  { id: "social_humanities", title: "Social sciences & humanities" },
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

  const choose = (ids: readonly string[]) => {
    const available = new Set(packs.map((p) => p.id));
    onChange(ids.filter((id) => available.has(id)));
  };
  const presets = [
    { label: "Usual three", ids: DEFAULT_ENABLED_FIELD_IDS, testId: "preset-core-3" },
    { label: "All sciences", ids: STEM_FIELD_IDS, testId: "preset-all-stem" },
    { label: "Everything", ids: packs.map((p) => p.id), testId: "preset-enable-all" },
  ];

  const known = new Set(GROUPS.map((g) => g.id));
  const groups = [
    ...GROUPS.map((g) => ({ ...g, items: packs.filter((p) => p.group === g.id) })),
    {
      id: "other",
      title: "Other fields",
      items: packs.filter((p) => !p.group || !known.has(p.group)),
    },
  ].filter((g) => g.items.length > 0);
  const described = packs.filter((p) => p.description);

  return (
    <div className="space-y-5">
      <div className="space-y-4">
        {groups.map((group) => (
          <div
            key={group.id}
            role="group"
            aria-label={group.title}
            className="grid gap-x-6 gap-y-2 md:grid-cols-[13rem_minmax(0,1fr)]"
          >
            <p className="text-sm text-muted-foreground md:pt-1.5">{group.title}</p>
            <div className="flex flex-wrap gap-2">
              {group.items.map((pack) => {
                const isOn = selectedSet.has(pack.id);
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
                      "inline-flex min-h-9 items-center gap-2 rounded-md border px-3 py-1.5 text-left text-sm font-medium text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                      isOn
                        ? "border-primary bg-primary/10"
                        : "border-border bg-background hover:bg-accent"
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                        isOn
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-muted-foreground"
                      )}
                    >
                      {isOn && <Check className="h-3 w-3" />}
                    </span>
                    {pack.label}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-muted-foreground">
        <span role="status">
          {selected.length > 0
            ? `${selected.length} of ${packs.length} chosen`
            : "None chosen. You still get the general research skills."}
        </span>
        {presets.map((preset) => (
          <button
            key={preset.testId}
            type="button"
            disabled={disabled}
            onClick={() => choose(preset.ids)}
            data-testid={preset.testId}
            className={cn(factLinkClass, "text-foreground disabled:opacity-50")}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {described.length > 0 && (
        <details className="text-sm">
          <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            What does each field cover?
          </summary>
          <dl className="mt-3 grid gap-x-10 gap-y-4 md:grid-cols-2">
            {described.map((pack) => (
              <div key={pack.id}>
                <dt className="font-medium text-foreground">{pack.label}</dt>
                <dd className="max-w-[60ch] text-muted-foreground">{pack.description}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}

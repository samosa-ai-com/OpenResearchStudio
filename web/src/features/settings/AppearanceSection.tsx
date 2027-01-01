import { cn } from "@/lib/utils";
import { useTheme, type DarkPalette, type ThemeMode } from "@/lib/theme";
import { Card, CardContent } from "@/components/ui/card";

interface Option<T extends string> {
  value: T;
  label: string;
}

const THEME_OPTIONS: Option<ThemeMode>[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const PALETTE_OPTIONS: Option<DarkPalette>[] = [
  { value: "graphite", label: "Graphite (default)" },
  { value: "slate", label: "Slate" },
];

function ChoiceRow<T extends string>({
  label,
  description,
  options,
  value,
  onChange,
}: {
  label: string;
  description: string;
  options: Option<T>[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-4">
      <div>
        <h3 className="text-sm font-semibold">{label}</h3>
        <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
      </div>
      <div
        role="group"
        aria-label={label}
        className="inline-flex divide-x divide-input overflow-hidden rounded-md border border-input"
      >
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={value === option.value}
            onClick={() => onChange(option.value)}
            className={cn(
              "h-9 px-3.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              value === option.value
                ? "bg-accent font-semibold text-accent-foreground"
                : "hover:bg-muted"
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function AppearanceSection() {
  const { theme, setTheme, darkPalette, setDarkPalette } = useTheme();

  return (
    <Card>
      <CardContent className="divide-y divide-border p-5 py-1">
        <ChoiceRow
          label="Theme"
          description="Saved in this browser only."
          options={THEME_OPTIONS}
          value={theme}
          onChange={setTheme}
        />
        <div className={theme === "light" ? "opacity-60" : undefined}>
          <ChoiceRow
            label="Dark colors"
            description={
              theme === "light"
                ? "Applies when Dark or System dark mode is active."
                : "Graphite is neutral, Slate is blue-gray. Used when the theme is dark."
            }
            options={PALETTE_OPTIONS}
            value={darkPalette}
            onChange={setDarkPalette}
          />
        </div>
      </CardContent>
    </Card>
  );
}

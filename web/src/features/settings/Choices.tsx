import { useId } from "react";
import type { ChoiceOption } from "./utils";

export function Choices({
  legend,
  options,
  value,
  onChange,
}: {
  legend: string;
  options: ChoiceOption[];
  value: string;
  onChange: (next: string) => void;
}) {
  const groupName = useId();

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{legend}</legend>
      <ul className="divide-y divide-border">
        {options.map((option) => {
          const noteId = `${groupName}-${option.value}-note`;
          return (
            <li key={option.value} className="py-2.5">
              <label className="flex items-start gap-3">
                <input
                  type="radio"
                  name={groupName}
                  value={option.value}
                  checked={value === option.value}
                  onChange={() => onChange(option.value)}
                  aria-describedby={option.note ? noteId : undefined}
                  className="mt-0.5 h-4 w-4 accent-primary"
                />
                <span className="text-sm font-medium">{option.name}</span>
              </label>
              {option.note && (
                <p id={noteId} className="mt-0.5 pl-7 text-sm text-muted-foreground">
                  {option.note}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

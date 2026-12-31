import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import { useDialog } from "@/lib/useDialog";
import type { ClientTokenDTO } from "./utils";

const OLD_TOKEN_WORKS_FOR = [
  { minutes: 0, label: "Stops working now" },
  { minutes: 15, label: "15 more minutes" },
  { minutes: 60, label: "1 more hour" },
  { minutes: 1440, label: "24 more hours" },
];

/** Asks how long the old token may keep working. */
export function ReplaceToken({
  token,
  busy,
  onReplace,
  onClose,
}: {
  token: ClientTokenDTO;
  busy: boolean;
  onReplace: (overlapMinutes: number) => void;
  onClose: () => void;
}) {
  const [minutes, setMinutes] = useState(60);
  const dialogRef = useDialog({ open: true, onClose });
  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="replace-token-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs focus:outline-none"
    >
      <form
        className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5 shadow-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          onReplace(minutes);
        }}
      >
        <div className="space-y-1">
          <h2 id="replace-token-title" className="text-base font-semibold">
            Replace token "{token.label}"
          </h2>
          <p className="text-sm text-muted-foreground">
            You get a new token to paste into the agent.
          </p>
        </div>
        <Field label="The old token">
          <select
            data-autofocus
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
            className={selectClass}
          >
            {OLD_TOKEN_WORKS_FOR.map((choice) => (
              <option key={choice.minutes} value={choice.minutes}>
                {choice.label}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Replacing..." : "Replace token"}
          </Button>
        </div>
      </form>
    </div>
  );
}

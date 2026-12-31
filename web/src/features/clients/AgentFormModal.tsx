import { useState } from "react";
import { askToDiscard } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import { useDialog } from "@/lib/useDialog";
import {
  CLIENT_TYPE_LABELS,
  slugify,
  type AgentDTO,
  type ClientType,
  type DiscoveryMode,
} from "./utils";

export interface RoleInput {
  display_name: string;
  slug: string;
  client_type: ClientType;
  discovery_mode: DiscoveryMode;
  pinned_tools: string[];
  enabled: boolean;
}

/** Adds a role, or edits the given one. Mount it to open it. */
export function AgentFormModal({
  role,
  deviceName,
  busy,
  onClose,
  onSave,
}: {
  role: AgentDTO | null;
  deviceName: string;
  busy: boolean;
  onClose: () => void;
  onSave: (input: RoleInput) => Promise<void>;
}) {
  const [name, setName] = useState(role?.display_name ?? "");
  const [slug, setSlug] = useState<string | null>(role?.slug ?? null);
  const [clientType, setClientType] = useState<ClientType>(role?.client_type ?? "custom");
  const [discovery, setDiscovery] = useState<DiscoveryMode>(role?.discovery_mode ?? "direct");
  const [pinned, setPinned] = useState(role?.pinned_tools.join(", ") ?? "");
  const [enabled, setEnabled] = useState(role?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useDialog({ open: true, onClose, confirmDiscard: askToDiscard });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const displayName = name.trim();
    const shortName = (slug?.trim() || slugify(displayName)).toLowerCase();
    if (!displayName) return setError("Give the role a name.");
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(shortName)) {
      return setError("The short name can only use lowercase letters, digits, - and _.");
    }
    setError(null);
    try {
      await onSave({
        display_name: displayName,
        slug: shortName,
        client_type: clientType,
        discovery_mode: discovery,
        pinned_tools: pinned
          .split(/[\n,]+/)
          .map((tool) => tool.trim())
          .filter(Boolean),
        enabled,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the role.");
    }
  }

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs focus:outline-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="role-form-title"
    >
      <form
        onSubmit={(e) => void submit(e)}
        className="max-h-full w-full max-w-md space-y-4 overflow-y-auto rounded-xl border border-border bg-card p-5 shadow-2xl"
      >
        <h2 id="role-form-title" className="text-base font-semibold">
          {role ? `Edit ${role.display_name}` : `New role on ${deviceName}`}
        </h2>
        <Field label="Name">
          <Input
            data-autofocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Figures only"
          />
        </Field>
        {!role && (
          <p className="text-sm text-muted-foreground">
            It can use outside tools only. The studio's own tools are for the four built-in roles.
          </p>
        )}
        <label className="flex w-fit items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4 accent-primary"
          />
          Agents can connect as this role
        </label>
        <Fold title="More choices" hint="agent, short name, long tool lists">
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <Field label="Agent">
                <select
                  value={clientType}
                  onChange={(e) => setClientType(e.target.value as ClientType)}
                  className={selectClass}
                >
                  {Object.entries(CLIENT_TYPE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {value === "custom" ? "Any" : label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Short name">
                <Input value={slug ?? slugify(name)} onChange={(e) => setSlug(e.target.value)} />
              </Field>
            </div>
            <Field label="When there are many outside tools">
              <select
                value={discovery}
                onChange={(e) => setDiscovery(e.target.value as DiscoveryMode)}
                className={selectClass}
              >
                <option value="direct">Show the agent all of them</option>
                <option value="lazy_bm25">Let the agent search for them (shorter prompts)</option>
              </select>
            </Field>
            <Field label="Tools to always show, separated by commas">
              <Input
                value={pinned}
                onChange={(e) => setPinned(e.target.value)}
                placeholder="github__get_issue"
              />
            </Field>
          </div>
        </Fold>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Saving..." : role ? "Save" : "Create role"}
          </Button>
        </div>
      </form>
    </div>
  );
}

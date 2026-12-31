import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import { api } from "@/lib/api";
import {
  OS_HINT_LABELS,
  parseCidrInput,
  slugify,
  type AgentDTO,
  type MachineDTO,
  type OsHint,
} from "./utils";

/** Adds another computer. `onAdded` gets it with the role that most people start with. */
export function AddDevice({
  onAdded,
  onClose,
}: {
  onAdded: (device: MachineDTO, role: AgentDTO | undefined) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const titleId = useId();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState<string | null>(null);
  const [os, setOs] = useState<OsHint>("macos");
  const [addresses, setAddresses] = useState("");
  const [withRoles, setWithRoles] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const addM = useMutation({
    mutationFn: (payload: {
      display_name: string;
      slug: string;
      os_hint: OsHint;
      allowed_cidrs: string[] | null;
      enabled: boolean;
      scaffold_default_roles: boolean;
    }) => api.post<MachineDTO>("/api/v1/machines", payload),
    onSuccess: (device) => {
      for (const key of ["machines", "agents", "all-tokens"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      const roles = device.agents ?? [];
      pushToast(`Added ${device.display_name}`);
      onAdded(device, roles.find((role) => role.slug === "lead-researcher") ?? roles[0]);
      onClose();
    },
    onError: (err: Error) => setError(err.message),
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const displayName = name.trim();
    const shortName = (slug?.trim() || slugify(displayName)).toLowerCase();
    if (!displayName) return setError("Give the device a name.");
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(shortName)) {
      return setError("The short name can only use lowercase letters, digits, - and _.");
    }
    const { cidrs, invalid } = parseCidrInput(addresses);
    if (invalid.length > 0) {
      return setError(`Not a network address: ${invalid.join(", ")}. Write it like 192.168.1.0/24.`);
    }
    setError(null);
    addM.mutate({
      display_name: displayName,
      slug: shortName,
      os_hint: os,
      allowed_cidrs: cidrs.length > 0 ? cidrs : null,
      enabled: true,
      scaffold_default_roles: withRoles,
    });
  }

  return (
    <form
      aria-labelledby={titleId}
      onSubmit={submit}
      className="space-y-4 rounded-lg border border-border bg-card p-4 md:p-5"
    >
      <div className="space-y-1">
        <h2 id={titleId} className="text-base font-semibold">
          Add a device
        </h2>
        <p className="text-sm text-muted-foreground">
          For an agent on another computer. You can block it without touching the others.
        </p>
      </div>
      <Field label="Device name" className="max-w-sm">
        <Input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g., Lab laptop"
        />
      </Field>
      <Fold title="More choices" hint="short name, system, network addresses, roles">
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Short name">
              <Input
                value={slug ?? slugify(name)}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="lab-laptop"
              />
            </Field>
            <Field label="System">
              <select
                value={os}
                onChange={(e) => setOs(e.target.value as OsHint)}
                className={selectClass}
              >
                {Object.entries(OS_HINT_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Only allow these network addresses">
              <Input
                value={addresses}
                onChange={(e) => setAddresses(e.target.value)}
                placeholder="Any address"
              />
            </Field>
          </div>
          <label className="flex w-fit items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={withRoles}
              onChange={(e) => setWithRoles(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
            Add the four built-in roles
          </label>
        </div>
      </Fold>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={addM.isPending}>
          {addM.isPending ? "Adding..." : "Add device"}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

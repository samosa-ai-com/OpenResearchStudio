import { useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  Laptop,
  Network,
  PanelLeftClose,
  Plus,
  Power,
  ShieldAlert,
  X,
} from "lucide-react";
import { ApiClientError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { askToConfirm } from "@/components/ui/ask";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import {
  OS_HINT_LABELS,
  formatRelativeTime,
  parseCidrInput,
  slugify,
  type MachineDTO,
  type OsHint,
} from "./utils";

interface MachinesSidebarProps {
  machines: MachineDTO[];
  selectedMachineId: string | null;
  onSelectMachine: (machineId: string) => void;
  onToggleKillSwitch: (machine: MachineDTO) => Promise<void>;
  onSaveCidrs: (machineId: string, cidrs: string[] | null) => Promise<void>;
  onCreateMachine: (payload: {
    display_name: string;
    slug: string;
    os_hint: OsHint;
    allowed_cidrs: string[] | null;
    enabled: boolean;
    scaffold_default_roles?: boolean;
  }) => Promise<void>;
  isSavingKillSwitch?: boolean;
  isSavingCidrs?: boolean;
  isCreatingMachine?: boolean;
  autoOpenCreate?: boolean;
  onAutoOpenCreateHandled?: () => void;
  onCollapse?: () => void;
}

export function MachinesSidebar({
  machines,
  selectedMachineId,
  onSelectMachine,
  onToggleKillSwitch,
  onSaveCidrs,
  onCreateMachine,
  isSavingKillSwitch = false,
  isSavingCidrs = false,
  isCreatingMachine = false,
  autoOpenCreate = false,
  onAutoOpenCreateHandled,
  onCollapse,
}: MachinesSidebarProps) {
  const selectedMachine =
    machines.find((m) => m.id === selectedMachineId) ?? null;

  const [cidrInput, setCidrInput] = useState("");
  const [cidrError, setCidrError] = useState<string | null>(null);
  const [cidrDirty, setCidrDirty] = useState(false);
  const [cidrOpen, setCidrOpen] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [newOsHint, setNewOsHint] = useState<OsHint>("linux");
  const [newCidrs, setNewCidrs] = useState("");
  const [scaffoldDefaultRoles, setScaffoldDefaultRoles] = useState(true);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    setCidrInput(selectedMachine?.allowed_cidrs?.join(", ") ?? "");
    setCidrError(null);
    setCidrDirty(false);
  }, [selectedMachine?.id, selectedMachine?.allowed_cidrs]);

  useEffect(() => {
    if (!autoOpenCreate) return;
    setCreateError(null);
    setCreateOpen(true);
    onAutoOpenCreateHandled?.();
  }, [autoOpenCreate, onAutoOpenCreateHandled]);

  async function handleSaveCidrs(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedMachine) return;
    setCidrError(null);

    const { cidrs, invalid } = parseCidrInput(cidrInput);
    if (invalid.length > 0) {
      setCidrError(
        `Invalid CIDR notation: ${invalid.join(", ")}. Expected e.g. 192.168.1.0/24 or 10.0.0.5/32.`
      );
      return;
    }

    try {
      await onSaveCidrs(selectedMachine.id, cidrs.length > 0 ? cidrs : null);
      setCidrDirty(false);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setCidrError(err.message);
      } else if (err instanceof Error) {
        setCidrError(err.message);
      } else {
        setCidrError("Failed to update CIDR pin");
      }
    }
  }

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    setCreateError(null);

    const displayName = newName.trim();
    const slug = (newSlug.trim() || slugify(displayName)).toLowerCase();
    if (!displayName) {
      setCreateError("Display name is required.");
      return;
    }
    if (!slug || !/^[a-z0-9][a-z0-9_-]*$/.test(slug)) {
      setCreateError(
        "Slug must start with a letter or digit and use only lowercase letters, digits, '-' or '_'."
      );
      return;
    }

    const { cidrs, invalid } = parseCidrInput(newCidrs);
    if (invalid.length > 0) {
      setCreateError(`Invalid CIDR notation: ${invalid.join(", ")}`);
      return;
    }

    try {
      await onCreateMachine({
        display_name: displayName,
        slug,
        os_hint: newOsHint,
        allowed_cidrs: cidrs.length > 0 ? cidrs : null,
        enabled: true,
        scaffold_default_roles: scaffoldDefaultRoles,
      });
      setCreateOpen(false);
      setNewName("");
      setNewSlug("");
      setSlugTouched(false);
      setNewCidrs("");
      setScaffoldDefaultRoles(true);
    } catch (err) {
      setCreateError(
        err instanceof Error ? err.message : "Failed to create client device"
      );
    }
  }

  return (
    <aside
      aria-label="Client devices sidebar"
      className="flex w-full flex-col gap-3 lg:w-80 lg:shrink-0"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Laptop className="h-4 w-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold tracking-tight">
            Client Devices
          </h2>
          <InfoTooltip
            title="About Client Devices"
            content={
              <>
                Logical labels for devices connecting to this Studio over
                localhost or Tailscale (e.g., This Workstation, MacBook Pro).{" "}
                <strong className="text-popover-foreground">
                  No SSH setup is required.
                </strong>{" "}
                Use them for per-device kill switches or optional IP allowlists.
              </>
            }
            side="right"
          />
          <Tag>
            {machines.length}
          </Tag>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setCreateError(null);
              setCreateOpen((v) => !v);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            Add
          </Button>
          {onCollapse && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="hidden h-8 w-8 text-muted-foreground hover:text-foreground lg:inline-flex"
              aria-label="Collapse client devices sidebar"
              title="Collapse client devices sidebar"
              onClick={onCollapse}
            >
              <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      <p className="px-0.5 text-[11px] leading-snug text-muted-foreground">
        Policy profiles: Kill Switch, CIDR allowlist &amp; PHI clearance. Tokens are listed above.
      </p>

      {createOpen && (
        <form
          onSubmit={handleCreateSubmit}
          className="space-y-3 rounded-lg border border-border bg-card p-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-foreground">
              New Client Device
            </span>
            <button
              type="button"
              aria-label="Close new device form"
              onClick={() => setCreateOpen(false)}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="new-machine-name"
              className="text-xs font-medium text-muted-foreground"
            >
              Display Name
            </label>
            <input
              id="new-machine-name"
              type="text"
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                if (!slugTouched) {
                  setNewSlug(slugify(e.target.value));
                }
              }}
              placeholder="MacBook Pro"
              className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label
                htmlFor="new-machine-slug"
                className="text-xs font-medium text-muted-foreground"
              >
                Slug
              </label>
              <input
                id="new-machine-slug"
                type="text"
                value={newSlug}
                onChange={(e) => {
                  setSlugTouched(true);
                  setNewSlug(e.target.value);
                }}
                placeholder="macbook-pro"
                className="h-8 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-machine-os"
                className="text-xs font-medium text-muted-foreground"
              >
                OS Hint
              </label>
              <select
                id="new-machine-os"
                value={newOsHint}
                onChange={(e) => setNewOsHint(e.target.value as OsHint)}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {Object.entries(OS_HINT_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="new-machine-cidrs"
              className="text-xs font-medium text-muted-foreground"
            >
              Allowed CIDRs (optional)
            </label>
            <input
              id="new-machine-cidrs"
              type="text"
              value={newCidrs}
              onChange={(e) => setNewCidrs(e.target.value)}
              placeholder="100.64.0.0/10, 192.168.1.0/24"
              className="h-8 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          <label
            htmlFor="new-machine-scaffold"
            className="flex cursor-pointer items-start gap-2 rounded-md border border-border/70 bg-muted/20 px-2.5 py-2 text-xs text-foreground"
          >
            <input
              id="new-machine-scaffold"
              type="checkbox"
              checked={scaffoldDefaultRoles}
              onChange={(e) => setScaffoldDefaultRoles(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 rounded border-input accent-primary"
            />
            <span className="leading-snug">
              Auto-create standard research roles &amp; preset MCP access
            </span>
          </label>

          {createError && (
            <p
              role="alert"
              className="flex items-start gap-1.5 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{createError}</span>
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={isCreatingMachine}>
              {isCreatingMachine ? "Creating..." : "Create Device"}
            </Button>
          </div>
        </form>
      )}

      {machines.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
          No client devices registered yet. Click <strong>Add</strong> to add a
          logical device label.
        </div>
      ) : (
        <div
          className="space-y-1.5"
          role="group"
          aria-label="Client device list"
        >
          {machines.map((machine) => {
            const isSelected = machine.id === selectedMachine?.id;
            return (
              <button
                key={machine.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onSelectMachine(machine.id)}
                className={cn(
                  "flex w-full flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors",
                  isSelected
                    ? "border-primary/60 bg-accent/60"
                    : "border-border bg-card hover:bg-accent/30"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={cn(
                        "h-2 w-2 shrink-0 rounded-full",
                        machine.enabled
                          ? "bg-success-fill"
                          : "bg-danger-fill"
                      )}
                      aria-hidden="true"
                    />
                    <span className="truncate text-sm font-medium">
                      {machine.display_name}
                    </span>
                  </div>
                  {!machine.enabled ? (
                    <Status tone="danger">
                      Killed
                    </Status>
                  ) : machine.os_hint ? (
                    <Tag>
                      {OS_HINT_LABELS[machine.os_hint]}
                    </Tag>
                  ) : null}
                </div>

                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="truncate font-mono">{machine.slug}</span>
                  <span>
                    {machine.agent_count}{" "}
                    {machine.agent_count === 1 ? "role" : "roles"} ·{" "}
                    {machine.allowed_server_count} srv
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {selectedMachine && (
        <div className="space-y-3 rounded-lg border border-border bg-card p-3.5">
          <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Power className="h-3.5 w-3.5 text-muted-foreground" />
                <span>Kill Switch</span>
                <InfoTooltip
                  title="Device Kill Switch"
                  content="Instantly blocks and revokes access for all bearer tokens belonging to this device without deleting any rules or agent configs."
                  side="right"
                />
              </div>
              <p className="text-xs text-muted-foreground">
                {selectedMachine.enabled
                  ? "Device is active and allowed to connect."
                  : "All tokens on this device are blocked."}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={selectedMachine.enabled}
              aria-label={`Machine kill switch for ${selectedMachine.display_name}`}
              disabled={isSavingKillSwitch}
              onClick={async () => {
                if (selectedMachine.enabled) {
                  const ok = await askToConfirm({
                    title: `Block all tokens on ${selectedMachine.display_name}?`,
                    body: "Every agent running on this device will lose access immediately until re-enabled.",
                    confirmLabel: "Block device",
                    danger: true,
                  });
                  if (!ok) return;
                }
                void onToggleKillSwitch(selectedMachine);
              }}
              className={cn(
                "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                selectedMachine.enabled
                  ? "border-success-fill/40 bg-success-fill"
                  : "border-danger-fill/40 bg-danger-fill/80"
              )}
            >
              <span
                className={cn(
                  "pointer-events-none block h-3.5 w-3.5 rounded-full bg-card shadow transition-transform",
                  selectedMachine.enabled ? "translate-x-4" : "translate-x-0.5"
                )}
              />
            </button>
          </div>

          {!selectedMachine.enabled && (
            <div className="flex items-start gap-2 rounded-md border border-danger-fill/30 bg-danger-fill/10 px-2.5 py-2 text-xs text-status-failed">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Kill switch active — all MCP requests from{" "}
                <strong className="font-mono">{selectedMachine.slug}</strong>{" "}
                are rejected.
              </span>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs">
                <Network className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="font-semibold">IP Allowlist:</span>
                <span className="font-mono text-muted-foreground">
                  {selectedMachine.allowed_cidrs?.length
                    ? selectedMachine.allowed_cidrs.join(", ")
                    : "Any IP"}
                </span>
              </div>
              <button
                type="button"
                aria-expanded={cidrOpen}
                onClick={() => setCidrOpen((v) => !v)}
                className="text-xs font-medium text-primary hover:underline"
              >
                {cidrOpen ? "Hide" : "Edit"}
              </button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Last seen: {formatRelativeTime(selectedMachine.last_seen_at)}
            </p>
            {cidrOpen && (
              <form onSubmit={handleSaveCidrs} className="space-y-2 pt-1">
                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="machine-cidr-input"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    Allowed CIDRs
                  </label>
                  <InfoTooltip
                    title="Optional IP Allowlist"
                    content={
                      <>
                        Restrict this device&apos;s tokens to specific IP addresses
                        or subnets (e.g.,{" "}
                        <code className="font-mono text-popover-foreground">
                          100.64.0.0/10
                        </code>{" "}
                        for Tailscale, or{" "}
                        <code className="font-mono text-popover-foreground">
                          127.0.0.1/32
                        </code>{" "}
                        for localhost only). Leave blank to allow any IP.
                      </>
                    }
                    side="right"
                  />
                </div>
                <input
                  id="machine-cidr-input"
                  aria-label="Allowed CIDRs"
                  type="text"
                  value={cidrInput}
                  onChange={(e) => {
                    setCidrInput(e.target.value);
                    setCidrDirty(true);
                    if (cidrError) setCidrError(null);
                  }}
                  placeholder="Any IP (e.g. 100.64.0.0/10)"
                  className="h-8 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                />
                {cidrError && (
                  <p
                    role="alert"
                    className="flex items-start gap-1.5 text-xs text-destructive"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{cidrError}</span>
                  </p>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground">
                    Comma-separated CIDRs
                  </span>
                  <Button
                    type="submit"
                    size="sm"
                    variant={cidrDirty ? "default" : "outline"}
                    disabled={isSavingCidrs || !cidrDirty}
                    className="h-7 px-2.5 text-xs"
                  >
                    <Check className="h-3 w-3" />
                    {isSavingCidrs ? "Saving..." : "Save CIDR"}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { selectClass } from "@/features/studio/pipeline/Field";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { OutsideTools } from "./OutsideTools";
import { formatRelativeTime, parseCidrInput, type MachineDTO } from "./utils";

type Clearance = MachineDTO["clearance_tier"];

/** The server lets the last two read raw rows of restricted datasets; the first two never. */
const PATIENT_DATA: { value: Clearance; label: string; readable: boolean }[] = [
  { value: "cloud", label: "Hidden", readable: false },
  { value: "zdr", label: "Hidden (AI provider keeps no data)", readable: false },
  { value: "local-only", label: "Readable (AI runs only on this device)", readable: true },
  {
    value: "hipaa-baa-verified",
    label: "Readable (AI provider signed a HIPAA agreement)",
    readable: true,
  },
];

function Setting({
  title,
  help,
  children,
}: {
  title: string;
  help: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 py-4">
      <div className="min-w-56 flex-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">{help}</p>
      </div>
      {children}
    </div>
  );
}

function AddressLimit({ device }: { device: MachineDTO }) {
  const queryClient = useQueryClient();
  const saved = device.allowed_cidrs?.join(", ") ?? "";
  const [value, setValue] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const saveM = useMutation({
    mutationFn: (cidrs: string[]) =>
      api.patch<MachineDTO>(`/api/v1/machines/${device.id}`, {
        allowed_cidrs: cidrs.length > 0 ? cidrs : null,
      }),
    onSuccess: (updated) => {
      setValue(updated.allowed_cidrs?.join(", ") ?? "");
      void queryClient.invalidateQueries({ queryKey: ["machines"] });
      pushToast("Network addresses saved");
    },
    onError: (err: Error) => setError(err.message),
  });

  return (
    <form
      className="w-full space-y-1 md:w-80"
      onSubmit={(e) => {
        e.preventDefault();
        const { cidrs, invalid } = parseCidrInput(value);
        if (invalid.length > 0) {
          setError(`Not a network address: ${invalid.join(", ")}. Write it like 192.168.1.0/24.`);
          return;
        }
        setError(null);
        saveM.mutate(cidrs);
      }}
    >
      <div className="flex gap-2">
        <Input
          aria-label="Allowed network addresses"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          placeholder="Any address"
        />
        {value !== saved && (
          <Button type="submit" disabled={saveM.isPending}>
            {saveM.isPending ? "Saving..." : "Save"}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}

export function DeviceSettings({ device }: { device: MachineDTO }) {
  const queryClient = useQueryClient();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["machines"] });
  const failed = (err: Error) => pushToast(err.message, "destructive");

  const connectM = useMutation({
    mutationFn: (enabled: boolean) =>
      api.patch<MachineDTO>(`/api/v1/machines/${device.id}`, { enabled }),
    onSuccess: (updated) => {
      refresh();
      pushToast(`${updated.display_name} ${updated.enabled ? "can connect again" : "is blocked"}`);
    },
    onError: failed,
  });
  const clearanceM = useMutation({
    mutationFn: (clearance_tier: Clearance) =>
      api.patch(`/api/v1/studio/machines/${device.id}/clearance`, { clearance_tier }),
    onSuccess: () => {
      refresh();
      pushToast("Patient data setting saved");
    },
    onError: failed,
  });

  const toggleConnect = async () => {
    if (device.enabled) {
      const yes = await askToConfirm({
        title: `Block ${device.display_name}?`,
        body: "Every agent on it stops working until you allow it again. Nothing is deleted.",
        confirmLabel: "Block device",
        danger: true,
      });
      if (!yes) return;
    }
    connectM.mutate(!device.enabled);
  };
  const changeClearance = async (next: Clearance) => {
    const isReadable = (tier: Clearance) =>
      PATIENT_DATA.some((choice) => choice.value === tier && choice.readable);
    if (isReadable(next) && !isReadable(device.clearance_tier)) {
      const yes = await askToConfirm({
        title: `Let agents on ${device.display_name} read patient data?`,
        body: "They will see raw rows of restricted datasets. Only do this if the reason you chose is true.",
        confirmLabel: "Let them read it",
        danger: true,
      });
      if (!yes) return;
    }
    clearanceM.mutate(next);
  };

  return (
    <section
      aria-label={`Settings for ${device.display_name}`}
      className="rounded-lg border border-border bg-card px-4 md:px-5"
    >
      <div className="divide-y divide-border">
        <Setting
          title="Allow this device to connect"
          help={`Last connected: ${formatRelativeTime(device.last_seen_at).toLowerCase()}.`}
        >
          <button
            type="button"
            role="switch"
            aria-checked={device.enabled}
            aria-label={`Allow ${device.display_name} to connect`}
            disabled={connectM.isPending}
            onClick={() => void toggleConnect()}
            className={cn(
              "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
              device.enabled
                ? "border-success-fill/40 bg-success-fill"
                : "border-danger-fill/40 bg-danger-fill/80"
            )}
          >
            <span
              className={cn(
                "pointer-events-none block h-3.5 w-3.5 rounded-full bg-card shadow transition-transform",
                device.enabled ? "translate-x-4" : "translate-x-0.5"
              )}
            />
          </button>
        </Setting>
        <Setting
          title="Patient data"
          help="Whether agents here may read raw rows of restricted datasets."
        >
          <select
            aria-label={`Patient data on ${device.display_name}`}
            value={device.clearance_tier ?? "cloud"}
            disabled={clearanceM.isPending}
            onChange={(e) => void changeClearance(e.target.value as Clearance)}
            className={cn(selectClass, "md:w-80")}
          >
            {PATIENT_DATA.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </Setting>
        <Setting
          title="Only from these network addresses"
          help="Leave empty for any. Separate several with commas."
        >
          <AddressLimit device={device} />
        </Setting>
        <Fold title="Outside tools" hint="block one here for every role" className="py-4">
          <OutsideTools scopeType="machine" scopeId={device.id} />
        </Fold>
      </div>
    </section>
  );
}

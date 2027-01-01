import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Pencil, Plus } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { Button } from "@/components/ui/button";
import { Empty, LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass, Status } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { selectClass } from "@/features/studio/pipeline/Field";
import { api } from "@/lib/api";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { AddDevice } from "./AddDevice";
import { AgentFormModal, type RoleInput } from "./AgentFormModal";
import { DeviceSettings } from "./DeviceSettings";
import { OutsideTools } from "./OutsideTools";
import { ROLE_SUMMARY, sortRoles } from "./roles";
import { SafeLink } from "./SafeLink";
import { StudioTools } from "./StudioTools";
import { TokensTab } from "./TokensTab";
import type { AgentDTO, AgentListResponse, MachineDTO, MachineListResponse } from "./utils";

type RoleTab = "tools" | "tokens";

/** A connection on Connect Agent links here with its device and role. */
function readLink() {
  const params = new URLSearchParams(window.location.search);
  return { device: params.get("machine"), role: params.get("agent") };
}

export default function ClientsPage() {
  const [link] = useState(readLink);
  const [deviceId, setDeviceId] = useState<string | null>(link.device);
  const [roleId, setRoleId] = useState<string | null>(link.role);
  const [adding, setAdding] = useState(false);

  const devicesQ = useQuery({
    queryKey: ["machines"],
    queryFn: () => api.get<MachineListResponse>("/api/v1/machines"),
  });
  const rolesQ = useQuery({
    queryKey: ["agents"],
    queryFn: () => api.get<AgentListResponse>("/api/v1/agents"),
  });
  const devices = devicesQ.data?.items ?? [];
  const device = devices.find((d) => d.id === deviceId) ?? devices[0];

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">Access &amp; Roles</h1>
          {!adding && (
            <Button type="button" variant="outline" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add device
            </Button>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          What agents may do here. To connect one, go to{" "}
          <SafeLink to="/snippets" className={cn(factLinkClass, "text-foreground")}>
            Connect Agent
          </SafeLink>
          .
        </p>
      </div>

      {adding && (
        <AddDevice
          onClose={() => setAdding(false)}
          onAdded={(added, role) => {
            setDeviceId(added.id);
            setRoleId(role?.id ?? null);
          }}
        />
      )}

      {devicesQ.isLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-9 w-72" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : devicesQ.isError ? (
        <LoadError
          what="the devices"
          error={devicesQ.error}
          onRetry={() => void devicesQ.refetch()}
        />
      ) : !device ? (
        !adding && (
          <Empty title="No devices yet">
            <Button type="button" onClick={() => setAdding(true)}>
              Add device
            </Button>
          </Empty>
        )
      ) : (
        <Device
          key={device.id}
          device={device}
          devices={devices}
          onDevice={setDeviceId}
          roles={sortRoles(
            rolesQ.data?.items?.filter((r) => r.machine_id === device.id) ?? device.agents ?? []
          )}
          loadingRoles={rolesQ.isLoading}
          rolesError={rolesQ.error}
          onRetryRoles={() => void rolesQ.refetch()}
          roleId={roleId}
          onRole={setRoleId}
          startTab={link.role && device.id === link.device ? "tokens" : "tools"}
        />
      )}
    </div>
  );
}

function Device({
  device,
  devices,
  onDevice,
  roles,
  loadingRoles,
  rolesError,
  onRetryRoles,
  roleId,
  onRole,
  startTab,
}: {
  device: MachineDTO;
  devices: MachineDTO[];
  onDevice: (id: string) => void;
  roles: AgentDTO[];
  loadingRoles: boolean;
  rolesError: Error | null;
  onRetryRoles: () => void;
  roleId: string | null;
  onRole: (id: string) => void;
  startTab: RoleTab;
}) {
  const queryClient = useQueryClient();
  const [showSettings, setShowSettings] = useState(false);
  const [tab, setTab] = useState<RoleTab>(startTab);
  const [form, setForm] = useState<{ role: AgentDTO | null } | null>(null);
  const role = roles.find((r) => r.id === roleId) ?? roles[0];

  const saveM = useMutation({
    mutationFn: (input: RoleInput) =>
      form?.role
        ? api.patch<AgentDTO>(`/api/v1/agents/${form.role.id}`, input)
        : api.post<AgentDTO>(`/api/v1/machines/${device.id}/agents`, input),
    onSuccess: (saved) => {
      for (const key of ["agents", "machines"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      setForm(null);
      onRole(saved.id);
      pushToast(`Saved ${saved.display_name}`);
    },
  });

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {devices.length > 1 ? (
            <select
              aria-label="Device"
              value={device.id}
              onChange={(e) => onDevice(e.target.value)}
              className={cn(selectClass, "w-auto min-w-52 text-sm font-medium")}
            >
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.display_name}
                  {d.enabled ? "" : " (blocked)"}
                </option>
              ))}
            </select>
          ) : (
            <h2 className="text-base font-semibold">{device.display_name}</h2>
          )}
          {!device.enabled && <Status tone="danger">Blocked: no agent on it can connect</Status>}
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={showSettings}
            onClick={() => setShowSettings((was) => !was)}
          >
            Device settings
            <ChevronDown
              className={cn("h-3.5 w-3.5 transition-transform", showSettings && "rotate-180")}
              aria-hidden="true"
            />
          </Button>
        </div>
        {showSettings && <DeviceSettings device={device} />}
      </div>

      {loadingRoles ? (
        <Skeleton className="h-64 w-full" />
      ) : rolesError ? (
        <LoadError what="the roles" error={rolesError} onRetry={onRetryRoles} />
      ) : (
        <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[17rem_1fr] lg:items-start">
          <div className="space-y-2">
            <div
              role="tablist"
              aria-label="Roles"
              aria-orientation="vertical"
              onKeyDown={moveAndSelect}
              className="space-y-1"
            >
              {roles.map((r) => {
                const selected = r === role;
                return (
                  <button
                    key={r.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => onRole(r.id)}
                    className={cn(
                      "block w-full rounded-md border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      selected
                        ? "border-primary/60 bg-accent"
                        : "border-transparent hover:bg-muted/60"
                    )}
                  >
                    <span className="flex flex-wrap items-center gap-x-3 text-sm font-medium">
                      {r.display_name}
                      {!r.enabled && <Status tone="danger">Switched off</Status>}
                    </span>
                    {ROLE_SUMMARY[r.slug] && (
                      <span className="block text-xs text-muted-foreground">
                        {ROLE_SUMMARY[r.slug]}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setForm({ role: null })}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              New role
            </Button>
          </div>

          {role && (
            <section aria-label={role.display_name} className="min-w-0 space-y-5">
              <div className="flex items-center justify-between gap-3 border-b border-border">
                <div
                  role="tablist"
                  aria-label={`About ${role.display_name}`}
                  onKeyDown={moveAndSelect}
                  className="flex gap-1"
                >
                  {(
                    [
                      ["tools", "What it may use", 0],
                      ["tokens", "Tokens", role.active_token_count],
                    ] as const
                  ).map(([id, label, count]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={tab === id}
                      tabIndex={tab === id ? 0 : -1}
                      onClick={() => setTab(id)}
                      className={cn(
                        "-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        tab === id
                          ? "border-primary text-foreground"
                          : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
                      )}
                    >
                      {label}
                      {count > 0 && (
                        <span className="text-xs font-normal tabular-nums text-muted-foreground">
                          {count}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
                <ActionsMenu
                  label={`Actions for ${role.display_name}`}
                  actions={[
                    { label: "Edit role", Icon: Pencil, onSelect: () => setForm({ role }) },
                  ]}
                />
              </div>

              {tab === "tokens" ? (
                <TokensTab key={role.id} agentId={role.id} roleName={role.display_name} />
              ) : (
                <div key={role.id} className="space-y-8">
                  <StudioTools roleSlug={role.slug} />
                  <section aria-labelledby="outside-tools-title" className="space-y-3">
                    <h3 id="outside-tools-title" className="text-base font-semibold">
                      Outside tools
                    </h3>
                    <OutsideTools scopeType="agent" scopeId={role.id} />
                  </section>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {form && (
        <AgentFormModal
          role={form.role}
          deviceName={device.display_name}
          busy={saveM.isPending}
          onClose={() => setForm(null)}
          onSave={async (input) => {
            await saveM.mutateAsync(input);
          }}
        />
      )}
    </div>
  );
}

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, LoadError, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { AddDevice } from "@/features/clients/AddDevice";
import { ConnectedAgentsPanel } from "@/features/clients/ConnectedAgentsPanel";
import { ROLE_SUMMARY, sortRoles } from "@/features/clients/roles";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import { api, type ApiSchemas } from "@/lib/api";
import { ConnectSteps } from "./ConnectSteps";

type AgentListResponse = ApiSchemas["AgentListResponse"];
type Role = ApiSchemas["AgentDTO"];

/** The role most people want, unless another one was asked for. */
function pickRole(roles: Role[], id: string | null): Role | undefined {
  return roles.find((r) => r.id === id) ?? sortRoles(roles)[0];
}

export default function SnippetsPage() {
  const [asked] = useState(() => new URLSearchParams(window.location.search).get("agent_id"));
  const [roleId, setRoleId] = useState<string | null>(asked);
  const [choosing, setChoosing] = useState(Boolean(asked));
  const [adding, setAdding] = useState(false);

  const rolesQ = useQuery({
    queryKey: ["agents", "snippets-page"],
    queryFn: () => api.get<AgentListResponse>("/api/v1/agents"),
  });
  const roles = rolesQ.data?.items ?? [];
  const role = pickRole(roles, roleId);
  const onDevice = sortRoles(roles.filter((r) => r.machine_id === role?.machine_id));
  const devices = [...new Map(roles.map((r) => [r.machine_id, r.machine_display_name]))];

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Connect Agent</h1>
        {role && (
          <p className="text-sm text-muted-foreground">
            Your agent will work as{" "}
            <span className="font-medium text-foreground">{role.display_name}</span>
            {devices.length > 1 && <> on {role.machine_display_name}</>}.{" "}
            {!choosing && (
              <TextButton onClick={() => setChoosing(true)}>Change role or device</TextButton>
            )}
          </p>
        )}
      </div>

      {rolesQ.isLoading && <Skeleton className="h-64 w-full" />}
      {rolesQ.isError && (
        <LoadError what="the roles" error={rolesQ.error} onRetry={() => void rolesQ.refetch()} />
      )}
      {rolesQ.isSuccess && !role && !adding && (
        <Empty title="No device to connect yet">
          <Button type="button" onClick={() => setAdding(true)}>
            Add device
          </Button>
        </Empty>
      )}

      {role && choosing && !adding && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Role" className="w-60">
              <select
                value={role.id}
                onChange={(e) => setRoleId(e.target.value)}
                className={selectClass}
              >
                {onDevice.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.display_name}
                  </option>
                ))}
              </select>
            </Field>
            {devices.length > 1 && (
              <Field label="Device" className="w-60">
                <select
                  value={role.machine_id}
                  onChange={(e) =>
                    setRoleId(
                      sortRoles(roles.filter((r) => r.machine_id === e.target.value))[0]?.id ?? null
                    )
                  }
                  className={selectClass}
                >
                  {devices.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Button type="button" variant="outline" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add device
            </Button>
          </div>
          {ROLE_SUMMARY[role.slug] && (
            <p className="text-sm text-muted-foreground">{ROLE_SUMMARY[role.slug]}</p>
          )}
        </div>
      )}
      {adding && (
        <AddDevice
          onClose={() => setAdding(false)}
          onAdded={(_, added) => {
            setChoosing(true);
            if (added) setRoleId(added.id);
          }}
        />
      )}

      {role && <ConnectSteps key={role.id} agentId={role.id} />}
      <ConnectedAgentsPanel />
    </div>
  );
}

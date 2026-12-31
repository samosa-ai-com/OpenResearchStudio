import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Activity, Pencil, RotateCw, Terminal, Trash2 } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { askToConfirm } from "@/components/ui/ask";
import { Status } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { updateServer } from "./queries";
import { describeTrouble, extractApiValidationErrors, type UpstreamServerDTO } from "./utils";

export interface ServerRowProps {
  server: UpstreamServerDTO;
  description?: string;
  onTest: (server: UpstreamServerDTO) => void;
  onLog: (server: UpstreamServerDTO) => void;
  onEdit: (server: UpstreamServerDTO) => void;
}

export function ServerRow({ server, description, onTest, onLog, onEdit }: ServerRowProps) {
  const queryClient = useQueryClient();
  const name = server.display_name;
  const put = (next: UpstreamServerDTO) =>
    updateServer(queryClient, (s) => s.id === server.id, () => next);
  const failed = (what: string) => (err: Error) =>
    pushToast(`${what}: ${extractApiValidationErrors(err).general}`, "destructive");

  const toggleM = useMutation({
    mutationFn: (enabled: boolean) =>
      api.patch<UpstreamServerDTO>(`/api/v1/servers/${server.id}`, { enabled }),
    onMutate: async (enabled) => {
      await queryClient.cancelQueries({ queryKey: ["servers"] });
      put({
        ...server,
        enabled,
        runtime: { ...server.runtime, health_state: enabled ? "starting" : "disabled" },
      });
      return server;
    },
    onSuccess: (updated) => {
      put(updated);
      pushToast(`${updated.display_name} is ${updated.enabled ? "on" : "off"}`);
    },
    onError: (err, _enabled, before) => {
      if (before) put(before);
      failed(`Could not switch ${name}`)(err);
    },
  });
  const restartM = useMutation({
    mutationFn: () => api.post<UpstreamServerDTO>(`/api/v1/servers/${server.id}/restart`),
    onSuccess: (updated) => {
      put(updated);
      pushToast(`Restarted ${name}`);
    },
    onError: failed(`Could not restart ${name}`),
  });
  const deleteM = useMutation({
    mutationFn: () => api.delete(`/api/v1/servers/${server.id}`),
    onSuccess: () => {
      for (const key of ["servers", "mcp-presets"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      pushToast(`Deleted ${name}`);
    },
    onError: failed(`Could not delete ${name}`),
  });

  const trouble = restartM.isPending
    ? ({ tone: "info", label: "Restarting" } as const)
    : describeTrouble(server);
  const tools = server.runtime?.tool_count ?? 0;

  return (
    <li className="flex items-start gap-4 py-3">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className={cn("text-sm font-medium", !server.enabled && "text-muted-foreground")}>
            {name}
          </span>
          {trouble ? (
            <Status tone={trouble.tone}>{trouble.label}</Status>
          ) : (
            server.enabled &&
            tools > 0 && (
              <span className="text-xs text-muted-foreground">{plural(tools, "tool")}</span>
            )
          )}
        </div>
        {trouble && trouble.tone !== "info" && server.runtime?.last_error ? (
          <p className="line-clamp-2 break-words text-sm text-muted-foreground">
            {server.runtime.last_error}
          </p>
        ) : (
          description && <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={server.enabled}
        aria-label={`Use ${name}`}
        aria-disabled={toggleM.isPending}
        onClick={() => {
          if (!toggleM.isPending) toggleM.mutate(!server.enabled);
        }}
        className={cn(
          "relative mt-1.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
          server.enabled ? "bg-success-fill" : "bg-input"
        )}
      >
        <span
          className={cn(
            "pointer-events-none block h-4 w-4 rounded-full bg-card shadow-xs transition-transform",
            server.enabled ? "translate-x-4" : "translate-x-0"
          )}
        />
      </button>
      <ActionsMenu
        label={`Actions for ${name}`}
        actions={[
          { label: "Test", Icon: Activity, onSelect: () => onTest(server) },
          { label: "Show log", Icon: Terminal, onSelect: () => onLog(server) },
          {
            label: "Restart",
            Icon: RotateCw,
            disabled: restartM.isPending || !server.enabled,
            onSelect: () => restartM.mutate(),
          },
          { label: "Edit", Icon: Pencil, onSelect: () => onEdit(server) },
          {
            label: "Delete",
            Icon: Trash2,
            danger: true,
            disabled: deleteM.isPending,
            onSelect: () =>
              void askToConfirm({
                title: `Delete server "${name}"?`,
                body: "Its tools are no longer available to your agents.",
                confirmLabel: "Delete",
                danger: true,
              }).then((yes) => {
                if (yes) deleteM.mutate();
              }),
          },
        ]}
      />
    </li>
  );
}

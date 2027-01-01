import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, RotateCw } from "lucide-react";
import { Status } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { pushToast } from "@/components/ui/toast";
import { ApiClientError, api, type ApiSchemas } from "@/lib/api";

type AttentionItemDTO = ApiSchemas["AttentionItemDTO"];
type OverviewServerDTO = ApiSchemas["OverviewServerDTO"];

export interface AttentionQueueProps {
  items: AttentionItemDTO[];
  servers: OverviewServerDTO[];
}

export function AttentionQueue({ items, servers }: AttentionQueueProps) {
  const queryClient = useQueryClient();
  const [restartingId, setRestartingId] = useState<string | null>(null);
  const [showDisabled, setShowDisabled] = useState(false);

  const existingTargets = new Set(items.map((item) => item.target_id));
  const derivedServerAlerts: AttentionItemDTO[] = servers
    .filter(
      (srv) =>
        !existingTargets.has(srv.id) &&
        (!srv.enabled || srv.health_state === "failed" || srv.health_state === "degraded")
    )
    .map((srv) => ({
      kind: !srv.enabled ? "server_disabled" : `server_${srv.health_state}`,
      severity: srv.health_state === "failed" ? "error" : "warning",
      title: `${srv.display_name} (${srv.slug})`,
      message: !srv.enabled
        ? "Upstream server is disabled."
        : `Upstream server health is ${srv.health_state}.`,
      target_type: "server",
      target_id: srv.id,
      action_hint: !srv.enabled ? "Enable in Servers" : "Restart or inspect stderr",
    }));

  const combinedItems = [...items, ...derivedServerAlerts];
  const activeAlerts = combinedItems.filter((item) => item.kind !== "server_disabled");
  const disabledItems = combinedItems.filter((item) => item.kind === "server_disabled");

  async function handleRestart(serverId: string, title: string) {
    if (restartingId) return;
    setRestartingId(serverId);
    try {
      await api.post(`/api/v1/servers/${encodeURIComponent(serverId)}/restart`);
      pushToast(`Restart requested for ${title}`);
      await queryClient.invalidateQueries({ queryKey: ["overview"] });
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : "Failed to restart server";
      pushToast(msg, "destructive");
    } finally {
      setRestartingId(null);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <CardTitle>Attention Queue</CardTitle>
            <CardDescription>
              Unhealthy upstreams, disabled servers, and policy hints
            </CardDescription>
          </div>
          <Status tone={activeAlerts.length > 0 ? "warning" : "success"}>
            {activeAlerts.length} {activeAlerts.length === 1 ? "issue" : "issues"}
          </Status>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {activeAlerts.length === 0 ? (
          <div className="flex items-center gap-2.5 rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-status-healthy" />
            <span>All enabled MCP servers and agent policies look healthy.</span>
          </div>
        ) : (
          <div className="space-y-2.5">
            {activeAlerts.map((item, index) => (
              <div
                key={`${item.target_type}-${item.target_id}-${index}`}
                className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-background/60 p-3 sm:flex-row sm:items-center"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  {item.severity === "error" ? (
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-status-failed" />
                  ) : item.severity === "warning" ? (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-status-degraded" />
                  ) : (
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{item.title}</span>
                      <Status
                        tone={
                          item.severity === "error"
                            ? "danger"
                            : item.severity === "warning"
                              ? "warning"
                              : "neutral"
                        }
                        className="capitalize"
                      >
                        {item.severity}
                      </Status>
                    </div>
                    <p className="text-xs text-muted-foreground">{item.message}</p>
                    {item.action_hint && (
                      <p className="text-xs text-muted-foreground">
                        Hint: {item.action_hint}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {item.target_type === "server" && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={restartingId === item.target_id}
                      onClick={() => handleRestart(item.target_id, item.title)}
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                      <span>
                        {restartingId === item.target_id ? "Restarting..." : "Restart"}
                      </span>
                    </Button>
                  )}
                  <Link
                    to={item.target_type === "agent" ? "/clients" : "/servers"}
                    className="inline-flex h-8 items-center rounded-md border border-border px-2.5 text-xs font-medium hover:bg-accent hover:text-accent-foreground"
                  >
                    Inspect
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}

        {disabledItems.length > 0 && (
          <div className="rounded-lg border border-border bg-muted/15 px-3 py-2 text-xs">
            <button
              type="button"
              aria-expanded={showDisabled}
              onClick={() => setShowDisabled((v) => !v)}
              className="flex w-full items-center justify-between text-left font-medium text-muted-foreground hover:text-foreground"
            >
              <span>
                {showDisabled ? "▾" : "▸"} {disabledItems.length} disabled{" "}
                {disabledItems.length === 1 ? "server" : "servers"}
              </span>
              <span className="font-normal">Paused intentionally</span>
            </button>
            {showDisabled && (
              <div className="mt-2 space-y-2 border-t border-border pt-2">
                {disabledItems.map((item, idx) => (
                  <div
                    key={`${item.target_id}-disabled-${idx}`}
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="truncate font-medium text-foreground">{item.title}</span>
                    <Link
                      to="/servers"
                      className="shrink-0 font-medium text-primary hover:underline"
                    >
                      Enable in Servers
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

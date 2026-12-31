import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Status, factLinkClass } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { ApiClientError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { AttentionRow } from "./helpers";

export function Attention({ rows }: { rows: AttentionRow[] }) {
  const queryClient = useQueryClient();
  const [restartingId, setRestartingId] = useState<string | null>(null);

  if (rows.length === 0) {
    return <Status tone="success">Nothing needs you here.</Status>;
  }

  async function handleRestart(row: AttentionRow) {
    if (restartingId) return;
    setRestartingId(row.targetId);
    try {
      await api.post(`/api/v1/servers/${encodeURIComponent(row.targetId)}/restart`);
      pushToast(`Restarted ${row.name}`);
      await queryClient.invalidateQueries({ queryKey: ["overview"] });
    } catch (err) {
      const message =
        err instanceof ApiClientError ? err.message : "Could not restart the server";
      pushToast(message, "destructive");
    } finally {
      setRestartingId(null);
    }
  }

  return (
    <section aria-label="Needs attention" className="space-y-3">
      <h2 className="text-sm font-medium">Needs attention</h2>
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <li
            key={row.key}
            className="flex flex-wrap items-start justify-between gap-3 py-3"
          >
            <div className="min-w-0 space-y-1">
              <Status tone={row.tone}>{row.text}</Status>
              {row.note && (
                <p className="text-sm text-muted-foreground">{row.note}</p>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-3">
              {row.targetType === "server" && row.canRestart && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Restart ${row.name}`}
                  disabled={restartingId === row.targetId}
                  onClick={() => void handleRestart(row)}
                >
                  {restartingId === row.targetId ? "Restarting..." : "Restart"}
                </Button>
              )}
              {row.linkTo && row.linkLabel && (
                <Link to={row.linkTo} className={cn(factLinkClass, "text-sm")}>
                  {row.linkLabel}
                </Link>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

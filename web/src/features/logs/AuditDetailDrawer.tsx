import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, FileText, Maximize2, Minimize2, X } from "lucide-react";
import { copyToClipboard } from "@/lib/clipboard";
import { Status } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { useDialog } from "@/lib/useDialog";
import { cn } from "@/lib/utils";
import {
  formatTimestamp,
  prettyFormatRedactedArgs,
  statusBadgeVariant,
  type AuditLogDTO,
} from "./utils";

interface AuditDetailDrawerProps {
  entry: AuditLogDTO | null;
  onClose: () => void;
}

export function AuditDetailDrawer({ entry, onClose }: AuditDetailDrawerProps) {
  const [expanded, setExpanded] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [entry?.id]);

  const dialogRef = useDialog({ open: Boolean(entry), onClose });

  if (!entry || typeof document === "undefined") return null;

  const formattedArgs = prettyFormatRedactedArgs(entry.redacted_args);

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Audit entry #${entry.id}`}
      data-testid="audit-detail-drawer"
      className="focus:outline-none fixed inset-0 z-[60] flex justify-end bg-black/40 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={cn(
          "flex h-full w-full flex-col border-l border-border bg-card text-card-foreground shadow-2xl",
          expanded ? "max-w-none" : "max-w-xl"
        )}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-foreground">
              <FileText className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold">
                  Audit Entry #{entry.id}
                </h2>
                <Status tone={statusBadgeVariant(entry.status)} className="capitalize">
                  {entry.status}
                </Status>
              </div>
              <p className="text-xs text-muted-foreground" title={entry.ts}>
                {formatTimestamp(entry.ts)} · {entry.duration_ms.toFixed(1)} ms
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setExpanded((v) => !v)}
              aria-label={expanded ? "Restore audit drawer width" : "Expand audit drawer fullscreen"}
              title={expanded ? "Restore width" : "Expand fullscreen"}
            >
              {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label="Close audit detail drawer"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border border-border bg-muted/20 p-4 text-xs">
            <div>
              <dt className="text-muted-foreground">Tool Name</dt>
              <dd className="mt-0.5 font-mono font-medium">
                {entry.tool_name ?? "—"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Server</dt>
              <dd className="mt-0.5 font-mono">{entry.server_slug ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Device</dt>
              <dd className="mt-0.5">
                {entry.machine_display_name ?? entry.machine_id ?? "—"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Agent / Role</dt>
              <dd className="mt-0.5">
                {entry.agent_display_name ?? entry.agent_id ?? "—"}
              </dd>
            </div>
            {entry.error_code && (
              <div className="col-span-2">
                <dt className="text-muted-foreground">Error Code</dt>
                <dd className="mt-0.5 font-mono text-status-failed">
                  {entry.error_code}
                </dd>
              </div>
            )}
          </dl>

          <div className="overflow-hidden rounded-lg border border-border bg-muted/10">
            <button
              type="button"
              aria-expanded={metaOpen}
              onClick={() => setMetaOpen((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <span>{metaOpen ? "▾" : "▸"} Technical Metadata</span>
              <span className="font-mono">{entry.mcp_method}</span>
            </button>
            {metaOpen && (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-border p-4 text-xs">
                <div>
                  <dt className="text-muted-foreground">MCP Method</dt>
                  <dd className="mt-0.5 font-mono font-medium">{entry.mcp_method}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Actor Type</dt>
                  <dd className="mt-0.5 font-mono">{entry.actor_type}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Token Prefix</dt>
                  <dd className="mt-0.5 font-mono">{entry.token_prefix ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Client IP</dt>
                  <dd className="mt-0.5 font-mono">{entry.client_ip ?? "—"}</dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-muted-foreground">Timestamp (UTC)</dt>
                  <dd className="mt-0.5 font-mono">{entry.ts}</dd>
                </div>
              </dl>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Redacted Arguments
              </h3>
              {formattedArgs.text && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void copyToClipboard(formattedArgs.text, {
                      label: "redacted args",
                    })
                  }
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </Button>
              )}
            </div>
            {formattedArgs.text ? (
              <pre
                data-testid="redacted-args-json"
                className={cn(
                  "overflow-auto rounded-lg border border-border bg-terminal p-3.5 font-mono text-xs leading-relaxed text-terminal-foreground",
                  expanded ? "max-h-[70vh]" : "max-h-96"
                )}
              >
                {formattedArgs.text}
              </pre>
            ) : (
              <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                No arguments recorded for this call.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

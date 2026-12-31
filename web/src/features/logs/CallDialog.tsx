import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Status, Tag } from "@/components/ui/status";
import { copyToClipboard } from "@/lib/clipboard";
import { useDialog } from "@/lib/useDialog";
import {
  callActorLabel,
  callDetailRows,
  callProblem,
  formatDuration,
  formatTimestamp,
  fullLocalTime,
  prettyFormatRedactedArgs,
  serverLabel,
  shortToolName,
  type AuditLogDTO,
  type UpstreamServerDTO,
} from "./utils";

export function CallDialog({
  entry,
  servers,
  onClose,
}: {
  entry: AuditLogDTO | null;
  servers: UpstreamServerDTO[];
  onClose: () => void;
}) {
  const dialogRef = useDialog({ open: Boolean(entry), onClose });

  if (!entry) return null;

  const title = entry.tool_name
    ? shortToolName(entry.tool_name)
    : entry.mcp_method;
  const problem = callProblem(entry.status);
  const serverName = serverLabel(servers, entry.server_slug);
  const args = prettyFormatRedactedArgs(entry.redacted_args);
  const details = callDetailRows(entry);

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-40 flex justify-end bg-black/40 backdrop-blur-xs focus:outline-none"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-xl flex-col border-l border-border bg-card text-card-foreground shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <h2 className="break-words text-sm font-semibold">{title}</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="Close"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 text-sm">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {problem && (
                <Status tone={problem.tone}>{problem.label}</Status>
              )}
              <Tag>{callActorLabel(entry)}</Tag>
              {serverName && <Tag>{serverName}</Tag>}
              <Tag>
                <time dateTime={entry.ts} title={fullLocalTime(entry.ts)}>
                  {formatTimestamp(entry.ts)}
                </time>
              </Tag>
              <Tag>{formatDuration(entry.duration_ms)}</Tag>
            </div>
            {entry.error_code && (
              <p className="break-all font-mono text-sm">
                {entry.error_code}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">What was sent</h3>
              {args.text && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void copyToClipboard(args.text, {
                      label: "the arguments",
                    })
                  }
                >
                  Copy
                </Button>
              )}
            </div>
            {args.text ? (
              <>
                <pre
                  data-testid="redacted-args-json"
                  className="max-h-96 overflow-auto whitespace-pre-wrap break-words font-mono text-xs"
                >
                  {args.text}
                </pre>
                <p className="text-sm text-muted-foreground">
                  Secrets are blacked out.
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Nothing was sent with it.
              </p>
            )}
          </div>

          <Fold title="Details">
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
              {details.map((row) => (
                <div key={row.label} className="contents">
                  <dt className="text-muted-foreground">{row.label}</dt>
                  <dd className="break-all font-mono">{row.value}</dd>
                </div>
              ))}
            </dl>
          </Fold>
        </div>
      </div>
    </div>
  );
}

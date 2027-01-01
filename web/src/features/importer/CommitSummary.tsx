import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  KeyRound,
  Zap,
} from "lucide-react";
import { Status, Tag } from "@/components/ui/status";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ImportCommitResponse } from "./types";

interface CommitSummaryProps {
  response: ImportCommitResponse;
}

export function CommitSummary({ response }: CommitSummaryProps) {
  const hasFailures = response.failed_count > 0;
  const secretsCreated = response.secrets_created ?? [];

  return (
    <Card
      data-testid="importer-commit-summary"
      className={
        hasFailures
          ? "border-warning-fill/50 bg-warning-fill/5"
          : "border-success-fill/50 bg-success-fill/5"
      }
    >
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          {hasFailures ? (
            <AlertTriangle className="h-5 w-5 text-status-degraded" />
          ) : (
            <CheckCircle2 className="h-5 w-5 text-status-healthy" />
          )}
          <CardTitle>
            {hasFailures
              ? "Import Completed with Partial Failures"
              : "Import Complete"}
          </CardTitle>
        </div>

        <Link
          to="/servers"
          className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-transparent px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Go to MCP Servers
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </CardHeader>

      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Status tone="success">{response.imported_count} imported</Status>
          <Tag>{response.skipped_count} skipped</Tag>
          {response.failed_count > 0 && (
            <Status tone="danger">{response.failed_count} failed</Status>
          )}
        </div>

        {secretsCreated.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <KeyRound className="h-3.5 w-3.5 text-status-healthy" />
            <span>Promoted to Vault:</span>
            {secretsCreated.map((name) => (
              <code
                key={name}
                className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground"
              >
                {name}
              </code>
            ))}
          </div>
        )}

        {response.imported_count > 0 && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Zap className="h-3.5 w-3.5 text-status-healthy" />
            <span>
              Gateway configuration hot-reloaded — newly imported servers are
              active on the{" "}
              <Link
                to="/servers"
                className="font-medium text-primary underline underline-offset-2"
              >
                MCP Servers
              </Link>{" "}
              screen.
            </span>
          </p>
        )}
      </CardContent>
    </Card>
  );
}

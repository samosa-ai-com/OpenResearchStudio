import type { ReactNode } from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatErrorMessage } from "@/lib/errorFormatting";
import { cn } from "@/lib/utils";

export interface QueryErrorStateProps {
  title?: string;
  error?: unknown;
  fallback?: string;
  onRetry?: () => void;
  retryLabel?: string;
  compact?: boolean;
  secondaryAction?: ReactNode;
  className?: string;
}

export function QueryErrorState({
  title = "Could not load data",
  error,
  fallback = "Please check that OpenResearchStudio is running and try again.",
  onRetry,
  retryLabel = "Retry",
  compact = false,
  secondaryAction,
  className,
}: QueryErrorStateProps) {
  const message = formatErrorMessage(error, fallback);

  if (compact) {
    return (
      <div
        role="alert"
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive",
          className
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate font-medium">{title}:</span>
          <span className="min-w-0 truncate opacity-90">{message}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onRetry && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 gap-1 border-destructive/30 px-2 text-xs text-foreground hover:bg-background"
              onClick={onRetry}
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              {retryLabel}
            </Button>
          )}
          {secondaryAction}
        </div>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className={cn(
        "flex w-full flex-col items-center justify-center gap-3 rounded-xl border border-destructive/35 bg-destructive/5 p-6 text-center",
        className
      )}
    >
      <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-destructive/30 bg-destructive/10 text-destructive">
        <AlertCircle className="h-5 w-5" aria-hidden="true" />
      </div>
      <div className="max-w-md space-y-1">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">{message}</p>
      </div>
      {(onRetry || secondaryAction) && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {onRetry && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={onRetry}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {retryLabel}
            </Button>
          )}
          {secondaryAction}
        </div>
      )}
    </div>
  );
}

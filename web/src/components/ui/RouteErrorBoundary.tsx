import { Component, useState, type ReactNode } from "react";
import { isRouteErrorResponse, useRouteError } from "react-router-dom";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  Home,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  attemptChunkReload,
  clearChunkReloadCooldown,
  isChunkLoadError,
} from "@/lib/chunkRecovery";
import { cn } from "@/lib/utils";

interface ErrorFallbackViewProps {
  error: unknown;
  compact?: boolean;
  inline?: boolean;
  title?: string;
  onReset?: () => void;
}

function formatTechnicalDetails(error: unknown): string {
  const pathname =
    typeof window !== "undefined" ? window.location.pathname : "(unknown)";
  if (isRouteErrorResponse(error)) {
    const body =
      typeof error.data === "string"
        ? error.data
        : error.data
          ? JSON.stringify(error.data, null, 2)
          : "";
    return [
      `Status: ${error.status} ${error.statusText || ""}`.trim(),
      `Route: ${pathname}`,
      body ? `Details:\n${body}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (error instanceof Error) {
    return [
      `Error: ${error.name}`,
      `Message: ${error.message}`,
      `Route: ${pathname}`,
      error.stack ? `\nStack:\n${error.stack}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (error && typeof error === "object") {
    let serialized = "";
    try {
      serialized = JSON.stringify(error, null, 2);
    } catch {
      serialized = "";
    }
    if (serialized && serialized !== "{}") {
      return [`Error details:\n${serialized}`, `Route: ${pathname}`].join("\n");
    }
  }
  return [`Error: ${String(error)}`, `Route: ${pathname}`].join("\n");
}

function hardReload() {
  clearChunkReloadCooldown();
  if (typeof window !== "undefined") {
    window.location.reload();
  }
}

function hardNavigateHome() {
  clearChunkReloadCooldown();
  if (typeof window !== "undefined") {
    window.location.assign("/");
  }
}

export function ErrorFallbackView({
  error,
  compact = false,
  inline = false,
  title: titleOverride,
  onReset,
}: ErrorFallbackViewProps) {
  const [copied, setCopied] = useState(false);

  const staleChunk = isChunkLoadError(error);
  const routeResp = isRouteErrorResponse(error) ? error : null;

  const title = staleChunk
    ? "Studio was updated — reload required"
    : titleOverride
      ? titleOverride
      : routeResp
        ? `${routeResp.status} — ${routeResp.statusText || "Page error"}`
        : "Something went wrong on this page";

  const description = staleChunk
    ? "OpenResearchStudio was updated or rebuilt while this browser tab was open, so a cached page bundle is no longer available on the server. Reload to fetch the latest version."
    : routeResp
      ? "The server or router could not render this page. Reloading or returning to Projects usually resolves the issue."
      : "An unexpected error occurred while rendering this view. Your project data and saved files are safe.";

  const technicalDetails = formatTechnicalDetails(error);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(technicalDetails);
      setCopied(true);
      globalThis.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context.
    }
  };

  if (inline) {
    return (
      <div
        className="flex w-full items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-xs text-foreground"
        role="alert"
      >
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="font-semibold text-foreground">{title}</p>
            <p className="mt-0.5 text-muted-foreground">{description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onReset && !staleChunk && (
              <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={onReset}>
                Try Again
              </Button>
            )}
            {staleChunk && (
              <Button type="button" size="sm" className="h-7 gap-1 text-xs" onClick={hardReload}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Reload Studio
              </Button>
            )}
          </div>
          <details className="rounded border border-border bg-background/80 text-[11px]">
            <summary className="cursor-pointer px-2 py-1 font-medium text-muted-foreground hover:text-foreground">
              Technical details
            </summary>
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words border-t border-border p-2 font-mono text-[10px]">
              {technicalDetails}
            </pre>
          </details>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex w-full items-center justify-center p-6",
        compact ? "min-h-[52vh]" : "min-h-screen bg-background"
      )}
      role="alert"
    >
      <Card className="w-full max-w-lg border-border/80 shadow-sm">
        <CardHeader className="space-y-3">
          <div
            className={cn(
              "inline-flex h-10 w-10 items-center justify-center rounded-lg border",
              staleChunk
                ? "border-primary/30 bg-primary/10 text-primary"
                : "border-destructive/30 bg-destructive/10 text-destructive"
            )}
          >
            {staleChunk ? (
              <RefreshCw className="h-5 w-5" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            )}
          </div>
          <div className="space-y-1.5">
            <CardTitle className="text-lg font-semibold tracking-tight text-foreground">
              {title}
            </CardTitle>
            <CardDescription className="text-sm leading-relaxed text-muted-foreground">
              {description}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={hardReload} className="gap-1.5">
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>{staleChunk ? "Reload Studio" : "Reload Page"}</span>
            </Button>
            {onReset && !staleChunk && (
              <Button type="button" variant="outline" onClick={onReset}>
                Try Again
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={hardNavigateHome}
              className="gap-1.5"
            >
              <Home className="h-4 w-4" aria-hidden="true" />
              <span>Go to Projects</span>
            </Button>
          </div>

          <details className="group rounded-md border border-border bg-muted/40 text-xs">
            <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 font-medium text-muted-foreground transition-colors hover:text-foreground">
              <span>Technical details</span>
              <ChevronDown
                className="h-3.5 w-3.5 transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>
            <div className="space-y-2 border-t border-border px-3 py-2.5">
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-foreground/90">
                {technicalDetails}
              </pre>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void handleCopy()}
                className="h-7 gap-1.5 px-2 text-xs"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Copy details</span>
                  </>
                )}
              </Button>
            </div>
          </details>
        </CardContent>
      </Card>
    </div>
  );
}

export function RouteErrorBoundary({ compact = false }: { compact?: boolean }) {
  const error = useRouteError();
  return <ErrorFallbackView error={error} compact={compact} />;
}

interface AppErrorBoundaryProps {
  children: ReactNode;
  compact?: boolean;
  inline?: boolean;
  title?: string;
  resetKeys?: readonly unknown[];
}

interface AppErrorBoundaryState {
  hasError: boolean;
  error: unknown;
}

function resetKeysChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined
): boolean {
  if (prev === next) return false;
  if (!prev || !next) return Boolean(prev?.length || next?.length);
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

export class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: unknown): void {
    if (isChunkLoadError(error)) {
      attemptChunkReload();
    }
  }

  componentDidUpdate(prevProps: AppErrorBoundaryProps): void {
    if (this.state.hasError && resetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.setState({ hasError: false, error: null });
    }
  }

  private handleReset = () => {
    this.setState({ hasError: false, error: null });
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <ErrorFallbackView
          error={this.state.error}
          compact={this.props.compact}
          inline={this.props.inline}
          title={this.props.title}
          onReset={this.handleReset}
        />
      );
    }
    return this.props.children;
  }
}

export function SectionErrorBoundary({
  children,
  title = "Could not render this section",
  resetKeys,
}: {
  children: ReactNode;
  title?: string;
  resetKeys?: readonly unknown[];
}) {
  return (
    <AppErrorBoundary compact inline title={title} resetKeys={resetKeys}>
      {children}
    </AppErrorBoundary>
  );
}

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Maximize2, Minimize2, ShieldCheck, X } from "lucide-react";
import { cn } from "@/lib/utils";

export const BRIEF_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

/**
 * Inject a strict offline Content-Security-Policy meta tag into an agent-generated
 * HTML brief so it can run rich inline JS/CSS/SVG interactivity with zero network
 * egress and zero access to Studio's origin or cookies.
 */
export function buildSandboxedBriefHtml(rawHtml: string): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${BRIEF_CSP}" />`;
  const trimmed = rawHtml ?? "";
  if (/<head[\s>]/i.test(trimmed)) {
    return trimmed.replace(/<head(\s[^>]*)?>/i, (match) => `${match}\n${cspMeta}`);
  }
  if (/<html[\s>]/i.test(trimmed)) {
    return trimmed.replace(
      /<html(\s[^>]*)?>/i,
      (match) => `${match}\n<head><meta charset="utf-8" />${cspMeta}</head>`
    );
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${cspMeta}
<style>
  body { font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; margin: 1.5rem; line-height: 1.55; color: #0f172a; background: #ffffff; }
  @media (prefers-color-scheme: dark) { body { color: #e2e8f0; background: #09090b; } }
</style>
</head>
<body>
${trimmed}
</body>
</html>`;
}

export interface HtmlBriefViewerProps {
  html: string;
  title: string;
  className?: string;
  minHeightClass?: string;
  showExpandButton?: boolean;
}

export function HtmlBriefViewer({
  html,
  title,
  className,
  minHeightClass = "min-h-[420px]",
  showExpandButton = true,
}: HtmlBriefViewerProps) {
  const [expanded, setExpanded] = useState(false);

  const securedHtml = useMemo(() => buildSandboxedBriefHtml(html), [html]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const frame = (isModal: boolean) => (
    <iframe
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      title={title}
      srcDoc={securedHtml}
      data-testid={isModal ? "html-brief-iframe-modal" : "html-brief-iframe"}
      className={cn(
        "w-full flex-1 border-0 bg-white dark:bg-zinc-950",
        isModal ? "h-full" : minHeightClass
      )}
    />
  );

  return (
    <>
      <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", className)}>
        <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/25 px-3 text-[11px]">
          <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <span className="truncate font-medium text-foreground/85">
              Offline Sandbox
            </span>
            <span className="hidden sm:inline">· No network</span>
          </div>
          {showExpandButton && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              aria-label="Expand HTML brief fullscreen"
              className="inline-flex h-6 items-center gap-1 rounded border border-border bg-background px-2 text-[11px] font-medium text-foreground hover:bg-muted"
            >
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
              Expand
            </button>
          )}
        </div>
        {frame(false)}
      </div>

      {expanded &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Fullscreen brief: ${title}`}
            className="fixed inset-0 z-50 flex flex-col bg-background/95 backdrop-blur-xs"
          >
            <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4">
              <div className="flex min-w-0 items-center gap-2">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <span className="truncate text-sm font-semibold">{title}</span>
                <span className="hidden rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground sm:inline">
                  Offline Sandbox · No network
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium hover:bg-muted"
                >
                  <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Exit
                </button>
                <button
                  type="button"
                  aria-label="Close fullscreen brief"
                  onClick={() => setExpanded(false)}
                  className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="flex min-h-0 flex-1 flex-col">{frame(true)}</div>
          </div>,
          document.body
        )}
    </>
  );
}

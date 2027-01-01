import { useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  MessageSquareCode,
  PlugZap,
  ShieldCheck,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

const DISMISS_KEY = "ors.howItWorksDismissed.v1";

export const STARTER_RESEARCH_PROMPT =
  "Create a new research project in OpenResearchStudio for [my topic]. Ask me the initial configuration questions (domain, data privacy tier, rigor/autonomy mode), then run Phase 0.";

function readDismissed(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

export interface HowStudioWorksBannerProps {
  variant?: "full" | "compact";
  defaultExpanded?: boolean;
  hasProjects?: boolean;
  className?: string;
}

export function HowStudioWorksBanner({
  variant = "full",
  defaultExpanded = true,
  hasProjects = true,
  className,
}: HowStudioWorksBannerProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [dismissed, setDismissed] = useState(readDismissed);
  const [copied, setCopied] = useState(false);

  async function handleCopyStarter() {
    const ok = await copyToClipboard(STARTER_RESEARCH_PROMPT);
    if (ok) {
      setCopied(true);
      pushToast("Starter prompt copied — paste it into your coding assistant.");
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      pushToast("Could not copy automatically.", "destructive");
    }
  }

  function handleDismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // Ignore storage errors.
    }
  }

  if (variant === "compact") {
    if (dismissed && hasProjects) return null;

    return (
      <div
        data-testid="how-studio-works-compact"
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/[0.04] px-3.5 py-2 text-xs",
          className
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <MessageSquareCode className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span className="font-semibold text-foreground">
            Drive Studio from your coding agent
          </span>
          <span className="hidden text-muted-foreground sm:inline">
            — don&apos;t click everything manually here. Chat in Claude Code, Codex, Cursor, or Antigravity via MCP; review files &amp; sign Gates 1–5 here.
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 gap-1 px-2 text-[11px]"
            onClick={() => void handleCopyStarter()}
          >
            {copied ? (
              <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" />
            ) : (
              <Copy className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{copied ? "Copied" : "Copy Starter Prompt"}</span>
          </Button>
          <Link
            to="/connect"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-primary/20"
          >
            Connect Agent
          </Link>
          {hasProjects && (
            <button
              type="button"
              aria-label="Dismiss coding agent tip"
              onClick={handleDismiss}
              className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <section
      data-testid="how-studio-works-banner"
      aria-label="How OpenResearchStudio works"
      className={cn(
        "rounded-xl border border-primary/30 bg-gradient-to-br from-primary/[0.06] via-card to-card",
        className
      )}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">
            <MessageSquareCode className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">
              How OpenResearchStudio Works: Talk to Your Coding Agent — Studio Is Your Control Plane
            </h2>
            {!expanded && (
              <p className="truncate text-xs text-muted-foreground">
                Your coding assistant executes research via MCP while you inspect, comment, and approve Gates 1–5 here.
              </p>
            )}
          </div>
        </div>
        {expanded ? (
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div className="space-y-3 border-t border-border/70 px-4 pb-4 pt-3">
          <p className="text-xs leading-relaxed text-muted-foreground">
            You do <strong className="text-foreground">not</strong> need to create files, run searches, or update every step manually inside this web app. Connect{" "}
            <strong className="text-foreground">Claude Code, Codex CLI, Cursor, Antigravity, OpenCode, Gemini CLI,</strong> or{" "}
            <strong className="text-foreground">Claude Desktop</strong> once — then chat with your agent so it drives Studio on your behalf over MCP.
          </p>

          <div className="grid grid-cols-1 items-stretch gap-2.5 md:grid-cols-[1fr_auto_1fr_auto_1fr]">
            <div className="space-y-1 rounded-lg border border-border bg-background/80 p-3 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-foreground">
                <PlugZap className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>1. Connect Once (MCP)</span>
              </div>
              <p className="text-muted-foreground">
                Link your preferred coding assistant in Step 2 using one command (<code className="font-mono text-foreground">ors setup-agent</code>).
              </p>
            </div>

            <div className="hidden items-center justify-center text-muted-foreground md:flex" aria-hidden="true">
              <ArrowRight className="h-4 w-4" />
            </div>

            <div className="space-y-1 rounded-lg border border-border bg-background/80 p-3 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-foreground">
                <MessageSquareCode className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>2. Ask Your Agent</span>
              </div>
              <p className="text-muted-foreground">
                Chat in your coding assistant to create projects, search literature, run experiments, hash figures, and draft manuscripts.
              </p>
            </div>

            <div className="hidden items-center justify-center text-muted-foreground md:flex" aria-hidden="true">
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </div>

            <div className="space-y-1 rounded-lg border border-border bg-background/80 p-3 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-foreground">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                <span>3. Review &amp; Sign Gates</span>
              </div>
              <p className="text-muted-foreground">
                Use this UI to inspect files &amp; knowledge graphs, pin inline comments, complete human-only inbox tasks, and sign Gates 1–5.
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

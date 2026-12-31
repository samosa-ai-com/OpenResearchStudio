import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Copy, Sparkles, X } from "lucide-react";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

export interface AgentPromptButtonProps {
  prompt: string;
  label?: string;
  title?: string;
  variant?: "outline" | "secondary" | "ghost";
  size?: "sm" | "xs";
  className?: string;
  testId?: string;
}

const COPIED_TOAST_MESSAGE =
  "Agent prompt copied — paste into Claude Code, Codex, Cursor, OpenCode, or Antigravity";

const VIEWPORT_MARGIN = 8;
const POPOVER_GAP = 6;

const CONTAINER_VARIANTS: Record<
  NonNullable<AgentPromptButtonProps["variant"]>,
  string
> = {
  outline:
    "border border-border bg-background text-foreground shadow-xs",
  secondary:
    "border border-border/60 bg-secondary text-secondary-foreground",
  ghost:
    "border border-transparent bg-transparent text-muted-foreground hover:text-foreground",
};

const SEGMENT_HOVER_VARIANTS: Record<
  NonNullable<AgentPromptButtonProps["variant"]>,
  string
> = {
  outline: "hover:bg-accent hover:text-accent-foreground",
  secondary: "hover:bg-secondary/70",
  ghost: "hover:bg-accent hover:text-accent-foreground",
};

const DIVIDER_VARIANTS: Record<
  NonNullable<AgentPromptButtonProps["variant"]>,
  string
> = {
  outline: "border-l border-border",
  secondary: "border-l border-border/70",
  ghost: "border-l border-transparent hover:border-border/60",
};

async function safeCopyPrompt(text: string): Promise<boolean> {
  const res = await copyToClipboard(text, { silent: true });
  if (res.ok) return true;
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function AgentPromptButton({
  prompt,
  label = "Ask Agent",
  title,
  variant = "outline",
  size = "sm",
  className,
  testId,
}: AgentPromptButtonProps) {
  const popoverId = useId();
  const groupRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);

  const [copied, setCopied] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearTimer(), [clearTimer]);

  const handleCopy = useCallback(async () => {
    const ok = await safeCopyPrompt(prompt);
    if (ok) {
      setCopied(true);
      pushToast(COPIED_TOAST_MESSAGE);
      clearTimer();
      timerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } else {
      pushToast("Could not copy prompt — open preview to copy manually", "destructive");
    }
  }, [prompt, clearTimer]);

  const updateCoords = useCallback(() => {
    const groupEl = groupRef.current;
    const popEl = popoverRef.current;
    if (!groupEl || !popEl) return;
    const triggerRect = groupEl.getBoundingClientRect();
    const popRect = popEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let top = triggerRect.bottom + POPOVER_GAP;
    if (top + popRect.height > vh - VIEWPORT_MARGIN) {
      const aboveTop = triggerRect.top - POPOVER_GAP - popRect.height;
      if (aboveTop >= VIEWPORT_MARGIN) {
        top = aboveTop;
      } else {
        top = Math.max(VIEWPORT_MARGIN, vh - popRect.height - VIEWPORT_MARGIN);
      }
    }

    let left = triggerRect.right - popRect.width;
    if (left < VIEWPORT_MARGIN) {
      left = triggerRect.left;
    }
    left = Math.max(VIEWPORT_MARGIN, Math.min(vw - popRect.width - VIEWPORT_MARGIN, left));

    setCoords({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!previewOpen) {
      setCoords(null);
      return;
    }
    updateCoords();
  }, [previewOpen, prompt, updateCoords]);

  useEffect(() => {
    if (!previewOpen) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setPreviewOpen(false);
      }
    }

    function handlePointerDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (
        groupRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setPreviewOpen(false);
    }

    function handleReposition() {
      updateCoords();
    }

    window.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
    };
  }, [previewOpen, updateCoords]);

  const heightCls = size === "xs" ? "h-7" : "h-8";
  const mainPadCls = size === "xs" ? "px-2 text-[11px]" : "px-2.5 text-xs";
  const togglePadCls = size === "xs" ? "px-1.5" : "px-2";
  const iconCls = size === "xs" ? "h-3 w-3" : "h-3.5 w-3.5";

  return (
    <>
      <div
        ref={groupRef}
        data-testid={testId}
        className={cn(
          "inline-flex shrink-0 items-stretch overflow-hidden rounded-md transition-colors",
          CONTAINER_VARIANTS[variant],
          heightCls,
          className
        )}
      >
        <button
          type="button"
          title={title ?? `Copy agent prompt: ${label}`}
          onClick={() => void handleCopy()}
          className={cn(
            "inline-flex items-center gap-1.5 whitespace-nowrap font-medium transition-colors focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            mainPadCls,
            SEGMENT_HOVER_VARIANTS[variant]
          )}
        >
          {copied ? (
            <Check
              className={cn(iconCls, "shrink-0 text-status-healthy")}
              aria-hidden="true"
            />
          ) : (
            <Sparkles
              className={cn(iconCls, "shrink-0 text-primary")}
              aria-hidden="true"
            />
          )}
          <span>{copied ? "Copied!" : label}</span>
        </button>

        <button
          type="button"
          aria-label={`Preview prompt for ${label}`}
          aria-expanded={previewOpen}
          aria-controls={previewOpen ? popoverId : undefined}
          title="Preview exact prompt before copying"
          onClick={() => setPreviewOpen((prev) => !prev)}
          className={cn(
            "inline-flex items-center justify-center transition-colors focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            togglePadCls,
            DIVIDER_VARIANTS[variant],
            SEGMENT_HOVER_VARIANTS[variant]
          )}
        >
          <ChevronDown
            className={cn(
              iconCls,
              "shrink-0 transition-transform duration-150",
              previewOpen && "rotate-180"
            )}
            aria-hidden="true"
          />
        </button>
      </div>

      {previewOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            id={popoverId}
            role="dialog"
            aria-label={`Prompt preview: ${label}`}
            style={
              coords
                ? { top: `${coords.top}px`, left: `${coords.left}px` }
                : { top: "-9999px", left: "-9999px" }
            }
            className="fixed z-50 w-[min(92vw,30rem)] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                <span className="truncate text-xs font-semibold">
                  {label} — Prompt Preview
                </span>
              </div>
              <button
                type="button"
                aria-label="Close prompt preview"
                onClick={() => setPreviewOpen(false)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/60 p-2.5 font-mono text-[11px] leading-relaxed text-foreground">
              {prompt}
            </pre>

            <div className="mt-2.5 flex items-center justify-between gap-3">
              <p className="text-[11px] leading-snug text-muted-foreground">
                Paste this into your connected AI coding harness — it will ask you
                for any missing details and call the right MCP tools.
              </p>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Copy Prompt</span>
                  </>
                )}
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

export default AgentPromptButton;

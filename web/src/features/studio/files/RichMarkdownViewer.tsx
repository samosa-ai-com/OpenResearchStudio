import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type MutableRefObject,
} from "react";
import { Copy, MessageSquarePlus } from "lucide-react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/ContextMenu";
import { isMobileSelectionLayout, isTouchContextMenuEvent } from "@/lib/pointer";
import { cn } from "@/lib/utils";
import { useProjectFileIndex } from "../useProjectFileIndex";
import {
  extractMarkdownBlockAnchor,
  extractMarkdownSelectionAnchor,
  formatAnchorLabel,
  type PendingAnchor,
} from "./commentAnchors";
import { renderMarkdownHtml } from "./fileTreeUtils";
import { SelectionCommentBar } from "./SelectionCommentBar";

function RouterNavigateBridge({
  navRef,
}: {
  navRef: MutableRefObject<((to: string) => void) | null>;
}) {
  const navigate = useNavigate();
  useEffect(() => {
    navRef.current = (to: string) => navigate(to);
    return () => {
      navRef.current = null;
    };
  }, [navigate, navRef]);
  return null;
}

function decodeBase64Utf8(b64: string): string {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return "";
  }
}

export interface RichMarkdownViewerProps {
  content: string;
  projectSlug?: string;
  filePath?: string;
  className?: string;
  onAnchorComment?: (anchor: PendingAnchor) => void;
  onCopyText?: (text: string, label: string) => void;
}

interface MdMenuState {
  x: number;
  y: number;
  selectionAnchor: PendingAnchor | null;
  blockAnchor: PendingAnchor | null;
  selectedText: string;
}

export function RichMarkdownViewer({
  content,
  projectSlug,
  filePath,
  className,
  onAnchorComment,
  onCopyText,
}: RichMarkdownViewerProps) {
  const containerRef = useRef<HTMLElement | null>(null);
  const navRef = useRef<((to: string) => void) | null>(null);
  const mouseSelectingRef = useRef(false);
  const selDebounceRef = useRef<number | null>(null);
  const interactingWithBarRef = useRef(false);
  const barInteractTimerRef = useRef<number | null>(null);
  const inRouter = useInRouterContext();
  const [themeTick, setThemeTick] = useState(0);
  const [menu, setMenu] = useState<MdMenuState | null>(null);
  const [floating, setFloating] = useState<{
    x: number;
    y: number;
    anchor: PendingAnchor;
    dockBottom: boolean;
  } | null>(null);
  const fileIndex = useProjectFileIndex(projectSlug);

  const html = useMemo(
    () =>
      renderMarkdownHtml(content, {
        projectSlug,
        filePath,
        existingFiles: fileIndex.ready ? fileIndex.files : undefined,
        existingDirs: fileIndex.ready ? fileIndex.dirs : undefined,
        uniqueBasenames: fileIndex.ready ? fileIndex.uniqueBasenames : undefined,
        includeLineAttrs: true,
      }),
    [content, projectSlug, filePath, fileIndex]
  );

  // Re-render Mermaid diagrams cleanly when light/dark class toggles on <html>
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const obs = new MutationObserver(() => {
      setThemeTick((t) => t + 1);
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);

  const syncSelection = useCallback(() => {
    if (!onAnchorComment || !containerRef.current) return;
    const selAnchor = extractMarkdownSelectionAnchor(containerRef.current);
    if (!selAnchor) {
      setFloating(null);
      return;
    }
    const dockBottom = isMobileSelectionLayout();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) {
      setFloating(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const rect =
      typeof range.getBoundingClientRect === "function"
        ? range.getBoundingClientRect()
        : { left: 0, top: 0, width: 0, height: 0 };
    if (!dockBottom && rect.width === 0 && rect.height === 0) {
      return;
    }
    const x =
      rect.width > 0 || rect.height > 0
        ? Math.min(window.innerWidth - 180, Math.max(12, rect.left + rect.width / 2 - 70))
        : 12;
    const y = rect.width > 0 || rect.height > 0 ? Math.max(12, rect.top - 36) : 12;
    setFloating({
      x,
      y,
      anchor: selAnchor,
      dockBottom,
    });
  }, [onAnchorComment]);

  const markBarInteract = useCallback(() => {
    interactingWithBarRef.current = true;
    if (barInteractTimerRef.current !== null) {
      window.clearTimeout(barInteractTimerRef.current);
    }
    barInteractTimerRef.current = window.setTimeout(() => {
      interactingWithBarRef.current = false;
      barInteractTimerRef.current = null;
    }, 450);
  }, []);

  // Keep floating/bottom selection comment bar in sync across desktop & touch handle dragging
  useEffect(() => {
    if (!onAnchorComment || typeof document === "undefined") return;
    const onSelChange = () => {
      if (selDebounceRef.current !== null) {
        window.clearTimeout(selDebounceRef.current);
        selDebounceRef.current = null;
      }
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        if (interactingWithBarRef.current) {
          return;
        }
        selDebounceRef.current = window.setTimeout(() => {
          selDebounceRef.current = null;
          if (!interactingWithBarRef.current) {
            setFloating(null);
          }
        }, 150);
        return;
      }
      if (mouseSelectingRef.current) {
        return;
      }
      selDebounceRef.current = window.setTimeout(() => {
        selDebounceRef.current = null;
        syncSelection();
      }, 100);
    };
    const onWindowMouseUp = () => {
      if (mouseSelectingRef.current) {
        mouseSelectingRef.current = false;
        syncSelection();
      }
    };
    document.addEventListener("selectionchange", onSelChange);
    window.addEventListener("mouseup", onWindowMouseUp);
    return () => {
      if (selDebounceRef.current !== null) {
        window.clearTimeout(selDebounceRef.current);
        selDebounceRef.current = null;
      }
      if (barInteractTimerRef.current !== null) {
        window.clearTimeout(barInteractTimerRef.current);
        barInteractTimerRef.current = null;
      }
      document.removeEventListener("selectionchange", onSelChange);
      window.removeEventListener("mouseup", onWindowMouseUp);
    };
  }, [onAnchorComment, syncSelection]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const blocks = Array.from(root.querySelectorAll<HTMLElement>(".ors-mermaid"));
    if (blocks.length === 0) return;

    let cancelled = false;
    void (async () => {
      try {
        const mod = await import("mermaid");
        if (cancelled) return;
        const mermaid = mod.default;
        const isDark =
          typeof document !== "undefined" &&
          document.documentElement.classList.contains("dark");
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: isDark ? "dark" : "neutral",
          fontFamily: "ui-sans-serif, system-ui, -apple-system, sans-serif",
        });

        for (let idx = 0; idx < blocks.length; idx += 1) {
          if (cancelled) return;
          const el = blocks[idx];
          const b64 = el.getAttribute("data-mermaid-b64") ?? "";
          const raw = b64 ? decodeBase64Utf8(b64) : el.textContent ?? "";
          if (!raw.trim()) continue;
          const renderId = `ors-mmd-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`;
          try {
            const { svg } = await mermaid.render(renderId, raw);
            if (!cancelled) {
              el.innerHTML = svg;
            }
          } catch (err) {
            if (typeof document !== "undefined") {
              document.getElementById(`d${renderId}`)?.remove();
              document.getElementById(renderId)?.remove();
            }
            if (!cancelled) {
              const msg = err instanceof Error ? err.message : "Mermaid render error";
              el.innerHTML = "";
              const banner = document.createElement("div");
              banner.className = "ors-mermaid-error";
              banner.textContent = `Diagram syntax error: ${msg}`;
              const pre = document.createElement("pre");
              pre.className = "ors-mermaid-fallback";
              const code = document.createElement("code");
              code.textContent = raw;
              pre.appendChild(code);
              el.appendChild(banner);
              el.appendChild(pre);
            }
          }
        }
      } catch {
        // Fallback <pre> remains visible if mermaid fails to load
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [html, themeTick]);

  const handleClick = (e: MouseEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    const anchor = (e.target as HTMLElement | null)?.closest("a[data-ors-internal-link]");
    if (!anchor) return;
    const href = anchor.getAttribute("href");
    if (href && href.startsWith("/projects/") && !href.startsWith("//") && navRef.current) {
      e.preventDefault();
      if (projectSlug && filePath) {
        try {
          const parsed = new URL(href, window.location.origin);
          const expectedPathname = `/projects/${encodeURIComponent(projectSlug)}/files`;
          const targetPath = parsed.searchParams.get("path") ?? "";
          const hasJumpParam =
            parsed.searchParams.has("line") ||
            parsed.searchParams.has("page") ||
            parsed.searchParams.has("comment") ||
            Boolean(parsed.hash);
          if (parsed.pathname === expectedPathname && targetPath === filePath && !hasJumpParam) {
            // Clicking a link to the currently active file with no jump anchor is a strict no-op.
            return;
          }
        } catch {
          // Fall through to router navigation
        }
      }
      navRef.current(href);
    }
  };

  const handleContextMenu = (e: MouseEvent<HTMLElement>) => {
    if (isTouchContextMenuEvent(e)) return;
    if (!onAnchorComment && !onCopyText) return;
    const selAnchor = extractMarkdownSelectionAnchor(containerRef.current);
    const blockAnchor = extractMarkdownBlockAnchor(e.target);
    const selectedText = window.getSelection()?.toString() ?? "";
    if (!selAnchor && !blockAnchor && !selectedText.trim()) return;
    e.preventDefault();
    setFloating(null);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      selectionAnchor: selAnchor,
      blockAnchor,
      selectedText,
    });
  };

  const menuItems: ContextMenuItem[] = [];
  if (menu) {
    if (onAnchorComment && menu.selectionAnchor) {
      const lbl = formatAnchorLabel(menu.selectionAnchor);
      menuItems.push({
        id: "comment-selection",
        label: lbl ? `Comment on selection (${lbl})` : "Comment on selection",
        icon: <MessageSquarePlus className="h-3.5 w-3.5 text-primary" />,
        onSelect: () => onAnchorComment(menu.selectionAnchor!),
      });
    }
    if (onAnchorComment && menu.blockAnchor) {
      const lbl = formatAnchorLabel(menu.blockAnchor);
      menuItems.push({
        id: "comment-block",
        label: lbl ? `Comment on block (${lbl})` : "Comment on block",
        icon: <MessageSquarePlus className="h-3.5 w-3.5 text-muted-foreground" />,
        onSelect: () => onAnchorComment(menu.blockAnchor!),
      });
    }
    if (menu.selectedText.trim() && onCopyText) {
      if (menuItems.length > 0) menuItems.push({ type: "separator", id: "sep-copy" });
      menuItems.push({
        id: "copy-selection",
        label: "Copy Selection",
        icon: <Copy className="h-3.5 w-3.5 text-muted-foreground" />,
        onSelect: () => onCopyText(menu.selectedText, "Selection"),
      });
    }
  }

  return (
    <>
      {inRouter && <RouterNavigateBridge navRef={navRef} />}
      <article
        ref={containerRef}
        className={cn("ors-markdown", className)}
        onClick={handleClick}
        onMouseDown={() => {
          mouseSelectingRef.current = true;
        }}
        onMouseUp={() => {
          mouseSelectingRef.current = false;
          syncSelection();
        }}
        onTouchEnd={() => {
          if (selDebounceRef.current !== null) {
            window.clearTimeout(selDebounceRef.current);
          }
          selDebounceRef.current = window.setTimeout(() => {
            selDebounceRef.current = null;
            syncSelection();
          }, 60);
        }}
        onContextMenu={handleContextMenu}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {floating && onAnchorComment && (
        <SelectionCommentBar
          anchorLabel={formatAnchorLabel(floating.anchor)}
          quote={floating.anchor.kind === "text" ? floating.anchor.quote : undefined}
          position={{ x: floating.x, y: floating.y }}
          dockBottom={floating.dockBottom}
          onInteractStart={markBarInteract}
          onComment={() => {
            interactingWithBarRef.current = false;
            onAnchorComment(floating.anchor);
            setFloating(null);
            window.getSelection()?.removeAllRanges();
          }}
          onDismiss={() => {
            interactingWithBarRef.current = false;
            setFloating(null);
            window.getSelection()?.removeAllRanges();
          }}
        />
      )}
      <ContextMenu
        open={Boolean(menu && menuItems.length > 0)}
        x={menu?.x ?? 0}
        y={menu?.y ?? 0}
        ariaLabel="Markdown actions"
        items={menuItems}
        onClose={() => setMenu(null)}
      />
    </>
  );
}

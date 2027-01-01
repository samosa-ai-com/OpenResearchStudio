import { useEffect, useMemo, useRef, useState, type MouseEvent, type MutableRefObject } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import { useProjectFileIndex } from "../useProjectFileIndex";
import { renderMarkdownHtml } from "./fileTreeUtils";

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
}

export function RichMarkdownViewer({
  content,
  projectSlug,
  filePath,
  className,
}: RichMarkdownViewerProps) {
  const containerRef = useRef<HTMLElement | null>(null);
  const navRef = useRef<((to: string) => void) | null>(null);
  const inRouter = useInRouterContext();
  const [themeTick, setThemeTick] = useState(0);
  const fileIndex = useProjectFileIndex(projectSlug);

  const html = useMemo(
    () =>
      renderMarkdownHtml(content, {
        projectSlug,
        filePath,
        existingFiles: fileIndex.ready ? fileIndex.files : undefined,
        existingDirs: fileIndex.ready ? fileIndex.dirs : undefined,
        uniqueBasenames: fileIndex.ready ? fileIndex.uniqueBasenames : undefined,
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
      navRef.current(href);
    }
  };

  return (
    <>
      {inRouter && <RouterNavigateBridge navRef={navRef} />}
      <article
        ref={containerRef}
        className={cn("ors-markdown", className)}
        onClick={handleClick}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </>
  );
}

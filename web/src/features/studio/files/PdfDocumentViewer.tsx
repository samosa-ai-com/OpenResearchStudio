import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  MessageSquarePlus,
  Pin,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/ContextMenu";
import { isMobileSelectionLayout, isTouchContextMenuEvent } from "@/lib/pointer";
import { cn } from "@/lib/utils";
import type { CommentItem } from "../studioApi";
import { trimQuote, type PendingAnchor } from "./commentAnchors";
import { SelectionCommentBar } from "./SelectionCommentBar";

export interface PdfDocumentViewerProps {
  rawUrl: string;
  downloadUrl: string;
  title: string;
  comments: CommentItem[];
  pendingAnchor: PendingAnchor | null;
  activeCommentId: string | null;
  jumpToPage?: { page: number; seq: number } | null;
  onAnchorSelect: (anchor: PendingAnchor) => void;
  onFocusComment: (commentId: string) => void;
  onCopyText: (text: string, label: string) => void;
}

type PdfModule = typeof import("pdfjs-dist");
type PdfDocumentProxy = import("pdfjs-dist/types/src/display/api").PDFDocumentProxy;

interface PdfMenuState {
  x: number;
  y: number;
  page: number;
  xPct: number;
  yPct: number;
  selectedQuote?: string;
}

function PdfPageCanvas({
  pdfDoc,
  pdfjs,
  pageNum,
  scale,
  pageComments,
  pendingPinOnPage,
  activeCommentId,
  pinMode,
  isHighlighted,
  onSelectAnchor,
  onFocusComment,
  onOpenMenu,
  onVisible,
}: {
  pdfDoc: PdfDocumentProxy;
  pdfjs: PdfModule;
  pageNum: number;
  scale: number;
  pageComments: CommentItem[];
  pendingPinOnPage: { x_pct: number; y_pct: number } | null;
  activeCommentId: string | null;
  pinMode: boolean;
  isHighlighted: boolean;
  onSelectAnchor: (anchor: PendingAnchor) => void;
  onFocusComment: (commentId: string) => void;
  onOpenMenu: (state: PdfMenuState) => void;
  onVisible: (pageNum: number) => void;
}) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(pageNum <= 2);
  const [pageSize, setPageSize] = useState<{ w: number; h: number }>({
    w: Math.round(612 * scale),
    h: Math.round(792 * scale),
  });

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
            onVisible(pageNum);
          }
        }
      },
      { rootMargin: "350px 0px" }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [pageNum, onVisible]);

  useEffect(() => {
    if (!inView) return;
    let cancelled = false;
    let renderTask: { cancel?: () => void; promise: Promise<void> } | null = null;
    let textLayerInstance: { cancel?: () => void } | null = null;

    void (async () => {
      try {
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.floor(viewport.width);
        const h = Math.floor(viewport.height);
        setPageSize({ w, h });

        const canvas = canvasRef.current;
        if (canvas) {
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${w}px`;
          canvas.style.height = `${h}px`;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, w, h);
            renderTask = page.render({
              canvas,
              canvasContext: ctx,
              viewport,
            }) as { cancel?: () => void; promise: Promise<void> };
            await renderTask.promise;
          }
        }

        if (cancelled) return;
        const tlContainer = textLayerRef.current;
        if (tlContainer) {
          tlContainer.innerHTML = "";
          tlContainer.style.setProperty("--total-scale-factor", String(scale));
          const textContent = await page.getTextContent();
          if (cancelled) return;
          const tl = new pdfjs.TextLayer({
            textContentSource: textContent,
            container: tlContainer,
            viewport,
          });
          textLayerInstance = tl;
          await tl.render();
        }
      } catch {
        // Ignore cancelled renders on zoom / unmount
      }
    })();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel?.();
      } catch {
        /* ignore */
      }
      try {
        textLayerInstance?.cancel?.();
      } catch {
        /* ignore */
      }
    };
  }, [pdfDoc, pdfjs, pageNum, scale, inView]);

  const pinCoordsFromEvent = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const xPct = Math.round(((e.clientX - rect.left) / Math.max(rect.width, 1)) * 1000) / 10;
    const yPct = Math.round(((e.clientY - rect.top) / Math.max(rect.height, 1)) * 1000) / 10;
    return {
      xPct: Math.max(0, Math.min(100, xPct)),
      yPct: Math.max(0, Math.min(100, yPct)),
    };
  };

  const spatialComments = pageComments.filter(
    (c) => typeof c.anchor?.x_pct === "number" && typeof c.anchor?.y_pct === "number"
  );

  return (
    <div
      ref={wrapperRef}
      data-page-number={pageNum}
      style={{ width: pageSize.w, height: pageSize.h }}
      onClick={(e) => {
        if (!pinMode) return;
        const { xPct, yPct } = pinCoordsFromEvent(e);
        onSelectAnchor({ kind: "pdf", page: pageNum, x_pct: xPct, y_pct: yPct });
      }}
      onContextMenu={(e) => {
        if (isTouchContextMenuEvent(e)) return;
        e.preventDefault();
        const { xPct, yPct } = pinCoordsFromEvent(e);
        const sel = window.getSelection();
        const selectedQuote =
          sel && !sel.isCollapsed ? trimQuote(sel.toString()) : undefined;
        onOpenMenu({
          x: e.clientX,
          y: e.clientY,
          page: pageNum,
          xPct,
          yPct,
          selectedQuote,
        });
      }}
      className={cn(
        "relative mx-auto shrink-0 overflow-hidden rounded-sm border bg-white shadow-sm transition-shadow",
        pinMode && "cursor-crosshair",
        isHighlighted
          ? "border-primary ring-2 ring-primary/40"
          : "border-border"
      )}
    >
      <canvas ref={canvasRef} className="block" />
      <div
        ref={textLayerRef}
        className="ors-pdf-text-layer pointer-events-auto"
      />
      {/* Page number & comment count badge */}
      <div className="pointer-events-none absolute right-2 bottom-2 flex items-center gap-1 rounded bg-background/85 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground shadow-xs">
        <span>p. {pageNum}</span>
        {pageComments.length > 0 && (
          <span className="rounded bg-primary/15 px-1 text-primary">
            {pageComments.length}
          </span>
        )}
      </div>

      {/* Spatial pins on this page */}
      {spatialComments.map((c, idx) => {
        const isActive = activeCommentId === c.id;
        return (
          <button
            key={c.id}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onFocusComment(c.id);
            }}
            style={{ left: `${c.anchor.x_pct}%`, top: `${c.anchor.y_pct}%` }}
            title={c.body}
            className={cn(
              "absolute z-10 flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-on-status text-[10px] font-bold text-on-status shadow transition-transform hover:scale-110",
              c.status === "resolved"
                ? "bg-success"
                : c.stale_anchor
                  ? "bg-warning"
                  : "bg-danger",
              isActive && "scale-110 ring-2 ring-primary ring-offset-1"
            )}
          >
            {idx + 1}
          </button>
        );
      })}

      {pendingPinOnPage && (
        <div
          style={{ left: `${pendingPinOnPage.x_pct}%`, top: `${pendingPinOnPage.y_pct}%` }}
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary p-1 shadow"
        >
          <Pin className="h-3 w-3 text-primary-foreground" aria-hidden="true" />
        </div>
      )}
    </div>
  );
}

function getDefaultPdfScale(): number {
  if (typeof window === "undefined") return 1.2;
  if (window.innerWidth < 640) return 0.52;
  if (window.innerWidth < 900) return 0.9;
  return 1.2;
}

/**
 * Offline PDF document viewer backed by `pdfjs-dist` with local worker bundling,
 * selectable text layer for quoted page comments, spatial pin mode, and seamless
 * fallback to the native browser `<iframe>` viewer.
 */
export function PdfDocumentViewer({
  rawUrl,
  downloadUrl,
  title,
  comments,
  pendingAnchor,
  activeCommentId,
  jumpToPage,
  onAnchorSelect,
  onFocusComment,
  onCopyText,
}: PdfDocumentViewerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [nativeFallback, setNativeFallback] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pdfState, setPdfState] = useState<{
    pdfjs: PdfModule;
    doc: PdfDocumentProxy;
    numPages: number;
  } | null>(null);
  const [scale, setScale] = useState<number>(getDefaultPdfScale);
  const [currentPage, setCurrentPage] = useState(1);
  const [pinMode, setPinMode] = useState(false);
  const [highlightedPage, setHighlightedPage] = useState<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const mouseSelectingRef = useRef(false);
  const selDebounceRef = useRef<number | null>(null);
  const interactingWithBarRef = useRef(false);
  const barInteractTimerRef = useRef<number | null>(null);
  const [menu, setMenu] = useState<PdfMenuState | null>(null);
  const [floating, setFloating] = useState<{
    x: number;
    y: number;
    page: number;
    quote: string;
    dockBottom: boolean;
  } | null>(null);

  useEffect(() => {
    if (nativeFallback) return;
    let cancelled = false;
    let loadingTask: { destroy: () => Promise<void>; promise: Promise<PdfDocumentProxy> } | null =
      null;
    let loadedDoc: PdfDocumentProxy | null = null;
    setLoading(true);
    setLoadError(null);
    setPdfState(null);
    setCurrentPage(1);

    void (async () => {
      try {
        const [pdfjs, workerMod] = await Promise.all([
          import("pdfjs-dist"),
          import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
        ]);
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
        loadingTask = pdfjs.getDocument({
          url: rawUrl,
          withCredentials: true,
        });
        const doc = await loadingTask.promise;
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }
        loadedDoc = doc;
        setPdfState({ pdfjs, doc, numPages: doc.numPages });
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : "PDF preview unavailable");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (loadedDoc) {
        void loadedDoc.cleanup();
      }
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
  }, [rawUrl, nativeFallback]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  const scrollToPage = useCallback((pageNum: number) => {
    const clamped = pdfState ? Math.max(1, Math.min(pdfState.numPages, pageNum)) : pageNum;
    setCurrentPage(clamped);
    setHighlightedPage(clamped);
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-page-number="${clamped}"]`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedPage((cur) => (cur === clamped ? null : cur));
      highlightTimerRef.current = null;
    }, 1800);
  }, [pdfState]);

  useEffect(() => {
    if (jumpToPage && jumpToPage.page > 0 && pdfState) {
      scrollToPage(jumpToPage.page);
    }
  }, [jumpToPage, pdfState, scrollToPage]);

  const commentsByPage = useMemo(() => {
    const map = new Map<number, CommentItem[]>();
    for (const c of comments) {
      const p = typeof c.anchor?.page === "number" && c.anchor.page > 0 ? c.anchor.page : 0;
      if (p > 0) {
        const list = map.get(p) ?? [];
        list.push(c);
        map.set(p, list);
      }
    }
    return map;
  }, [comments]);

  const syncSelection = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setFloating(null);
      return;
    }
    const quote = trimQuote(sel.toString());
    if (!quote) {
      setFloating(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const host =
      range.startContainer instanceof HTMLElement
        ? range.startContainer
        : range.startContainer.parentElement;
    const pageEl = host?.closest<HTMLElement>("[data-page-number]");
    const pageNum = Number(pageEl?.getAttribute("data-page-number") ?? "0");
    if (!(pageNum > 0) || !scrollRef.current?.contains(pageEl!)) {
      setFloating(null);
      return;
    }
    const dockBottom = isMobileSelectionLayout();
    const rect =
      typeof range.getBoundingClientRect === "function"
        ? range.getBoundingClientRect()
        : { left: 0, top: 0, width: 0, height: 0 };
    const x =
      rect.width > 0 || rect.height > 0
        ? Math.min(window.innerWidth - 220, Math.max(12, rect.left + rect.width / 2 - 90))
        : 12;
    const y = rect.width > 0 || rect.height > 0 ? Math.max(12, rect.top - 36) : 12;
    setFloating({
      x,
      y,
      page: pageNum,
      quote,
      dockBottom,
    });
  }, []);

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

  useEffect(() => {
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
  }, [syncSelection]);

  const menuItems: ContextMenuItem[] = [];
  if (menu) {
    if (menu.selectedQuote) {
      menuItems.push({
        id: "comment-pdf-sel",
        label: `Comment on selection (p. ${menu.page})`,
        icon: <MessageSquarePlus className="h-3.5 w-3.5 text-primary" />,
        onSelect: () => {
          onAnchorSelect({ kind: "pdf", page: menu.page, quote: menu.selectedQuote });
          window.getSelection()?.removeAllRanges();
        },
      });
    }
    menuItems.push({
      id: "comment-pdf-pin",
      label: `Pin comment here (p. ${menu.page})`,
      icon: <Pin className="h-3.5 w-3.5 text-primary" />,
      onSelect: () => {
        onAnchorSelect({
          kind: "pdf",
          page: menu.page,
          x_pct: menu.xPct,
          y_pct: menu.yPct,
        });
      },
    });
    if (menu.selectedQuote) {
      menuItems.push({ type: "separator", id: "sep-pdf-copy" });
      menuItems.push({
        id: "copy-pdf-sel",
        label: "Copy Selection",
        icon: <Copy className="h-3.5 w-3.5 text-muted-foreground" />,
        onSelect: () => onCopyText(menu.selectedQuote!, "PDF selection"),
      });
    }
  }

  const showIframe = nativeFallback || Boolean(loadError);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-3 py-1 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {!showIframe && pdfState && (
            <>
              <div className="inline-flex items-center gap-1 rounded border border-border bg-background/80 px-1 py-0.5 tabular-nums">
                <button
                  type="button"
                  aria-label="Previous page"
                  disabled={currentPage <= 1}
                  onClick={() => scrollToPage(currentPage - 1)}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted disabled:opacity-40"
                >
                  <ChevronLeft className="h-3 w-3" />
                </button>
                <span className="px-1 text-xs text-foreground">
                  {currentPage} / {pdfState.numPages}
                </span>
                <button
                  type="button"
                  aria-label="Next page"
                  disabled={currentPage >= pdfState.numPages}
                  onClick={() => scrollToPage(currentPage + 1)}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted disabled:opacity-40"
                >
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>

              <div className="inline-flex items-center gap-0.5 rounded border border-border bg-background/80 p-0.5">
                <button
                  type="button"
                  aria-label="Zoom out PDF"
                  onClick={() => setScale((s) => Math.max(0.35, Math.round((s - 0.15) * 100) / 100))}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted"
                >
                  <ZoomOut className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setScale(getDefaultPdfScale())}
                  className="rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-foreground hover:bg-muted"
                >
                  {Math.round((scale / 1.2) * 100)}%
                </button>
                <button
                  type="button"
                  aria-label="Zoom in PDF"
                  onClick={() => setScale((s) => Math.min(2.4, Math.round((s + 0.15) * 100) / 100))}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted"
                >
                  <ZoomIn className="h-3 w-3" />
                </button>
              </div>

              <button
                type="button"
                aria-pressed={pinMode}
                onClick={() => setPinMode((p) => !p)}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded border px-2 text-xs font-medium transition-colors",
                  pinMode
                    ? "border-primary bg-primary/12 text-primary"
                    : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
              >
                <Pin className="h-3 w-3" aria-hidden="true" />
                Pin Mode
              </button>
            </>
          )}
          {showIframe && (
            <span className="text-muted-foreground">
              {loadError ? "Native viewer fallback (pdf.js unavailable)" : "Native PDF Viewer"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setNativeFallback((v) => !v)}
            className="rounded border border-border bg-background px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {showIframe ? "Interactive Viewer" : "Native Viewer"}
          </button>
          <a
            href={rawUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            <ExternalLink className="h-3 w-3" /> Open
          </a>
          <a
            href={downloadUrl}
            download
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            <Download className="h-3 w-3" /> Download
          </a>
        </div>
      </div>

      {showIframe ? (
        <iframe
          title={title}
          src={rawUrl}
          className="min-h-0 w-full flex-1 border-0 bg-muted/20"
        />
      ) : loading ? (
        <div className="flex flex-1 items-center justify-center p-8 text-xs text-muted-foreground">
          Loading PDF pages…
        </div>
      ) : pdfState ? (
        <div
          ref={scrollRef}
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
          className="ors-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-auto bg-muted/35 p-4"
        >
          {Array.from({ length: pdfState.numPages }).map((_, idx) => {
            const pNum = idx + 1;
            const pendingPinOnPage =
              pendingAnchor?.kind === "pdf" &&
              pendingAnchor.page === pNum &&
              typeof pendingAnchor.x_pct === "number" &&
              typeof pendingAnchor.y_pct === "number"
                ? { x_pct: pendingAnchor.x_pct, y_pct: pendingAnchor.y_pct }
                : null;
            return (
              <PdfPageCanvas
                key={pNum}
                pdfDoc={pdfState.doc}
                pdfjs={pdfState.pdfjs}
                pageNum={pNum}
                scale={scale}
                pageComments={commentsByPage.get(pNum) ?? []}
                pendingPinOnPage={pendingPinOnPage}
                activeCommentId={activeCommentId}
                pinMode={pinMode}
                isHighlighted={highlightedPage === pNum}
                onSelectAnchor={(anchor) => {
                  onAnchorSelect(anchor);
                  if (anchor.kind === "pdf" && typeof anchor.x_pct === "number") {
                    setPinMode(false);
                  }
                }}
                onFocusComment={onFocusComment}
                onOpenMenu={setMenu}
                onVisible={setCurrentPage}
              />
            );
          })}
        </div>
      ) : null}

      {floating && (
        <SelectionCommentBar
          anchorLabel={`p. ${floating.page}`}
          quote={floating.quote}
          position={{ x: floating.x, y: floating.y }}
          dockBottom={floating.dockBottom}
          onInteractStart={markBarInteract}
          onComment={() => {
            interactingWithBarRef.current = false;
            onAnchorSelect({ kind: "pdf", page: floating.page, quote: floating.quote });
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
        ariaLabel="PDF actions"
        items={menuItems}
        onClose={() => setMenu(null)}
      />
    </div>
  );
}

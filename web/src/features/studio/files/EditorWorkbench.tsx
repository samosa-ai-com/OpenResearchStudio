import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileArchive,
  FolderOpen,
  Lock,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  Network,
  PanelLeft,
  Pin,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Upload,
  WrapText,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/ContextMenu";
import { FullscreenModal } from "@/components/ui/FullscreenModal";
import { AppErrorBoundary, SectionErrorBoundary } from "@/components/ui/RouteErrorBoundary";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/status";
import { lazyWithRetry } from "@/lib/chunkRecovery";
import { plural } from "@/lib/labels";
import { isMobileSelectionLayout, isTouchContextMenuEvent } from "@/lib/pointer";
import { formatShortcut, isPrimaryModEvent } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { formatBytes, type CommentItem } from "../studioApi";
import {
  formatAnchorLabel,
  selectionToLineRange,
  trimQuote,
  type PendingAnchor,
} from "./commentAnchors";
import { CsvQuickChart, hasVisualJsonShape, JsonQuickVisualizer } from "./DataQuickVisualizer";
import { FileNodeIcon } from "./FileIcon";
import {
  classifyFile,
  fileKindLabel,
  getBaseName,
  getExt,
  parseCsv,
} from "./fileTreeUtils";
import { HtmlBriefViewer } from "./HtmlBriefViewer";
import { RichMarkdownViewer } from "./RichMarkdownViewer";
import { SelectionCommentBar } from "./SelectionCommentBar";

const PdfDocumentViewer = lazyWithRetry(() =>
  import("./PdfDocumentViewer").then((m) => ({ default: m.PdfDocumentViewer }))
);

export interface ZipEntryInfo {
  name: string;
  size: number;
  compressed_size: number;
}

export interface FileDetailResponse {
  path: string;
  size: number;
  mtime?: string;
  is_binary?: boolean;
  is_linked_external?: boolean;
  read_only?: boolean;
  mime_hint?: string;
  truncated?: boolean;
  content: string;
  zip_entries?: ZipEntryInfo[];
}

interface EditorWorkbenchProps {
  projectSlug?: string;
  rootPath: string;
  openTabs: string[];
  selectedPath: string;
  activeFolder?: string;
  isSymlink: boolean;
  isLinkedExternal?: boolean;
  fileData?: FileDetailResponse;
  isLoadingFile: boolean;
  editorText: string;
  dirtyPaths: Set<string>;
  saving: boolean;
  typingLockActive: boolean;
  comments: CommentItem[];
  pendingAnchor: PendingAnchor | null;
  highlightedLine?: number | null;
  jumpToPage?: { page: number; seq: number } | null;
  activeCommentId: string | null;
  commentsOpen: boolean;
  sidebarOpen?: boolean;
  narrow?: boolean;
  rawUrl: string;
  downloadUrl: string;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onCloseOtherTabs?: (path: string) => void;
  onCloseTabsToRight?: (path: string) => void;
  onCloseAllTabs?: () => void;
  onRevealInExplorer?: (path: string) => void;
  onOpenQuickOpen?: () => void;
  onToggleSidebar?: () => void;
  onEditorChange: (value: string) => void;
  onSave: () => void;
  onDiscard: () => void;
  onAnchorSelect: (anchor: PendingAnchor) => void;
  onFocusComment: (commentId: string) => void;
  onCopyText: (text: string, label: string) => void;
  onToggleComments: () => void;
  onUploadFiles?: (files: FileList, dirPath: string) => Promise<void>;
  graphMode?: boolean;
  onToggleGraphMode?: () => void;
  graphContent?: ReactNode;
}

type MdViewMode = "preview" | "split" | "edit";
type HtmlViewMode = "preview" | "split" | "code";
type TableViewMode = "table" | "chart" | "raw";
type JsonViewMode = "visual" | "formatted" | "raw";
type ImageBackdrop = "light" | "checker" | "dark";

export function EditorWorkbench({
  projectSlug,
  rootPath,
  openTabs,
  selectedPath,
  activeFolder = "",
  isSymlink,
  isLinkedExternal = false,
  fileData,
  isLoadingFile,
  editorText,
  dirtyPaths,
  saving,
  typingLockActive,
  comments,
  pendingAnchor,
  highlightedLine = null,
  jumpToPage = null,
  activeCommentId,
  commentsOpen,
  sidebarOpen = true,
  narrow = false,
  rawUrl,
  downloadUrl,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onCloseAllTabs,
  onRevealInExplorer,
  onOpenQuickOpen,
  onToggleSidebar,
  onEditorChange,
  onSave,
  onDiscard,
  onAnchorSelect,
  onFocusComment,
  onCopyText,
  onToggleComments,
  onUploadFiles,
  graphMode = false,
  onToggleGraphMode,
  graphContent,
}: EditorWorkbenchProps) {
  const [emptyDragOver, setEmptyDragOver] = useState(false);
  const emptyUploadRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [mdMode, setMdMode] = useState<MdViewMode>("preview");
  const [htmlMode, setHtmlMode] = useState<HtmlViewMode>("preview");
  const [tableMode, setTableMode] = useState<TableViewMode>("table");
  const [jsonMode, setJsonMode] = useState<JsonViewMode>("formatted");
  const [jsonAutoKey, setJsonAutoKey] = useState<string>("");
  const [wordWrap, setWordWrap] = useState(true);
  const [tableFilter, setTableFilter] = useState("");
  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const previewScrollRef = useRef<HTMLDivElement | null>(null);
  const csvScrollRef = useRef<HTMLDivElement | null>(null);
  const jsonScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const scrollReadyKeysRef = useRef<Set<string>>(new Set());
  const prevOpenTabsRef = useRef<{ slug: string | undefined; tabs: string[] }>({
    slug: projectSlug,
    tabs: openTabs,
  });
  const appliedHighlightModeKeyRef = useRef<string>("");
  const appliedHighlightScrollKeyRef = useRef<string>("");
  const [imageZoom, setImageZoom] = useState<number | "fit">("fit");
  const [imageBackdrop, setImageBackdrop] = useState<ImageBackdrop>("light");
  const [showPins, setShowPins] = useState(true);
  const [textSelAnchor, setTextSelAnchor] = useState<PendingAnchor | null>(null);
  const interactingWithBarRef = useRef(false);
  const blurClearTimerRef = useRef<number | null>(null);
  const barInteractTimerRef = useRef<number | null>(null);

  // Context menu states
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const [editorMenu, setEditorMenu] = useState<{
    x: number;
    y: number;
    selAnchor: PendingAnchor | null;
    cursorLine: number;
    selectedText: string;
  } | null>(null);
  const [imageMenu, setImageMenu] = useState<{
    x: number;
    y: number;
    x_pct: number;
    y_pct: number;
  } | null>(null);
  const [csvRowMenu, setCsvRowMenu] = useState<{
    x: number;
    y: number;
    rowNum: number;
    rowText: string;
  } | null>(null);
  const [agentMenuPos, setAgentMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [moreMenuPos, setMoreMenuPos] = useState<{ x: number; y: number } | null>(null);

  const ext = getExt(selectedPath);
  const kind = classifyFile(selectedPath, ext);
  const isImage = kind === "image";
  const isPdf = kind === "pdf";
  const isZip = kind === "zip";
  const isBinary = Boolean(fileData?.is_binary) || kind === "binary";
  const isDirty = dirtyPaths.has(selectedPath);
  useEffect(() => {
    if (!narrow) return;
    if (mdMode === "split") setMdMode("preview");
    if (htmlMode === "split") setHtmlMode("preview");
  }, [narrow, mdMode, htmlMode]);

  const effectiveLinkedExternal = isLinkedExternal || Boolean(fileData?.is_linked_external);
  const isTextEditable = !isImage && !isPdf && !isZip && !isBinary && Boolean(selectedPath);
  const canEditFile = isTextEditable && !effectiveLinkedExternal;

  useEffect(() => {
    if (effectiveLinkedExternal && kind === "markdown" && mdMode !== "preview") {
      setMdMode("preview");
    }
  }, [effectiveLinkedExternal, kind, mdMode]);

  useEffect(() => {
    setTableFilter("");
    setImageZoom("fit");
    setTextSelAnchor(null);
    if (kind === "json" && editorText && jsonAutoKey !== selectedPath) {
      setJsonMode(hasVisualJsonShape(editorText, selectedPath) ? "visual" : "formatted");
      setJsonAutoKey(selectedPath);
    }
  }, [selectedPath, kind, editorText, jsonAutoKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isPrimaryModEvent(e) && e.key.toLowerCase() === "s") {
        if (canEditFile && selectedPath) {
          e.preventDefault();
          onSave();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEditFile, selectedPath, onSave]);

  const csvData = useMemo(() => {
    if (kind !== "csv") return null;
    return parseCsv(editorText, 300);
  }, [kind, editorText]);

  const filteredCsvRows = useMemo(() => {
    if (!csvData) return [];
    const q = tableFilter.trim().toLowerCase();
    if (!q) return csvData.rows;
    return csvData.rows.filter((row) => row.some((cell) => cell.toLowerCase().includes(q)));
  }, [csvData, tableFilter]);

  const formattedJson = useMemo(() => {
    if (kind !== "json") return "";
    try {
      return JSON.stringify(JSON.parse(editorText), null, 2);
    } catch {
      return editorText;
    }
  }, [kind, editorText]);

  const lines = useMemo(() => editorText.split("\n"), [editorText]);
  const wordCount = useMemo(() => {
    const trimmed = editorText.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [editorText]);

  const handleImageClick = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x_pct = Math.round(((e.clientX - rect.left) / Math.max(rect.width, 1)) * 1000) / 10;
    const y_pct = Math.round(((e.clientY - rect.top) / Math.max(rect.height, 1)) * 1000) / 10;
    onAnchorSelect({ kind: "pin", x_pct, y_pct });
  };

  const breadcrumbs = selectedPath ? selectedPath.split("/") : [];
  const fullFsPath = rootPath && selectedPath ? `${rootPath}/${selectedPath}` : selectedPath;

  const pendingLineAnchor =
    pendingAnchor?.kind === "text" ? pendingAnchor.line_start : null;
  const pendingLineEnd =
    pendingAnchor?.kind === "text" ? pendingAnchor.line_end ?? pendingAnchor.line_start : null;
  const pendingPin =
    pendingAnchor?.kind === "pin" ? pendingAnchor : null;

  // Switch view mode once per ?line=N deep-link so line numbers become visible.
  useEffect(() => {
    if (!highlightedLine || highlightedLine <= 0 || !editorText) {
      if (!highlightedLine) {
        appliedHighlightModeKeyRef.current = "";
        appliedHighlightScrollKeyRef.current = "";
      }
      return;
    }
    const key = `${selectedPath}:${highlightedLine}`;
    if (appliedHighlightModeKeyRef.current === key) return;
    appliedHighlightModeKeyRef.current = key;
    if (kind === "markdown" && mdMode === "preview") {
      setMdMode(narrow ? "edit" : "split");
    } else if (kind === "json" && jsonMode !== "raw") {
      setJsonMode("raw");
    } else if (kind === "csv" && tableMode !== "raw") {
      setTableMode("raw");
    } else if (kind === "html" && htmlMode === "preview") {
      setHtmlMode(narrow ? "code" : "split");
    }
  }, [highlightedLine, selectedPath, editorText, kind, mdMode, jsonMode, tableMode, htmlMode, narrow]);

  // Scroll separately once the line-numbered gutter is actually mounted.
  useEffect(() => {
    if (!highlightedLine || highlightedLine <= 0 || !editorText) return;
    const key = `${selectedPath}:${highlightedLine}`;
    if (appliedHighlightScrollKeyRef.current === key) return;
    const editorVisible =
      (kind === "markdown" && mdMode !== "preview") ||
      (kind === "json" && jsonMode === "raw") ||
      (kind === "csv" && tableMode === "raw") ||
      (kind === "html" && htmlMode !== "preview") ||
      (kind !== "markdown" && kind !== "json" && kind !== "csv" && kind !== "html" && isTextEditable);
    if (!editorVisible) return;
    const timer = window.setTimeout(() => {
      const target = editorContainerRef.current?.querySelector<HTMLElement>(
        `[data-line-number="${highlightedLine}"]`
      );
      if (target) {
        appliedHighlightScrollKeyRef.current = key;
        if (typeof target.scrollIntoView === "function") {
          target.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [
    highlightedLine,
    selectedPath,
    editorText,
    kind,
    mdMode,
    jsonMode,
    tableMode,
    htmlMode,
    isTextEditable,
  ]);

  const updateTextareaSelection = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (el.selectionEnd > el.selectionStart) {
      const range = selectionToLineRange(editorText, el.selectionStart, el.selectionEnd);
      setTextSelAnchor({
        kind: "text",
        line_start: range.line_start,
        line_end: range.line_end,
        quote: range.quote,
      });
    } else {
      setTextSelAnchor(null);
    }
  }, [editorText]);

  // Keep textarea selection synced on mobile handle drags (which emit selectionchange)
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onSelChange = () => {
      if (document.activeElement === textareaRef.current) {
        updateTextareaSelection();
      }
    };
    document.addEventListener("selectionchange", onSelChange);
    return () => {
      document.removeEventListener("selectionchange", onSelChange);
      if (blurClearTimerRef.current !== null) {
        window.clearTimeout(blurClearTimerRef.current);
        blurClearTimerRef.current = null;
      }
      if (barInteractTimerRef.current !== null) {
        window.clearTimeout(barInteractTimerRef.current);
        barInteractTimerRef.current = null;
      }
    };
  }, [updateTextareaSelection]);

  const isCurrentFileReady =
    Boolean(selectedPath) &&
    !isLoadingFile &&
    (!fileData?.path || fileData.path === selectedPath);
  const hasFileContent =
    !fileData ||
    Boolean(fileData.is_binary) ||
    fileData.content === "" ||
    editorText.length > 0;

  // Prune scroll memory for any closed tabs within the same project so reopening starts fresh at 0.
  useEffect(() => {
    const prev = prevOpenTabsRef.current;
    if (prev.slug === projectSlug) {
      const nextSet = new Set(openTabs);
      for (const prevPath of prev.tabs) {
        if (!nextSet.has(prevPath)) {
          const prefix = `${projectSlug}::${prevPath}::`;
          for (const key of Array.from(scrollPositionsRef.current.keys())) {
            if (key.startsWith(prefix)) {
              scrollPositionsRef.current.delete(key);
            }
          }
        }
      }
    }
    prevOpenTabsRef.current = { slug: projectSlug, tabs: openTabs };
  }, [openTabs, projectSlug]);

  const recordPaneScroll = useCallback(
    (paneKey: string, scrollTop: number) => {
      if (!selectedPath || !isCurrentFileReady) return;
      const key = `${projectSlug}::${selectedPath}::${paneKey}`;
      // Ignore browser clamp/reset events emitted before restoration completes.
      if (!scrollReadyKeysRef.current.has(key)) return;
      scrollPositionsRef.current.set(key, Math.max(0, scrollTop));
    },
    [projectSlug, selectedPath, isCurrentFileReady]
  );

  // Deterministic per-file scroll restoration (immune to async loading, typing & tab-switch clamping).
  useLayoutEffect(() => {
    const readyKeys = scrollReadyKeysRef.current;
    readyKeys.clear();
    if (!isCurrentFileReady || !hasFileContent || !selectedPath) return;

    const activePanes: Array<{ key: string; el: HTMLDivElement | null; skipRestore?: boolean }> = [];
    if (kind === "markdown" && mdMode === "preview") {
      activePanes.push({ key: "md-preview", el: previewScrollRef.current });
    } else if (kind === "markdown" && mdMode === "split") {
      activePanes.push({
        key: "editor",
        el: editorContainerRef.current,
        skipRestore: Boolean(highlightedLine && highlightedLine > 0),
      });
      activePanes.push({ key: "md-split-preview", el: previewScrollRef.current });
    } else if (kind === "csv" && tableMode === "table") {
      activePanes.push({ key: "csv-table", el: csvScrollRef.current });
    } else if (kind === "json" && jsonMode === "formatted") {
      activePanes.push({ key: "json-formatted", el: jsonScrollRef.current });
    } else if (isTextEditable) {
      activePanes.push({
        key: "editor",
        el: editorContainerRef.current,
        skipRestore: Boolean(highlightedLine && highlightedLine > 0),
      });
    }

    const validPanes = activePanes.filter(
      (p): p is { key: string; el: HTMLDivElement; skipRestore?: boolean } => Boolean(p.el)
    );
    if (validPanes.length === 0) return;

    const restorablePanes = validPanes.filter((p) => !p.skipRestore);
    const initialHeights = new Map<string, number>();
    let userInteracted = false;

    const markInteracted = () => {
      userInteracted = true;
    };

    for (const pane of restorablePanes) {
      const fullKey = `${projectSlug}::${selectedPath}::${pane.key}`;
      const savedTop = scrollPositionsRef.current.get(fullKey) ?? 0;
      pane.el.scrollTop = savedTop;
      initialHeights.set(fullKey, pane.el.scrollHeight);
      readyKeys.add(fullKey);
      pane.el.addEventListener("wheel", markInteracted, { passive: true, once: true });
      pane.el.addEventListener("touchstart", markInteracted, { passive: true, once: true });
      pane.el.addEventListener("pointerdown", markInteracted, { passive: true, once: true });
    }

    let cancelled = false;
    const rafId = window.requestAnimationFrame(() => {
      if (cancelled) return;
      if (!userInteracted) {
        for (const pane of restorablePanes) {
          const fullKey = `${projectSlug}::${selectedPath}::${pane.key}`;
          const prevHeight = initialHeights.get(fullKey) ?? 0;
          if (pane.el.scrollHeight !== prevHeight) {
            pane.el.scrollTop = scrollPositionsRef.current.get(fullKey) ?? 0;
          }
        }
      }
      // Also allow subsequent manual scrolls on line-highlighted editors to persist.
      for (const pane of validPanes) {
        if (pane.skipRestore) {
          readyKeys.add(`${projectSlug}::${selectedPath}::${pane.key}`);
        }
      }
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      for (const pane of restorablePanes) {
        pane.el.removeEventListener("wheel", markInteracted);
        pane.el.removeEventListener("touchstart", markInteracted);
        pane.el.removeEventListener("pointerdown", markInteracted);
      }
      readyKeys.clear();
    };
  }, [
    projectSlug,
    selectedPath,
    kind,
    mdMode,
    jsonMode,
    tableMode,
    isTextEditable,
    isCurrentFileReady,
    hasFileContent,
    fullscreenOpen,
    highlightedLine,
  ]);

  const renderLineNumberedEditor = (extraClass?: string) => (
    <div
      ref={editorContainerRef}
      onScroll={(e) => recordPaneScroll("editor", e.currentTarget.scrollTop)}
      className={cn("ors-scroll flex min-h-0 flex-1 overflow-auto bg-background", extraClass)}
    >
      <div
        aria-label="Line numbers"
        className="sticky left-0 shrink-0 select-none border-r border-border bg-muted/30 py-3 pl-2 pr-2.5 text-right font-mono text-xs leading-[1.6] text-muted-foreground"
      >
        {lines.map((_, idx) => {
          const lineNum = idx + 1;
          const active =
            pendingLineAnchor !== null &&
            pendingLineEnd !== null &&
            lineNum >= pendingLineAnchor &&
            lineNum <= pendingLineEnd;
          const highlighted = highlightedLine === lineNum;
          return (
            <button
              key={lineNum}
              type="button"
              data-line-number={lineNum}
              data-line-highlighted={highlighted ? "true" : undefined}
              title={`Anchor comment to line ${lineNum}`}
              onClick={() =>
                onAnchorSelect({
                  kind: "text",
                  line_start: lineNum,
                  quote: trimQuote(lines[idx]),
                })
              }
              className={cn(
                "block w-full rounded-sm px-1 text-right tabular-nums transition-colors hover:bg-primary/15 hover:text-primary",
                active && "bg-primary/20 font-semibold text-primary",
                highlighted &&
                  "bg-warning-fill/25 font-semibold text-warning ring-1 ring-warning-fill/50"
              )}
            >
              {lineNum}
            </button>
          );
        })}
      </div>
      <textarea
        ref={textareaRef}
        value={editorText}
        readOnly={effectiveLinkedExternal}
        onChange={(e) => {
          if (effectiveLinkedExternal) return;
          onEditorChange(e.target.value);
        }}
        onSelect={updateTextareaSelection}
        onMouseUp={updateTextareaSelection}
        onKeyUp={updateTextareaSelection}
        onBlur={() => {
          if (blurClearTimerRef.current !== null) {
            window.clearTimeout(blurClearTimerRef.current);
          }
          blurClearTimerRef.current = window.setTimeout(() => {
            blurClearTimerRef.current = null;
            if (!interactingWithBarRef.current) {
              setTextSelAnchor(null);
            }
          }, 160);
        }}
        onContextMenu={(e) => {
          if (isTouchContextMenuEvent(e)) return;
          const el = e.currentTarget;
          const range = selectionToLineRange(editorText, el.selectionStart, el.selectionEnd);
          const hasSelection = el.selectionEnd > el.selectionStart;
          const selectedText = hasSelection
            ? editorText.slice(el.selectionStart, el.selectionEnd)
            : "";
          e.preventDefault();
          setEditorMenu({
            x: e.clientX,
            y: e.clientY,
            selAnchor: hasSelection
              ? {
                  kind: "text",
                  line_start: range.line_start,
                  line_end: range.line_end,
                  quote: range.quote,
                }
              : null,
            cursorLine: range.line_start,
            selectedText,
          });
        }}
        spellCheck={kind === "markdown" || kind === "text" || kind === "latex"}
        wrap={wordWrap ? "soft" : "off"}
        className={cn(
          "min-h-full w-full flex-1 resize-none bg-background p-3 font-mono text-xs leading-[1.6] text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/60",
          !wordWrap && "whitespace-pre overflow-x-auto"
        )}
        style={{ minHeight: `${Math.max(lines.length * 19.2 + 48, 320)}px` }}
        data-testid="file-editor-textarea"
      />
    </div>
  );

  const imageComments = comments.filter((c) => typeof c.anchor?.x_pct === "number");

  const renderModeSwitcher = () => (
    <>
      {kind === "markdown" && selectedPath && (
        <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
          {(["preview", "split", "edit"] as MdViewMode[])
            .filter((m) => (!narrow || m !== "split") && (!effectiveLinkedExternal || m === "preview"))
            .map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMdMode(m)}
              className={cn(
                "rounded px-1.5 py-0.5 text-xs font-medium capitalize transition-colors",
                mdMode === m
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {m}
            </button>
          ))}
        </div>
      )}

      {kind === "html" && selectedPath && (
        <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
          {(["preview", "split", "code"] as HtmlViewMode[])
            .filter((m) => (!narrow || m !== "split") && (!effectiveLinkedExternal || m === "preview"))
            .map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setHtmlMode(m)}
              className={cn(
                "rounded px-1.5 py-0.5 text-xs font-medium capitalize transition-colors",
                htmlMode === m
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {m}
            </button>
          ))}
        </div>
      )}

      {kind === "csv" && selectedPath && (
        <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
          {(["table", "chart", "raw"] as TableViewMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setTableMode(m)}
              className={cn(
                "rounded px-1.5 py-0.5 text-xs font-medium capitalize transition-colors",
                tableMode === m
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {m}
            </button>
          ))}
        </div>
      )}

      {kind === "json" && selectedPath && (
        <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
          {(["visual", "formatted", "raw"] as JsonViewMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setJsonMode(m)}
              className={cn(
                "rounded px-1.5 py-0.5 text-xs font-medium capitalize transition-colors",
                jsonMode === m
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {m}
            </button>
          ))}
        </div>
      )}
    </>
  );

  const renderActiveFileCanvas = (isFullscreen: boolean) => {
    if (isImage) {
      return (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex h-8 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 text-xs">
            <div className="flex items-center gap-2">
              <div className="inline-flex items-center gap-0.5 rounded-md border border-border bg-background/70 p-0.5">
                <button
                  type="button"
                  title="Zoom out"
                  aria-label="Zoom out"
                  onClick={() =>
                    setImageZoom((z) => (z === "fit" ? 75 : Math.max(25, z - 25)))
                  }
                  className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <ZoomOut className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setImageZoom("fit")}
                  className={cn(
                    "rounded px-1.5 py-0.5 text-xs font-medium tabular-nums",
                    imageZoom === "fit"
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  Fit
                </button>
                <button
                  type="button"
                  onClick={() => setImageZoom(100)}
                  className={cn(
                    "rounded px-1.5 py-0.5 text-xs font-medium tabular-nums",
                    imageZoom === 100
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  100%
                </button>
                <button
                  type="button"
                  title="Zoom in"
                  aria-label="Zoom in"
                  onClick={() =>
                    setImageZoom((z) => (z === "fit" ? 125 : Math.min(300, z + 25)))
                  }
                  className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <ZoomIn className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
              <span className="hidden text-muted-foreground sm:inline">Click image to pin a comment</span>
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-md border border-border bg-background/70 p-0.5">
                {(["light", "checker", "dark"] as ImageBackdrop[]).map((bg) => (
                  <button
                    key={bg}
                    type="button"
                    onClick={() => setImageBackdrop(bg)}
                    className={cn(
                      "rounded px-1.5 py-0.5 text-xs capitalize",
                      imageBackdrop === bg
                        ? "bg-muted font-medium text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {bg}
                  </button>
                ))}
              </div>
              <button
                type="button"
                title={showPins ? "Hide comment pins" : "Show comment pins"}
                onClick={() => setShowPins((p) => !p)}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded border border-border px-2 text-xs",
                  showPins
                    ? "bg-primary/10 text-primary"
                    : "bg-background text-muted-foreground hover:bg-muted"
                )}
              >
                {showPins ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                Pins
              </button>
            </div>
          </div>
          <div
            className={cn(
              "ors-scroll flex min-h-0 flex-1 items-center justify-center overflow-auto p-6",
              imageBackdrop === "checker" && "ors-checker",
              imageBackdrop === "dark" && "bg-terminal",
              imageBackdrop === "light" && "bg-white"
            )}
          >
            <div
              onClick={handleImageClick}
              onContextMenu={(e) => {
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                const x_pct =
                  Math.round(((e.clientX - rect.left) / Math.max(rect.width, 1)) * 1000) / 10;
                const y_pct =
                  Math.round(((e.clientY - rect.top) / Math.max(rect.height, 1)) * 1000) / 10;
                setImageMenu({ x: e.clientX, y: e.clientY, x_pct, y_pct });
              }}
              data-testid="image-pin-surface"
              style={
                imageZoom === "fit"
                  ? undefined
                  : { width: `${imageZoom}%`, maxWidth: "none" }
              }
              className={cn(
                "relative cursor-crosshair overflow-hidden rounded-md border border-border/60 shadow-sm",
                imageZoom === "fit"
                  ? "flex max-h-full max-w-full items-center justify-center"
                  : "inline-block max-w-full"
              )}
            >
              <img
                src={rawUrl}
                alt={selectedPath}
                className={cn(
                  "block",
                  imageZoom === "fit"
                    ? "max-h-full w-auto max-w-full object-contain"
                    : "h-auto w-full"
                )}
              />
              {showPins &&
                imageComments.map((c, idx) => {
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
                        "absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-on-status text-xs font-bold text-on-status shadow transition-transform hover:scale-110",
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
              {pendingPin && (
                <div
                  style={{ left: `${pendingPin.x_pct}%`, top: `${pendingPin.y_pct}%` }}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary p-1 shadow"
                >
                  <Pin className="h-3 w-3 text-primary-foreground" aria-hidden="true" />
                </div>
              )}
            </div>
          </div>
        </div>
      );
    }

    if (isPdf) {
      return (
        <AppErrorBoundary
          compact
          title="Could not render PDF viewer"
          resetKeys={[selectedPath]}
        >
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center p-8 text-xs text-muted-foreground">
                Loading PDF viewer…
              </div>
            }
          >
            <PdfDocumentViewer
              rawUrl={rawUrl}
              downloadUrl={downloadUrl}
              title={selectedPath}
              comments={comments}
              pendingAnchor={pendingAnchor}
              activeCommentId={activeCommentId}
              jumpToPage={jumpToPage}
              onAnchorSelect={onAnchorSelect}
              onFocusComment={onFocusComment}
              onCopyText={onCopyText}
            />
          </Suspense>
        </AppErrorBoundary>
      );
    }

    if (isLoadingFile) {
      return (
        <div className="space-y-2.5 p-6" aria-busy="true">
          {Array.from({ length: 12 }).map((_, idx) => (
            <Skeleton
              key={idx}
              className="h-4"
              style={{ width: `${40 + ((idx * 17) % 55)}%` }}
            />
          ))}
        </div>
      );
    }

    if (isZip) {
      return (
        <div className="ors-scroll flex min-h-0 flex-1 flex-col overflow-auto p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-hue-orange/10 text-hue-orange">
                <FileArchive className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-sm font-semibold">{getBaseName(selectedPath)}</h2>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {plural(fileData?.zip_entries?.length ?? 0, "archived file")} · {formatBytes(fileData?.size ?? 0)}
                </p>
              </div>
            </div>
            <a
              href={downloadUrl}
              download
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download ZIP
            </a>
          </div>
          <div className="overflow-hidden rounded-lg border border-border">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-muted/50 text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">File</th>
                  <th className="px-3 py-2 text-right font-medium">Size</th>
                  <th className="px-3 py-2 text-right font-medium">Compressed</th>
                  <th className="px-3 py-2 text-right font-medium">Saved</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border bg-card">
                {(fileData?.zip_entries ?? []).map((entry) => {
                  const ratio =
                    entry.size > 0
                      ? Math.max(0, Math.round((1 - entry.compressed_size / entry.size) * 100))
                      : 0;
                  return (
                    <tr key={entry.name} className="hover:bg-muted/40">
                      <td className="px-3 py-2 font-mono text-xs">{entry.name}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                        {formatBytes(entry.size)}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                        {formatBytes(entry.compressed_size)}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                        {ratio}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    if (isBinary && /\.(mp4|webm|mov|m4v)$/i.test(selectedPath)) {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-background p-6">
          <video controls src={rawUrl} className="max-h-full max-w-full rounded-lg border border-border bg-black" />
          <div className="shrink-0 text-xs text-muted-foreground">
            {getBaseName(selectedPath)} · {formatBytes(fileData?.size ?? 0)}
          </div>
        </div>
      );
    }

    if (isBinary && /\.(wav|mp3|ogg|flac|m4a)$/i.test(selectedPath)) {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-background p-6">
          <audio controls src={rawUrl} className="w-full max-w-md" />
          <div className="text-xs text-muted-foreground">
            {getBaseName(selectedPath)} · {formatBytes(fileData?.size ?? 0)}
          </div>
        </div>
      );
    }

    if (isBinary) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-border bg-muted/50">
            <FileNodeIcon kind={kind} className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-sm font-semibold">{getBaseName(selectedPath)}</h2>
            <p className="text-xs text-muted-foreground tabular-nums">
              {fileData?.mime_hint || "Binary file"} · {formatBytes(fileData?.size ?? 0)}
            </p>
            <p className="max-w-sm text-xs text-muted-foreground">
              Binary files are not decoded in the text editor. Download the file or open it in VS Code.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={downloadUrl}
              download
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download
            </a>
            <a
              href={`vscode://file/${fullFsPath}`}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Open in VS Code
            </a>
          </div>
        </div>
      );
    }

    if (kind === "markdown" && mdMode === "preview") {
      return (
        <div
          ref={previewScrollRef}
          data-testid="md-preview-scroll"
          onScroll={(e) => recordPaneScroll("md-preview", e.currentTarget.scrollTop)}
          className="ors-scroll min-h-0 flex-1 overflow-auto bg-background px-7 py-5 in-data-narrow:px-4 in-data-narrow:py-4"
        >
          <SectionErrorBoundary
            title="Could not render Markdown preview"
            resetKeys={[selectedPath, mdMode]}
          >
            <RichMarkdownViewer
              content={editorText}
              projectSlug={projectSlug}
              filePath={selectedPath}
              onAnchorComment={onAnchorSelect}
              onCopyText={onCopyText}
            />
          </SectionErrorBoundary>
        </div>
      );
    }

    if (kind === "markdown" && mdMode === "split") {
      return (
        <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-border overflow-hidden in-data-narrow:grid-cols-1 in-data-narrow:grid-rows-2 in-data-narrow:divide-x-0 in-data-narrow:divide-y">
          {renderLineNumberedEditor()}
          <div
            ref={previewScrollRef}
            data-testid="md-split-preview-scroll"
            onScroll={(e) => recordPaneScroll("md-split-preview", e.currentTarget.scrollTop)}
            className="ors-scroll min-h-0 overflow-auto bg-background px-6 py-4"
          >
            <SectionErrorBoundary
              title="Could not render Markdown preview"
              resetKeys={[selectedPath, mdMode]}
            >
              <RichMarkdownViewer
                content={editorText}
                projectSlug={projectSlug}
                filePath={selectedPath}
                onAnchorComment={onAnchorSelect}
                onCopyText={onCopyText}
              />
            </SectionErrorBoundary>
          </div>
        </div>
      );
    }

    if (kind === "html" && htmlMode === "preview") {
      return (
        <SectionErrorBoundary
          title="Could not render HTML brief"
          resetKeys={[selectedPath, htmlMode]}
        >
          <HtmlBriefViewer
            html={editorText}
            title={getBaseName(selectedPath)}
            showExpandButton={false}
            minHeightClass={isFullscreen ? "h-full" : undefined}
          />
        </SectionErrorBoundary>
      );
    }

    if (kind === "html" && htmlMode === "split") {
      return (
        <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-border overflow-hidden in-data-narrow:grid-cols-1 in-data-narrow:grid-rows-2 in-data-narrow:divide-x-0 in-data-narrow:divide-y">
          {renderLineNumberedEditor()}
          <SectionErrorBoundary
            title="Could not render HTML brief"
            resetKeys={[selectedPath, htmlMode]}
          >
            <HtmlBriefViewer
              html={editorText}
              title={getBaseName(selectedPath)}
              showExpandButton={false}
              minHeightClass={isFullscreen ? "h-full" : undefined}
            />
          </SectionErrorBoundary>
        </div>
      );
    }

    if (kind === "csv" && tableMode === "chart" && csvData) {
      return (
        <SectionErrorBoundary
          title="Could not render CSV chart"
          resetKeys={[selectedPath, tableMode]}
        >
          <CsvQuickChart headers={csvData.headers} rows={csvData.rows} />
        </SectionErrorBoundary>
      );
    }

    if (kind === "csv" && tableMode === "table" && csvData) {
      return (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-muted/20 px-3 py-1.5 text-xs">
            <div className="relative flex w-60 items-center">
              <Search className="pointer-events-none absolute left-2 h-3 w-3 text-muted-foreground" />
              <input
                value={tableFilter}
                onChange={(e) => setTableFilter(e.target.value)}
                placeholder="Filter rows..."
                className="h-6 w-full rounded border border-input bg-background pl-6 pr-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
            <span className="tabular-nums text-muted-foreground">
              {filteredCsvRows.length} of {csvData.totalRows} rows × {csvData.headers.length} cols
              {csvData.totalRows > 300 ? " (preview capped at 300)" : ""}
            </span>
          </div>
          <div
            ref={csvScrollRef}
            onScroll={(e) => recordPaneScroll("csv-table", e.currentTarget.scrollTop)}
            className="ors-scroll min-h-0 flex-1 overflow-auto"
          >
            <table className="w-full border-collapse text-left font-mono text-xs">
              <thead className="sticky top-0 z-10 bg-muted">
                <tr>
                  <th className="border-b border-r border-border px-2 py-1.5 text-right text-xs font-medium text-muted-foreground">
                    #
                  </th>
                  {csvData.headers.map((h, i) => (
                    <th
                      key={`${h}-${i}`}
                      className="whitespace-nowrap border-b border-r border-border px-2.5 py-1.5 font-semibold text-foreground"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredCsvRows.map((row, ri) => (
                  <tr
                    key={ri}
                    onContextMenu={(e) => {
                      if (isTouchContextMenuEvent(e)) return;
                      e.preventDefault();
                      setCsvRowMenu({
                        x: e.clientX,
                        y: e.clientY,
                        rowNum: ri + 1,
                        rowText: row.join(", "),
                      });
                    }}
                    className="hover:bg-muted/40"
                  >
                    <td className="border-b border-r border-border bg-muted/20 p-0 text-right text-xs tabular-nums text-muted-foreground">
                      <button
                        type="button"
                        title={`Anchor comment to row ${ri + 1}`}
                        onClick={() =>
                          onAnchorSelect({
                            kind: "table",
                            row: ri + 1,
                            quote: trimQuote(row.join(", ")),
                          })
                        }
                        className="block w-full px-2 py-1 text-right hover:bg-primary/15 hover:text-primary"
                      >
                        {ri + 1}
                      </button>
                    </td>
                    {csvData.headers.map((_, ci) => (
                      <td
                        key={ci}
                        className="max-w-[260px] truncate whitespace-nowrap border-b border-r border-border px-2.5 py-1 text-foreground/90 tabular-nums"
                        title={row[ci] ?? ""}
                      >
                        {row[ci] ?? ""}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    if (kind === "json" && jsonMode === "visual") {
      return (
        <SectionErrorBoundary
          title="Could not render JSON visualizer"
          resetKeys={[selectedPath, jsonMode]}
        >
          <JsonQuickVisualizer rawText={editorText} filePath={selectedPath} />
        </SectionErrorBoundary>
      );
    }

    if (kind === "json" && jsonMode === "formatted") {
      return (
        <div
          ref={jsonScrollRef}
          onScroll={(e) => recordPaneScroll("json-formatted", e.currentTarget.scrollTop)}
          className="ors-scroll min-h-0 flex-1 overflow-auto bg-background p-4"
        >
          <pre className="font-mono text-xs leading-[1.6] text-foreground">
            {formattedJson}
          </pre>
        </div>
      );
    }

    return renderLineNumberedEditor();
  };

  // Right-click menu items for editor tabs
  const tabMenuItems: ContextMenuItem[] = [];
  if (tabMenu) {
    const idx = openTabs.indexOf(tabMenu.path);
    const hasRight = idx >= 0 && idx < openTabs.length - 1;
    const hasOthers = openTabs.length > 1;
    tabMenuItems.push(
      {
        id: "tab-close",
        label: "Close",
        onSelect: () => onCloseTab(tabMenu.path),
      },
      {
        id: "tab-close-others",
        label: "Close Others",
        disabled: !hasOthers || !onCloseOtherTabs,
        onSelect: () => onCloseOtherTabs?.(tabMenu.path),
      },
      {
        id: "tab-close-right",
        label: "Close to the Right",
        disabled: !hasRight || !onCloseTabsToRight,
        onSelect: () => onCloseTabsToRight?.(tabMenu.path),
      },
      {
        id: "tab-close-all",
        label: "Close All",
        disabled: openTabs.length === 0 || !onCloseAllTabs,
        danger: true,
        onSelect: () => onCloseAllTabs?.(),
      },
      { type: "separator", id: "tab-sep-1" },
      {
        id: "tab-copy-rel",
        label: "Copy Relative Path",
        icon: <Copy className="h-3.5 w-3.5 text-muted-foreground" />,
        onSelect: () => onCopyText(tabMenu.path, "Relative path"),
      },
      {
        id: "tab-copy-full",
        label: "Copy Full Path",
        icon: <Copy className="h-3.5 w-3.5 text-muted-foreground" />,
        onSelect: () =>
          onCopyText(rootPath ? `${rootPath}/${tabMenu.path}` : tabMenu.path, "Full path"),
      },
      {
        id: "tab-reveal",
        label: "Reveal in Explorer",
        icon: <FolderOpen className="h-3.5 w-3.5 text-muted-foreground" />,
        disabled: !onRevealInExplorer,
        onSelect: () => onRevealInExplorer?.(tabMenu.path),
      }
    );
  }

  // Right-click menu items for Edit / Split textarea
  const editorMenuItems: ContextMenuItem[] = [];
  if (editorMenu) {
    if (editorMenu.selAnchor) {
      const lbl = formatAnchorLabel(editorMenu.selAnchor);
      editorMenuItems.push({
        id: "ed-comment-sel",
        label: lbl ? `Comment on selection (${lbl})` : "Comment on selection",
        icon: <MessageSquarePlus className="h-3.5 w-3.5 text-primary" />,
        onSelect: () => onAnchorSelect(editorMenu.selAnchor!),
      });
    }
    editorMenuItems.push({
      id: "ed-comment-line",
      label: `Comment on line ${editorMenu.cursorLine}`,
      icon: <MessageSquarePlus className="h-3.5 w-3.5 text-muted-foreground" />,
      onSelect: () =>
        onAnchorSelect({
          kind: "text",
          line_start: editorMenu.cursorLine,
          quote: trimQuote(lines[editorMenu.cursorLine - 1]),
        }),
    });
    if (editorMenu.selectedText) {
      editorMenuItems.push({ type: "separator", id: "ed-sep-1" });
      editorMenuItems.push({
        id: "ed-copy-sel",
        label: "Copy",
        icon: <Copy className="h-3.5 w-3.5 text-muted-foreground" />,
        onSelect: () => onCopyText(editorMenu.selectedText, "Selection"),
      });
    }
    editorMenuItems.push(
      { type: "separator", id: "ed-sep-2" },
      {
        id: "ed-wrap",
        label: wordWrap ? "Disable Word Wrap" : "Enable Word Wrap",
        icon: <WrapText className="h-3.5 w-3.5 text-muted-foreground" />,
        onSelect: () => setWordWrap((w) => !w),
      }
    );
    if (onRevealInExplorer && selectedPath) {
      editorMenuItems.push(
        { type: "separator", id: "ed-sep-reveal" },
        {
          id: "ed-reveal",
          label: "Reveal in Explorer",
          icon: <FolderOpen className="h-3.5 w-3.5 text-muted-foreground" />,
          onSelect: () => onRevealInExplorer(selectedPath),
        }
      );
    }
  }

  const imageMenuItems: ContextMenuItem[] = imageMenu
    ? [
        {
          id: "img-pin",
          label: `Pin comment here (${imageMenu.x_pct}%, ${imageMenu.y_pct}%)`,
          icon: <Pin className="h-3.5 w-3.5 text-primary" />,
          onSelect: () =>
            onAnchorSelect({ kind: "pin", x_pct: imageMenu.x_pct, y_pct: imageMenu.y_pct }),
        },
        {
          id: "img-toggle-pins",
          label: showPins ? "Hide Comment Pins" : "Show Comment Pins",
          icon: showPins ? (
            <EyeOff className="h-3.5 w-3.5 text-muted-foreground" />
          ) : (
            <Eye className="h-3.5 w-3.5 text-muted-foreground" />
          ),
          onSelect: () => setShowPins((p) => !p),
        },
        {
          id: "img-reset-zoom",
          label: "Reset Zoom (Fit)",
          onSelect: () => setImageZoom("fit"),
        },
        ...(onRevealInExplorer && selectedPath
          ? [
              { type: "separator" as const, id: "img-sep-reveal" },
              {
                id: "img-reveal",
                label: "Reveal in Explorer",
                icon: <FolderOpen className="h-3.5 w-3.5 text-muted-foreground" />,
                onSelect: () => onRevealInExplorer(selectedPath),
              },
            ]
          : []),
      ]
    : [];

  const csvMenuItems: ContextMenuItem[] = csvRowMenu
    ? [
        {
          id: "csv-comment-row",
          label: `Comment on row ${csvRowMenu.rowNum}`,
          icon: <MessageSquarePlus className="h-3.5 w-3.5 text-primary" />,
          onSelect: () =>
            onAnchorSelect({
              kind: "table",
              row: csvRowMenu.rowNum,
              quote: trimQuote(csvRowMenu.rowText),
            }),
        },
        {
          id: "csv-copy-row",
          label: "Copy row",
          icon: <Copy className="h-3.5 w-3.5 text-muted-foreground" />,
          onSelect: () => onCopyText(csvRowMenu.rowText, `Row ${csvRowMenu.rowNum}`),
        },
        ...(onRevealInExplorer && selectedPath
          ? [
              { type: "separator" as const, id: "csv-sep-reveal" },
              {
                id: "csv-reveal",
                label: "Reveal in Explorer",
                icon: <FolderOpen className="h-3.5 w-3.5 text-muted-foreground" />,
                onSelect: () => onRevealInExplorer(selectedPath),
              },
            ]
          : []),
      ]
    : [];

  const agentMenuItems: ContextMenuItem[] = [
    {
      id: "agent-visual-brief",
      label: "Copy Visual Brief Prompt",
      icon: <Sparkles className="h-3.5 w-3.5 text-primary" />,
      onSelect: () =>
        onCopyText(agentPrompts.explainVisually(projectSlug ?? ""), "Visual Brief prompt"),
    },
    {
      id: "agent-review-comments",
      label: "Copy Review Open Comments Prompt",
      icon: <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />,
      onSelect: () =>
        onCopyText(
          agentPrompts.reviewComments(projectSlug ?? ""),
          "Review Open Comments prompt"
        ),
    },
  ];

  const isSourceVisible =
    isTextEditable &&
    ((kind === "markdown" && mdMode !== "preview") ||
      (kind === "html" && htmlMode !== "preview") ||
      (kind === "csv" && tableMode === "raw") ||
      (kind === "json" && jsonMode === "raw") ||
      (kind !== "markdown" && kind !== "html" && kind !== "csv" && kind !== "json"));

  const moreMenuItems: ContextMenuItem[] = [];
  const pushMoreSeparator = (id: string) => {
    if (moreMenuItems.length > 0 && moreMenuItems[moreMenuItems.length - 1]?.type !== "separator") {
      moreMenuItems.push({ type: "separator", id });
    }
  };
  if (narrow) {
    moreMenuItems.push(...agentMenuItems);
  }
  if (!narrow && onOpenQuickOpen) {
    pushMoreSeparator("more-sep-agent");
    moreMenuItems.push({
      id: "more-quick-open",
      label: "Quick Open File…",
      shortcut: formatShortcut("P"),
      icon: <Search className="h-3.5 w-3.5 text-muted-foreground" />,
      onSelect: () => onOpenQuickOpen(),
    });
  }
  if (isSourceVisible) {
    pushMoreSeparator("more-sep-agent");
    moreMenuItems.push({
      id: "more-word-wrap",
      label: wordWrap ? "Disable Word Wrap" : "Enable Word Wrap",
      icon: <WrapText className="h-3.5 w-3.5 text-muted-foreground" />,
      onSelect: () => setWordWrap((w) => !w),
    });
  }
  if (selectedPath) {
    pushMoreSeparator("more-sep-1");
    moreMenuItems.push(
      {
        id: "more-copy-path",
        label: "Copy Full Path",
        icon: <Copy className="h-3.5 w-3.5 text-muted-foreground" />,
        onSelect: () => onCopyText(fullFsPath, "File path"),
      },
      ...(onRevealInExplorer
        ? [
            {
              id: "more-reveal",
              label: "Reveal in Explorer",
              icon: <FolderOpen className="h-3.5 w-3.5 text-muted-foreground" />,
              onSelect: () => onRevealInExplorer(selectedPath),
            },
          ]
        : []),
      {
        id: "more-download",
        label: "Download File",
        icon: <Download className="h-3.5 w-3.5 text-muted-foreground" />,
        onSelect: () => {
          const a = document.createElement("a");
          a.href = downloadUrl;
          a.download = getBaseName(selectedPath);
          document.body.appendChild(a);
          a.click();
          a.remove();
        },
      },
      {
        id: "more-vscode",
        label: "Open in VS Code",
        icon: <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />,
        onSelect: () => {
          window.open(`vscode://file/${fullFsPath}`, "_self");
        },
      }
    );
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      {/* Single Compressed 36px Workbench Bar (Tabs + File Controls + Agent Menu) */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-border bg-muted/35">
        {/* Left: Explorer toggle + horizontally scrollable open tabs */}
        <div className="flex h-full min-w-0 flex-1 items-center overflow-hidden">
          {!narrow && onToggleSidebar && (
            <button
              type="button"
              title={sidebarOpen ? "Collapse explorer" : "Expand explorer"}
              aria-label={sidebarOpen ? "Collapse explorer" : "Expand explorer"}
              onClick={onToggleSidebar}
              className={cn(
                "flex h-full w-8 shrink-0 items-center justify-center border-r border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                sidebarOpen && "text-foreground"
              )}
            >
              <PanelLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          {onToggleGraphMode && (
            <button
              type="button"
              data-testid="files-graph-toggle"
              aria-pressed={graphMode}
              title={graphMode ? "Back to file editor" : "Open project knowledge graph"}
              onClick={onToggleGraphMode}
              className={cn(
                "flex h-full shrink-0 items-center gap-1 border-r border-border px-2.5 text-xs font-medium transition-colors",
                graphMode
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              <Network className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Graph</span>
            </button>
          )}

          <div
            className={cn(
              "ors-scroll flex h-full min-w-0 flex-1 items-center overflow-x-auto",
              openTabs.length < 2 && "in-data-narrow:hidden"
            )}
          >
            {openTabs.length === 0 ? (
              <div className="whitespace-nowrap px-3 text-xs text-muted-foreground">
                No files open
              </div>
            ) : (
              openTabs.map((tabPath) => {
                const active = !graphMode && tabPath === selectedPath;
                const tabDirty = dirtyPaths.has(tabPath);
                return (
                  <div
                    key={tabPath}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        onCloseTab(tabPath);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setTabMenu({ x: e.clientX, y: e.clientY, path: tabPath });
                    }}
                    className={cn(
                      "group relative flex h-full shrink-0 items-center gap-1.5 border-r border-border px-2.5 text-xs transition-colors",
                      active
                        ? "bg-background font-medium text-foreground"
                        : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                    )}
                  >
                    {active && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute top-0 right-0 left-0 h-[2px] bg-primary"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => onSelectTab(tabPath)}
                      title={tabPath}
                      className="flex items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <FileNodeIcon kind={classifyFile(tabPath)} />
                      <span className="max-w-[150px] truncate">{getBaseName(tabPath)}</span>
                    </button>
                    {tabDirty && (
                      <span
                        title="Unsaved changes"
                        className="h-1.5 w-1.5 rounded-full bg-warning-fill"
                        aria-label="Unsaved changes"
                      />
                    )}
                    <button
                      type="button"
                      aria-label={`Close ${getBaseName(tabPath)}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseTab(tabPath);
                      }}
                      className="ml-0.5 rounded p-0.5 opacity-60 transition-opacity hover:bg-muted hover:opacity-100"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Compact primary file controls + overflow menu */}
        <div className="flex h-full shrink-0 items-center gap-1 border-l border-border bg-card/60 px-1.5">
          {effectiveLinkedExternal && (
            <Tag
              data-testid="linked-external-badge"
              className="border-primary/30 bg-primary/10 text-primary"
              title="Read-only external artifact linked via studio__link_workspace_artifact"
            >
              Linked external
            </Tag>
          )}
          {!graphMode && renderModeSwitcher()}

          {!graphMode && canEditFile && isDirty && (
            <button
              type="button"
              title="Discard unsaved changes"
              aria-label="Discard unsaved changes"
              onClick={async () => {
                const ok = await askToConfirm({
                  title: "Discard unsaved changes?",
                  body: `Your edits to ${getBaseName(selectedPath)} will be lost.`,
                  confirmLabel: "Discard",
                  danger: true,
                });
                if (ok) onDiscard();
              }}
              className="inline-flex h-6 items-center gap-1 rounded border border-border px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
            </button>
          )}

          {!graphMode && canEditFile && (
            <Button
              size="sm"
              className={cn("h-6 gap-1 px-2 text-xs", !isDirty && "hidden sm:inline-flex")}
              disabled={!isDirty || saving}
              onClick={onSave}
            >
              <Save className="h-3 w-3" aria-hidden="true" />
              {saving ? "Saving..." : isDirty ? "Save*" : "Save"}
            </Button>
          )}

          {selectedPath && (
            <button
              type="button"
              title="Expand file preview fullscreen"
              aria-label="Expand file preview fullscreen"
              onClick={() => setFullscreenOpen(true)}
              className="rounded border border-border p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
            </button>
          )}

          {!narrow && (
            <button
              type="button"
              data-testid="workbench-agent-menu-btn"
              title="Agent prompts for this workspace"
              aria-label="Agent prompts"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setAgentMenuPos({ x: rect.left, y: rect.bottom + 4 });
              }}
              className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded border border-border bg-background px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Sparkles className="h-3 w-3 text-primary" aria-hidden="true" />
              <ChevronDown className="h-2.5 w-2.5" aria-hidden="true" />
            </button>
          )}

          {moreMenuItems.length > 0 && (
            <button
              type="button"
              data-testid="workbench-more-menu-btn"
              title="More file actions"
              aria-label="More file actions"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setMoreMenuPos({ x: rect.right, y: rect.bottom + 4 });
              }}
              className="inline-flex h-6 shrink-0 items-center justify-center rounded border border-border bg-background px-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            title={commentsOpen ? "Hide comments rail" : "Show comments rail"}
            aria-label={commentsOpen ? "Hide comments rail" : "Show comments rail"}
            onClick={onToggleComments}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded border border-border px-1.5 text-xs transition-colors in-data-narrow:hidden",
              commentsOpen
                ? "bg-primary/10 text-primary"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <MessageSquare className="h-3 w-3" aria-hidden="true" />
            <span className="tabular-nums">{comments.length}</span>
          </button>
        </div>
      </div>

      {/* Main Viewer / Editor Canvas */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {graphMode && graphContent ? (
          graphContent
        ) : !selectedPath ? (
          <div
            onDragOver={(e) => {
              if (!onUploadFiles) return;
              e.preventDefault();
              if (!emptyDragOver) setEmptyDragOver(true);
            }}
            onDragLeave={() => setEmptyDragOver(false)}
            onDrop={(e) => {
              if (!onUploadFiles) return;
              e.preventDefault();
              setEmptyDragOver(false);
              if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                void onUploadFiles(e.dataTransfer.files, activeFolder);
              }
            }}
            className={cn(
              "flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground transition-colors",
              emptyDragOver && "bg-primary/5 ring-2 ring-inset ring-primary/40"
            )}
          >
            <p className="font-medium text-foreground">
              {activeFolder ? `Folder selected: ${activeFolder}/` : "No file selected"}
            </p>
            <p className="max-w-sm text-xs">
              Pick a file from the folder tree, create a new note, or upload/drop files directly into a folder.
            </p>
            {onUploadFiles && (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <span className="rounded-md border border-border bg-muted/40 px-2.5 py-1 text-xs">
                  Uploading into:{" "}
                  <code className="font-mono font-medium text-foreground">
                    {activeFolder ? `${activeFolder}/` : "/"}
                  </code>
                </span>
                <input
                  ref={emptyUploadRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length > 0) {
                      void onUploadFiles(e.target.files, activeFolder);
                    }
                    e.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  onClick={() => emptyUploadRef.current?.click()}
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  Upload Files
                </Button>
              </div>
            )}
          </div>
        ) : fullscreenOpen ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-muted-foreground">
            <p className="font-medium text-foreground">
              Viewing {getBaseName(selectedPath)} in fullscreen
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setFullscreenOpen(false)}
            >
              Return to Workbench
            </Button>
          </div>
        ) : (
          renderActiveFileCanvas(false)
        )}
      </div>

      <FullscreenModal
        open={fullscreenOpen && Boolean(selectedPath)}
        title={selectedPath || "File Preview"}
        onClose={() => setFullscreenOpen(false)}
        headerExtra={
          <>
            {renderModeSwitcher()}
            {canEditFile && isDirty && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                onClick={async () => {
                  const ok = await askToConfirm({
                    title: "Discard unsaved changes?",
                    body: `Your edits to ${getBaseName(selectedPath)} will be lost.`,
                    confirmLabel: "Discard",
                    danger: true,
                  });
                  if (ok) onDiscard();
                }}
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Discard
              </Button>
            )}
            {canEditFile && (
              <Button
                type="button"
                size="sm"
                className="h-7 gap-1 px-2.5 text-xs"
                disabled={!isDirty || saving}
                onClick={onSave}
              >
                <Save className="h-3 w-3" aria-hidden="true" />
                {saving ? "Saving..." : isDirty ? "Save*" : "Save"}
              </Button>
            )}
          </>
        }
      >
        {selectedPath && (
          <SectionErrorBoundary
            title="Could not render fullscreen preview"
            resetKeys={[selectedPath, fullscreenOpen]}
          >
            {renderActiveFileCanvas(true)}
          </SectionErrorBoundary>
        )}
      </FullscreenModal>

      {/* Slim Bottom Status Bar (with relocated clickable breadcrumb & selection-comment button) */}
      <footer className="flex min-h-[26px] shrink-0 items-center justify-between gap-3 border-t border-border bg-muted/35 px-3 text-xs text-muted-foreground">
        <div className="flex shrink-0 items-center gap-x-2.5">
          <span className="whitespace-nowrap font-medium text-foreground/85">
            {fileKindLabel(kind)}
          </span>
          {fileData && (
            <span className="whitespace-nowrap tabular-nums">{formatBytes(fileData.size)}</span>
          )}
          {isTextEditable && (
            <span className="hidden whitespace-nowrap tabular-nums sm:inline">
              {lines.length} ln · {wordCount} words
            </span>
          )}
          {fileData?.truncated && (
            <Tag className="whitespace-nowrap text-warning">Truncated</Tag>
          )}
          {!effectiveLinkedExternal && isSymlink && (
            <Tag className="whitespace-nowrap">symlink</Tag>
          )}
        </div>

        {/* Relocated file breadcrumb (click to copy relative path) */}
        {breadcrumbs.length > 0 && (
          <button
            type="button"
            title={`${fullFsPath} — click to copy relative path`}
            onClick={() => onCopyText(selectedPath, "Relative path")}
            className="hidden min-w-0 flex-1 items-center justify-center gap-0.5 overflow-hidden font-mono text-[11px] text-muted-foreground hover:text-foreground md:flex"
          >
            {breadcrumbs.map((seg, i) => (
              <span key={`${seg}-${i}`} className="flex min-w-0 items-center gap-0.5">
                {i > 0 && (
                  <ChevronRight className="h-2.5 w-2.5 shrink-0 opacity-60" aria-hidden="true" />
                )}
                <span
                  className={cn(
                    "truncate",
                    i === breadcrumbs.length - 1 && "font-medium text-foreground/90"
                  )}
                >
                  {seg}
                </span>
              </span>
            ))}
          </button>
        )}

        <div className="flex shrink-0 items-center gap-2.5">
          {textSelAnchor && (
            <button
              type="button"
              onClick={() => {
                onAnchorSelect(textSelAnchor);
                setTextSelAnchor(null);
              }}
              className="inline-flex h-5 items-center gap-1 rounded bg-primary/12 px-1.5 text-[11px] font-medium text-primary hover:bg-primary/20"
            >
              <MessageSquarePlus className="h-2.5 w-2.5" aria-hidden="true" />
              Comment ({formatAnchorLabel(textSelAnchor)})
            </button>
          )}
          {typingLockActive && (
            <span className="inline-flex items-center gap-1 font-medium text-warning">
              <Lock className="h-3 w-3" aria-hidden="true" />
              8s lock
            </span>
          )}
          {effectiveLinkedExternal ? (
            <span
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-medium text-primary"
              title="Read-only external artifact linked via studio__link_workspace_artifact"
            >
              <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
              Read-only external link
            </span>
          ) : (
            canEditFile && (
              <span className="inline-flex items-center gap-1">
                {isDirty ? (
                  <span className="font-medium text-warning">Unsaved</span>
                ) : (
                  <>
                    <Check className="h-3 w-3 text-success" aria-hidden="true" />
                    Saved
                  </>
                )}
              </span>
            )
          )}
        </div>
      </footer>

      {/* Touch / mobile selection comment bar for raw textarea & code editing */}
      {textSelAnchor && (narrow || isMobileSelectionLayout()) && (
        <SelectionCommentBar
          dockBottom
          anchorLabel={formatAnchorLabel(textSelAnchor)}
          quote={textSelAnchor.kind === "text" ? textSelAnchor.quote : undefined}
          onInteractStart={() => {
            interactingWithBarRef.current = true;
            if (barInteractTimerRef.current !== null) {
              window.clearTimeout(barInteractTimerRef.current);
            }
            barInteractTimerRef.current = window.setTimeout(() => {
              interactingWithBarRef.current = false;
              barInteractTimerRef.current = null;
            }, 450);
          }}
          onComment={() => {
            interactingWithBarRef.current = false;
            onAnchorSelect(textSelAnchor);
            setTextSelAnchor(null);
          }}
          onDismiss={() => {
            interactingWithBarRef.current = false;
            setTextSelAnchor(null);
          }}
        />
      )}

      {/* Shared Right-Click Context Menus */}
      <ContextMenu
        open={Boolean(tabMenu)}
        x={tabMenu?.x ?? 0}
        y={tabMenu?.y ?? 0}
        ariaLabel={tabMenu ? `Tab actions for ${getBaseName(tabMenu.path)}` : "Tab actions"}
        items={tabMenuItems}
        onClose={() => setTabMenu(null)}
      />
      <ContextMenu
        open={Boolean(editorMenu)}
        x={editorMenu?.x ?? 0}
        y={editorMenu?.y ?? 0}
        ariaLabel="Editor actions"
        items={editorMenuItems}
        onClose={() => setEditorMenu(null)}
      />
      <ContextMenu
        open={Boolean(imageMenu)}
        x={imageMenu?.x ?? 0}
        y={imageMenu?.y ?? 0}
        ariaLabel="Image actions"
        items={imageMenuItems}
        onClose={() => setImageMenu(null)}
      />
      <ContextMenu
        open={Boolean(csvRowMenu)}
        x={csvRowMenu?.x ?? 0}
        y={csvRowMenu?.y ?? 0}
        ariaLabel="Table row actions"
        items={csvMenuItems}
        onClose={() => setCsvRowMenu(null)}
      />
      <ContextMenu
        open={Boolean(agentMenuPos)}
        x={agentMenuPos?.x ?? 0}
        y={agentMenuPos?.y ?? 0}
        ariaLabel="Agent workspace prompts"
        items={agentMenuItems}
        onClose={() => setAgentMenuPos(null)}
      />
      <ContextMenu
        open={Boolean(moreMenuPos)}
        x={moreMenuPos?.x ?? 0}
        y={moreMenuPos?.y ?? 0}
        ariaLabel="More file actions"
        items={moreMenuItems}
        onClose={() => setMoreMenuPos(null)}
      />
    </section>
  );
}

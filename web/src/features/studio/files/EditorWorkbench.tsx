import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  Check,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileArchive,
  Lock,
  Maximize2,
  MessageSquare,
  Pin,
  RotateCcw,
  Save,
  Search,
  Upload,
  WrapText,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Tag } from "@/components/ui/status";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { FullscreenModal } from "@/components/ui/FullscreenModal";
import { Skeleton } from "@/components/ui/skeleton";
import { plural } from "@/lib/labels";
import { isPrimaryModEvent } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { formatBytes, type CommentItem } from "../studioApi";
import { FileNodeIcon } from "./FileIcon";
import { CsvQuickChart, hasVisualJsonShape, JsonQuickVisualizer } from "./DataQuickVisualizer";
import { HtmlBriefViewer } from "./HtmlBriefViewer";
import { RichMarkdownViewer } from "./RichMarkdownViewer";
import {
  classifyFile,
  fileKindLabel,
  getBaseName,
  getExt,
  parseCsv,
} from "./fileTreeUtils";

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
  fileData?: FileDetailResponse;
  isLoadingFile: boolean;
  editorText: string;
  dirtyPaths: Set<string>;
  saving: boolean;
  typingLockActive: boolean;
  comments: CommentItem[];
  pendingPin: { x_pct: number; y_pct: number } | null;
  pendingLineAnchor: number | null;
  highlightedLine?: number | null;
  activeCommentId: string | null;
  commentsOpen: boolean;
  rawUrl: string;
  downloadUrl: string;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onEditorChange: (value: string) => void;
  onSave: () => void;
  onDiscard: () => void;
  onImagePinClick: (pin: { x_pct: number; y_pct: number }) => void;
  onLineAnchorClick: (line: number) => void;
  onFocusComment: (commentId: string) => void;
  onCopyText: (text: string, label: string) => void;
  onToggleComments: () => void;
  onUploadFiles?: (files: FileList, dirPath: string) => Promise<void>;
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
  fileData,
  isLoadingFile,
  editorText,
  dirtyPaths,
  saving,
  typingLockActive,
  comments,
  pendingPin,
  pendingLineAnchor,
  highlightedLine = null,
  activeCommentId,
  commentsOpen,
  rawUrl,
  downloadUrl,
  onSelectTab,
  onCloseTab,
  onEditorChange,
  onSave,
  onDiscard,
  onImagePinClick,
  onLineAnchorClick,
  onFocusComment,
  onCopyText,
  onToggleComments,
  onUploadFiles,
}: EditorWorkbenchProps) {
  const [emptyDragOver, setEmptyDragOver] = useState(false);
  const emptyUploadRef = useRef<HTMLInputElement | null>(null);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [mdMode, setMdMode] = useState<MdViewMode>("preview");
  const [htmlMode, setHtmlMode] = useState<HtmlViewMode>("preview");
  const [tableMode, setTableMode] = useState<TableViewMode>("table");
  const [jsonMode, setJsonMode] = useState<JsonViewMode>("formatted");
  const [jsonAutoKey, setJsonAutoKey] = useState<string>("");
  const [wordWrap, setWordWrap] = useState(true);
  const [tableFilter, setTableFilter] = useState("");
  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const appliedHighlightModeKeyRef = useRef<string>("");
  const appliedHighlightScrollKeyRef = useRef<string>("");
  const [imageZoom, setImageZoom] = useState<number | "fit">("fit");
  const [imageBackdrop, setImageBackdrop] = useState<ImageBackdrop>("light");
  const [showPins, setShowPins] = useState(true);

  const ext = getExt(selectedPath);
  const kind = classifyFile(selectedPath, ext);
  const isImage = kind === "image";
  const isPdf = kind === "pdf";
  const isZip = kind === "zip";
  const isBinary = Boolean(fileData?.is_binary) || kind === "binary";
  const isDirty = dirtyPaths.has(selectedPath);
  const isTextEditable = !isImage && !isPdf && !isZip && !isBinary && Boolean(selectedPath);

  useEffect(() => {
    setTableFilter("");
    setImageZoom("fit");
    if (kind === "json" && editorText && jsonAutoKey !== selectedPath) {
      setJsonMode(hasVisualJsonShape(editorText, selectedPath) ? "visual" : "formatted");
      setJsonAutoKey(selectedPath);
    }
  }, [selectedPath, kind, editorText, jsonAutoKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isPrimaryModEvent(e) && e.key.toLowerCase() === "s") {
        if (isTextEditable && selectedPath) {
          e.preventDefault();
          onSave();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isTextEditable, selectedPath, onSave]);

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
    const x_pct = Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10;
    const y_pct = Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10;
    onImagePinClick({ x_pct, y_pct });
  };

  const breadcrumbs = selectedPath ? selectedPath.split("/") : [];
  const fullFsPath = rootPath && selectedPath ? `${rootPath}/${selectedPath}` : selectedPath;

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
      setMdMode("split");
    } else if (kind === "json" && jsonMode !== "raw") {
      setJsonMode("raw");
    } else if (kind === "csv" && tableMode !== "raw") {
      setTableMode("raw");
    } else if (kind === "html" && htmlMode === "preview") {
      setHtmlMode("split");
    }
  }, [highlightedLine, selectedPath, editorText, kind, mdMode, jsonMode, tableMode, htmlMode]);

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

  const renderLineNumberedEditor = (extraClass?: string) => (
    <div
      ref={editorContainerRef}
      className={cn("ors-scroll flex min-h-0 flex-1 overflow-auto bg-background", extraClass)}
    >
      <div
        aria-label="Line numbers"
        className="sticky left-0 shrink-0 select-none border-r border-border bg-muted/30 py-3 pl-2 pr-2.5 text-right font-mono text-xs leading-[1.6] text-muted-foreground"
      >
        {lines.map((_, idx) => {
          const lineNum = idx + 1;
          const active = pendingLineAnchor === lineNum;
          const highlighted = highlightedLine === lineNum;
          return (
            <button
              key={lineNum}
              type="button"
              data-line-number={lineNum}
              data-line-highlighted={highlighted ? "true" : undefined}
              title={`Anchor comment to line ${lineNum}`}
              onClick={() => onLineAnchorClick(lineNum)}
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
        value={editorText}
        onChange={(e) => onEditorChange(e.target.value)}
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
          {(["preview", "split", "edit"] as MdViewMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMdMode(m)}
              className={cn(
                "rounded px-2 py-0.5 text-xs font-medium capitalize transition-colors",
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
          {(["preview", "split", "code"] as HtmlViewMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setHtmlMode(m)}
              className={cn(
                "rounded px-2 py-0.5 text-xs font-medium capitalize transition-colors",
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
                "rounded px-2 py-0.5 text-xs font-medium capitalize transition-colors",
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
                "rounded px-2 py-0.5 text-xs font-medium capitalize transition-colors",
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
              <span className="text-muted-foreground">Click image to pin a comment</span>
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
                  showPins ? "bg-primary/10 text-primary" : "bg-background text-muted-foreground hover:bg-muted"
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
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-border bg-muted/25 px-3 py-1.5 text-xs">
            <span className="text-muted-foreground">PDF Document Preview</span>
            <div className="flex items-center gap-2">
              <a
                href={rawUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                <ExternalLink className="h-3 w-3" /> Open in Tab
              </a>
              <a
                href={downloadUrl}
                download
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                <Download className="h-3 w-3" /> Download PDF
              </a>
            </div>
          </div>
          <iframe
            title={selectedPath}
            src={rawUrl}
            className="min-h-0 w-full flex-1 border-0 bg-muted/20"
          />
        </div>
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
        <div className="ors-scroll min-h-0 flex-1 overflow-auto bg-background px-8 py-7 in-data-narrow:px-4 in-data-narrow:py-5">
          <RichMarkdownViewer
            content={editorText}
            projectSlug={projectSlug}
            filePath={selectedPath}
          />
        </div>
      );
    }

    if (kind === "markdown" && mdMode === "split") {
      return (
        <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-border overflow-hidden in-data-narrow:grid-cols-1 in-data-narrow:grid-rows-2 in-data-narrow:divide-x-0 in-data-narrow:divide-y">
          {renderLineNumberedEditor()}
          <div className="ors-scroll min-h-0 overflow-auto bg-background px-6 py-5">
            <RichMarkdownViewer
              content={editorText}
              projectSlug={projectSlug}
              filePath={selectedPath}
            />
          </div>
        </div>
      );
    }

    if (kind === "html" && htmlMode === "preview") {
      return (
        <HtmlBriefViewer
          html={editorText}
          title={getBaseName(selectedPath)}
          showExpandButton={!isFullscreen}
        />
      );
    }

    if (kind === "html" && htmlMode === "split") {
      return (
        <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-border overflow-hidden in-data-narrow:grid-cols-1 in-data-narrow:grid-rows-2 in-data-narrow:divide-x-0 in-data-narrow:divide-y">
          {renderLineNumberedEditor()}
          <HtmlBriefViewer
            html={editorText}
            title={getBaseName(selectedPath)}
            showExpandButton={!isFullscreen}
          />
        </div>
      );
    }

    if (kind === "csv" && tableMode === "chart" && csvData) {
      return <CsvQuickChart headers={csvData.headers} rows={csvData.rows} />;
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
          <div className="ors-scroll min-h-0 flex-1 overflow-auto">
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
                  <tr key={ri} className="hover:bg-muted/40">
                    <td className="border-b border-r border-border bg-muted/20 px-2 py-1 text-right text-xs tabular-nums text-muted-foreground">
                      {ri + 1}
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
      return <JsonQuickVisualizer rawText={editorText} filePath={selectedPath} />;
    }

    if (kind === "json" && jsonMode === "formatted") {
      return (
        <div className="ors-scroll min-h-0 flex-1 overflow-auto bg-background p-4">
          <pre className="font-mono text-xs leading-[1.6] text-foreground">
            {formattedJson}
          </pre>
        </div>
      );
    }

    return renderLineNumberedEditor();
  };

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      {/* Open Tabs Strip */}
      <div
        className={cn(
          "ors-scroll flex h-9 shrink-0 items-center overflow-x-auto border-b border-border bg-muted/35",
          openTabs.length < 2 && "in-data-narrow:hidden"
        )}
      >
        {openTabs.length === 0 ? (
          <div className="px-3 text-xs text-muted-foreground">No files open</div>
        ) : (
          openTabs.map((tabPath) => {
            const active = tabPath === selectedPath;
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
                className={cn(
                  "group relative flex h-full shrink-0 items-center gap-1.5 border-r border-border px-3 text-xs transition-colors",
                  active
                    ? "bg-background font-medium text-foreground"
                    : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                )}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 left-0 right-0 h-[2px] bg-primary"
                  />
                )}
                <button
                  type="button"
                  onClick={() => onSelectTab(tabPath)}
                  title={tabPath}
                  className="flex items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <FileNodeIcon kind={classifyFile(tabPath)} />
                  <span className="max-w-[160px] truncate">{getBaseName(tabPath)}</span>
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

      {/* Breadcrumb & Mode Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/50 px-3 in-data-narrow:overflow-x-auto">
        <div className="flex min-w-0 items-center gap-1 overflow-hidden text-xs in-data-narrow:hidden">
          {breadcrumbs.length === 0 ? (
            <span className="text-muted-foreground">Select a file from the explorer</span>
          ) : (
            breadcrumbs.map((seg, i) => (
              <span key={`${seg}-${i}`} className="flex min-w-0 items-center gap-1">
                {i > 0 && (
                  <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                )}
                <span
                  className={cn(
                    "truncate",
                    i === breadcrumbs.length - 1
                      ? "font-mono font-medium text-foreground"
                      : "text-muted-foreground"
                  )}
                >
                  {seg}
                </span>
              </span>
            ))
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {renderModeSwitcher()}

          {isTextEditable &&
            ((kind === "markdown" && mdMode !== "preview") ||
              (kind === "html" && htmlMode !== "preview") ||
              (kind === "csv" && tableMode === "raw") ||
              (kind === "json" && jsonMode === "raw") ||
              (kind !== "markdown" && kind !== "html" && kind !== "csv" && kind !== "json")) && (
              <button
                type="button"
                title={wordWrap ? "Disable word wrap" : "Enable word wrap"}
                aria-label="Toggle word wrap"
                onClick={() => setWordWrap((w) => !w)}
                className={cn(
                  "rounded border border-border p-1 transition-colors",
                  wordWrap ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"
                )}
              >
                <WrapText className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}

          {selectedPath && (
            <>
              <button
                type="button"
                title="Copy full file path"
                aria-label="Copy full file path"
                onClick={() => onCopyText(fullFsPath, "File path")}
                className="rounded border border-border p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <a
                href={downloadUrl}
                download
                title="Download file"
                aria-label="Download file"
                className="inline-flex rounded border border-border p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
              <a
                href={`vscode://file/${fullFsPath}`}
                title="Open in VS Code"
                aria-label="Open in VS Code"
                className="inline-flex rounded border border-border p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </>
          )}

          {isTextEditable && isDirty && (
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
              className="inline-flex h-6 items-center gap-1 rounded border border-border px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Discard
            </button>
          )}

          {isTextEditable && (
            <Button
              size="sm"
              className="h-6 gap-1 px-2.5 text-xs"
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
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            title={commentsOpen ? "Hide comments rail" : "Show comments rail"}
            aria-label={commentsOpen ? "Hide comments rail" : "Show comments rail"}
            onClick={onToggleComments}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded border border-border px-2 text-xs transition-colors in-data-narrow:hidden",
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
        {!selectedPath ? (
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
            <p className="font-medium text-foreground">Viewing {getBaseName(selectedPath)} in fullscreen</p>
            <Button type="button" size="sm" variant="outline" onClick={() => setFullscreenOpen(false)}>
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
            {isTextEditable && isDirty && (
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
            {isTextEditable && (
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
        {selectedPath && renderActiveFileCanvas(true)}
      </FullscreenModal>

      {/* Slim Bottom Status Bar */}
      <footer className="flex min-h-[26px] shrink-0 items-center justify-between gap-3 border-t border-border bg-muted/35 px-3 text-xs text-muted-foreground">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3">
          <span className="whitespace-nowrap font-medium text-foreground/85">{fileKindLabel(kind)}</span>
          {fileData && (
            <span className="whitespace-nowrap tabular-nums">{formatBytes(fileData.size)}</span>
          )}
          {isTextEditable && (
            <span className="whitespace-nowrap tabular-nums">
              {lines.length} ln · {wordCount} words
            </span>
          )}
          {fileData?.truncated && (
            <Tag className="text-warning">
              Truncated preview
            </Tag>
          )}
          {isSymlink && (
            <Tag>
              symlink
            </Tag>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {typingLockActive && (
            <span className="inline-flex items-center gap-1 font-medium text-warning">
              <Lock className="h-3 w-3" aria-hidden="true" />
              8s lock active
            </span>
          )}
          {isTextEditable && (
            <span className="inline-flex items-center gap-1">
              {isDirty ? (
                <span className="font-medium text-warning">
                  Unsaved
                </span>
              ) : (
                <>
                  <Check className="h-3 w-3 text-success" aria-hidden="true" />
                  Saved
                </>
              )}
            </span>
          )}
        </div>
      </footer>
    </section>
  );
}

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowUpDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  FolderInput,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { plural } from "@/lib/labels";
import { moveFocus } from "@/lib/moveFocus";
import { useDialog } from "@/lib/useDialog";
import { cn } from "@/lib/utils";
import { formatBytes } from "../studioApi";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/ContextMenu";
import { FileNodeIcon, FolderNodeIcon } from "./FileIcon";
import {
  flattenVisibleNodes,
  getBaseName,
  getParentDir,
  type SortMode,
  type TreeNode,
} from "./fileTreeUtils";

interface InlineDraft {
  mode: "new-file" | "new-folder" | "rename";
  parentPath: string;
  targetPath?: string;
  initialValue: string;
}

interface ContextMenuState {
  x: number;
  y: number;
  node: TreeNode;
  byKeyboard: boolean;
}

interface FileTreeSidebarProps {
  width: number | string;
  rootPath: string;
  nodes: TreeNode[];
  allFolderPaths: string[];
  visibleFileCount: number;
  hiddenCount: number;
  isLoading: boolean;
  selectedPath: string;
  activeFolder: string;
  showHidden: boolean;
  sortMode: SortMode;
  searchQuery: string;
  artifactFilter: "all" | "briefs" | "figures";
  briefCount: number;
  figureCount: number;
  expanded: Set<string>;
  onSelectFolder: (path: string) => void;
  onSearchChange: (q: string) => void;
  onArtifactFilterChange: (f: "all" | "briefs" | "figures") => void;
  onToggleHidden: () => void;
  onSortModeChange: (m: SortMode) => void;
  onToggleFolder: (path: string) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onSelectFile: (path: string) => void;
  onRefresh: () => void;
  onCreateFile: (relPath: string) => Promise<void>;
  onCreateFolder: (relPath: string) => Promise<void>;
  onMovePath: (fromPath: string, toPath: string) => Promise<void>;
  onDeletePath: (relPath: string, isFolder: boolean) => Promise<void>;
  onUploadFiles: (files: FileList, dirPath: string) => Promise<void>;
  onCopyText: (text: string, label: string) => void;
  downloadUrlFor: (relPath: string) => string;
}

const SORT_LABELS: Record<SortMode, string> = {
  name: "Name",
  modified: "Modified",
  size: "Size",
};

export function FileTreeSidebar({
  width,
  rootPath,
  nodes,
  allFolderPaths,
  visibleFileCount,
  hiddenCount,
  isLoading,
  selectedPath,
  activeFolder,
  showHidden,
  sortMode,
  searchQuery,
  artifactFilter,
  briefCount,
  figureCount,
  expanded,
  onSelectFolder,
  onSearchChange,
  onArtifactFilterChange,
  onToggleHidden,
  onSortModeChange,
  onToggleFolder,
  onExpandAll,
  onCollapseAll,
  onSelectFile,
  onRefresh,
  onCreateFile,
  onCreateFolder,
  onMovePath,
  onDeletePath,
  onUploadFiles,
  onCopyText,
  downloadUrlFor,
}: FileTreeSidebarProps) {
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTargetDir, setUploadTargetDir] = useState("");
  const [draft, setDraft] = useState<InlineDraft | null>(null);
  const [draftValue, setDraftValue] = useState("");
  const [draftBusy, setDraftBusy] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TreeNode | null>(null);
  const [moveModalNode, setMoveModalNode] = useState<TreeNode | null>(null);
  const moveDialogRef = useDialog({
    open: Boolean(moveModalNode),
    onClose: () => setMoveModalNode(null),
  });
  const [moveDestDir, setMoveDestDir] = useState("");
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [emptyMenu, setEmptyMenu] = useState<{ x: number; y: number } | null>(null);
  const [focusedPath, setFocusedPath] = useState<string>("");
  const contextMenuRef = useDialog({
    open: Boolean(contextMenu),
    onClose: () => setContextMenu(null),
    modal: false,
  });
  const sortMenuRef = useDialog({
    open: sortMenuOpen,
    onClose: () => setSortMenuOpen(false),
    modal: false,
  });

  const flatNodes = useMemo(
    () => flattenVisibleNodes(nodes, expanded),
    [nodes, expanded]
  );

  // The whole tree is one Tab stop; the arrow keys move between rows.
  const tabStop =
    [focusedPath, selectedPath].find((path) => flatNodes.some((n) => n.path === path)) ??
    flatNodes[0]?.path;

  // Renaming and deleting replace the row for a moment. Go back to it afterwards.
  const treeRef = useRef<HTMLDivElement | null>(null);
  const wasEditingRef = useRef(false);
  const isEditing = Boolean(draft || deleteTarget);
  useEffect(() => {
    if (!isEditing && wasEditingRef.current && document.activeElement === document.body) {
      treeRef.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus();
    }
    wasEditingRef.current = isEditing;
  }, [isEditing]);

  useEffect(() => {
    if (!contextMenu && !sortMenuOpen) return;
    const onGlobalClick = () => {
      setContextMenu(null);
      setSortMenuOpen(false);
    };
    window.addEventListener("click", onGlobalClick);
    return () => {
      window.removeEventListener("click", onGlobalClick);
    };
  }, [contextMenu, sortMenuOpen]);

  const targetDirForToolbar = activeFolder || (selectedPath ? getParentDir(selectedPath) : "");

  const startNewFile = (parentPath: string) => {
    setContextMenu(null);
    if (parentPath && !expanded.has(parentPath)) onToggleFolder(parentPath);
    setDraft({ mode: "new-file", parentPath, initialValue: "" });
    setDraftValue("");
  };

  const startNewFolder = (parentPath: string) => {
    setContextMenu(null);
    if (parentPath && !expanded.has(parentPath)) onToggleFolder(parentPath);
    setDraft({ mode: "new-folder", parentPath, initialValue: "" });
    setDraftValue("");
  };

  const startRename = (node: TreeNode) => {
    setContextMenu(null);
    setDraft({
      mode: "rename",
      parentPath: getParentDir(node.path),
      targetPath: node.path,
      initialValue: node.name,
    });
    setDraftValue(node.name);
  };

  const submitDraft = async () => {
    if (!draft || draftBusy) return;
    const name = draftValue.trim().replace(/^\/+|\/+$/g, "");
    if (!name || name === draft.initialValue) {
      setDraft(null);
      return;
    }
    setDraftBusy(true);
    try {
      if (draft.mode === "new-file") {
        const rel = draft.parentPath ? `${draft.parentPath}/${name}` : name;
        await onCreateFile(rel);
      } else if (draft.mode === "new-folder") {
        const rel = draft.parentPath ? `${draft.parentPath}/${name}` : name;
        await onCreateFolder(rel);
      } else if (draft.mode === "rename" && draft.targetPath) {
        const nextPath = draft.parentPath ? `${draft.parentPath}/${name}` : name;
        await onMovePath(draft.targetPath, nextPath);
        setFocusedPath(nextPath);
      }
      setDraft(null);
    } finally {
      setDraftBusy(false);
    }
  };

  const triggerUpload = (dirPath: string) => {
    setUploadTargetDir(dirPath);
    uploadInputRef.current?.click();
  };

  const openContextMenu = (e: MouseEvent, node: TreeNode) => {
    e.preventDefault();
    e.stopPropagation();
    const menuW = 204;
    const menuH = 270;
    // From the keyboard there is no pointer position, so open next to what has the focus.
    const byKeyboard = e.detail === 0 && e.button !== 2;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.min(byKeyboard ? rect.left + 24 : e.clientX, window.innerWidth - menuW - 8);
    const y = Math.min(byKeyboard ? rect.bottom : e.clientY, window.innerHeight - menuH - 8);
    setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), node, byKeyboard });
  };

  const handleMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>, close: () => void) => {
    if (moveFocus(e, e.currentTarget, "[role^=menuitem]", { wrap: true })) return;
    if (e.key === "Tab") {
      e.preventDefault();
      close();
    }
  };

  const focusRow = (path: string) => {
    const rows = treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [];
    Array.from(rows)
      .find((row) => row.dataset.path === path)
      ?.focus();
  };

  const handleTreeKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The buttons and fields inside a row keep their own keys.
    if (!(e.target instanceof HTMLElement) || !e.target.matches('[role="treeitem"]')) return;
    if (moveFocus(e, e.currentTarget, '[role="treeitem"]')) return;
    const path = e.target.dataset.path;
    const node = flatNodes.find((n) => n.path === path);
    if (!node) return;
    const isOpen = node.type === "folder" && expanded.has(node.path);

    if (e.key === "ArrowRight" && node.type === "folder") {
      e.preventDefault();
      if (!isOpen) onToggleFolder(node.path);
      else if (node.children.length > 0) focusRow(node.children[0].path);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (isOpen) onToggleFolder(node.path);
      else focusRow(getParentDir(node.path));
    } else if (e.key === "F2") {
      e.preventDefault();
      startRename(node);
    } else if (e.key === "Delete") {
      e.preventDefault();
      setDeleteTarget(node);
    }
  };

  const handleDropOnFolder = async (e: DragEvent, targetDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverPath(null);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await onUploadFiles(e.dataTransfer.files, targetDir);
      return;
    }
    const dragged = e.dataTransfer.getData("application/x-ors-path");
    if (!dragged) return;
    const base = getBaseName(dragged);
    const dest = targetDir ? `${targetDir}/${base}` : base;
    if (dragged === dest || dest.startsWith(`${dragged}/`)) return;
    await onMovePath(dragged, dest);
  };

  const allExpanded = allFolderPaths.length > 0 && allFolderPaths.every((p) => expanded.has(p));

  const renderInlineInput = (depth: number, kind: "new-file" | "new-folder" | "rename") => (
    <div
      className="flex items-center gap-1.5 rounded-sm bg-accent/60 py-0.5 pr-2"
      style={{ paddingLeft: `${8 + depth * 14}px` }}
    >
      {kind === "new-folder" ? (
        <FolderNodeIcon name={draftValue || "folder"} expanded={false} />
      ) : (
        <FileNodeIcon kind="text" />
      )}
      <input
        autoFocus
        value={draftValue}
        disabled={draftBusy}
        placeholder={kind === "new-folder" ? "folder-name" : "path/to/file.md"}
        onChange={(e) => setDraftValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void submitDraft();
          } else if (e.key === "Escape") {
            e.preventDefault();
            setDraft(null);
          }
        }}
        onBlur={() => void submitDraft()}
        className="h-6 min-w-0 flex-1 rounded-sm border border-primary/60 bg-background px-1.5 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
    </div>
  );

  const renderNode = (node: TreeNode) => {
    const isFolder = node.type === "folder";
    const isExpanded = isFolder && expanded.has(node.path);
    const isSelected = !isFolder && selectedPath === node.path;
    const isActiveFolder = isFolder && activeFolder === node.path;
    const isFocused = focusedPath === node.path;
    const isRenaming = draft?.mode === "rename" && draft.targetPath === node.path;
    const isDragTarget = dragOverPath === node.path;

    if (isRenaming) {
      return <div key={node.path}>{renderInlineInput(node.depth, "rename")}</div>;
    }

    const indentPx = 8 + node.depth * 14;

    return (
      <div key={node.path}>
        <div
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData("application/x-ors-path", node.path);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragOver={(e) => {
            if (isFolder) {
              e.preventDefault();
              e.stopPropagation();
              setDragOverPath(node.path);
            }
          }}
          onDragLeave={() => {
            if (dragOverPath === node.path) setDragOverPath(null);
          }}
          onDrop={(e) => {
            if (isFolder) void handleDropOnFolder(e, node.path);
          }}
          onContextMenu={(e) => openContextMenu(e, node)}
          className={cn(
            "group relative flex h-[27px] items-center pr-1.5 text-xs transition-colors",
            isSelected
              ? "bg-primary/12 text-foreground font-medium"
              : isActiveFolder
                ? "bg-accent/70 text-foreground font-medium ring-1 ring-inset ring-primary/30"
                : isFocused
                  ? "bg-accent/70 text-foreground"
                  : "text-foreground/85 hover:bg-muted/80",
            isDragTarget && "bg-primary/15 outline outline-1 -outline-offset-1 outline-primary"
          )}
        >
          {/* Vertical indent guide lines */}
          {Array.from({ length: node.depth }).map((_, d) => (
            <span
              key={d}
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 w-px bg-border/70"
              style={{ left: `${14 + d * 14}px` }}
            />
          ))}

          {isSelected && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 left-0 w-[2px] bg-primary"
            />
          )}

          <button
            type="button"
            role="treeitem"
            aria-level={node.depth + 1}
            aria-selected={isSelected || isActiveFolder}
            tabIndex={node.path === tabStop ? 0 : -1}
            data-path={node.path}
            onFocus={() => setFocusedPath(node.path)}
            aria-label={isFolder ? node.name : node.path}
            aria-expanded={isFolder ? isExpanded : undefined}
            title={node.path}
            onClick={() => {
              setFocusedPath(node.path);
              if (isFolder) {
                onSelectFolder(node.path);
                onToggleFolder(node.path);
              } else {
                onSelectFolder(getParentDir(node.path));
                onSelectFile(node.path);
              }
            }}
            style={{ paddingLeft: `${indentPx}px` }}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {isFolder ? (
              <ChevronRight
                className={cn(
                  "h-3 w-3 shrink-0 text-muted-foreground transition-transform duration-150",
                  isExpanded && "rotate-90"
                )}
                aria-hidden="true"
              />
            ) : (
              <span className="w-3 shrink-0" aria-hidden="true" />
            )}

            {isFolder ? (
              <FolderNodeIcon name={node.name} expanded={isExpanded} />
            ) : (
              <FileNodeIcon kind={node.kind} isSymlink={node.entry.is_symlink} />
            )}

            <span className="truncate">{node.name}</span>
            {((!isFolder && node.entry.is_linked_external) ||
              (isFolder && node.isLinkedExternal)) && (
              <span
                title="Linked external artifact (read-only)"
                className="shrink-0 rounded border border-primary/30 bg-primary/10 px-1 text-[10px] font-medium leading-4 text-primary"
              >
                Ext
              </span>
            )}
          </button>

          {/* Compact right indicators (hide while hovering to make room for quick actions) */}
          <div className="ml-1 flex shrink-0 items-center gap-1 group-focus-within:hidden group-hover:hidden">
            {node.staleCommentCount > 0 && (
              <span
                title={plural(node.staleCommentCount, "stale comment anchor")}
                className="inline-flex h-5 items-center gap-0.5 px-1 text-xs font-medium tabular-nums text-warning"
              >
                <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
                {node.staleCommentCount}
              </span>
            )}
            {node.openCommentCount > 0 && (
              <span
                title={plural(node.openCommentCount, "open comment")}
                className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/15 px-1 text-xs font-semibold tabular-nums text-primary"
              >
                {node.openCommentCount}
              </span>
            )}
            {isFolder && node.fileCount > 0 && node.openCommentCount === 0 && (
              <span className="text-xs tabular-nums text-muted-foreground">
                {node.fileCount}
              </span>
            )}
            {!isFolder && node.openCommentCount === 0 && node.staleCommentCount === 0 && (
              <span className="text-xs tabular-nums text-muted-foreground">
                {formatBytes(node.entry.size)}
              </span>
            )}
          </div>

          {/* Quick actions, while the row is hovered or has the focus. Touch has no hover, so there the menu stays. */}
          <div className="ml-1 hidden shrink-0 items-center gap-0.5 group-focus-within:flex group-hover:flex pointer-coarse:flex pointer-coarse:[&>:not([aria-haspopup])]:hidden">
            {isFolder && (
              <>
                <button
                  type="button"
                  title={`Upload files to ${node.path}/`}
                  aria-label={`Upload to ${node.path}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectFolder(node.path);
                    triggerUpload(node.path);
                  }}
                  className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-primary"
                >
                  <Upload className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  title="New file inside folder"
                  aria-label={`New file in ${node.path}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    startNewFile(node.path);
                  }}
                  className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
                >
                  <FilePlus2 className="h-3 w-3" aria-hidden="true" />
                </button>
              </>
            )}
            <button
              type="button"
              title="Rename"
              aria-label={`Rename ${node.path}`}
              onClick={(e) => {
                e.stopPropagation();
                startRename(node);
              }}
              className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
            >
              <Pencil className="h-3 w-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              title="Delete"
              aria-label={`Delete ${node.path}`}
              onClick={(e) => {
                e.stopPropagation();
                setDeleteTarget(node);
              }}
              className="rounded p-0.5 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              title="More actions"
              aria-label={`More actions for ${node.path}`}
              aria-haspopup="menu"
              onClick={(e) => openContextMenu(e, node)}
              className="rounded p-0.5 pointer-coarse:p-1.5 text-muted-foreground hover:bg-background hover:text-foreground"
            >
              <MoreHorizontal className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Inline delete confirmation */}
        {deleteTarget?.path === node.path && (
          <div
            className="flex items-center justify-between gap-2 border-y border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs"
            style={{ paddingLeft: `${indentPx}px` }}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              setDeleteTarget(null);
            }}
          >
            <span className="truncate font-medium text-destructive">
              Delete {isFolder ? "folder" : "file"}?
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                autoFocus
                onClick={() => setDeleteTarget(null)}
                className="rounded border border-border bg-background px-1.5 py-0.5 text-xs text-foreground hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = deleteTarget;
                  setDeleteTarget(null);
                  await onDeletePath(target.path, target.type === "folder");
                }}
                className="rounded bg-destructive px-1.5 py-0.5 text-xs font-medium text-destructive-foreground hover:opacity-90"
              >
                Delete
              </button>
            </div>
          </div>
        )}

        {isFolder && isExpanded && (
          <div>
            {draft &&
              (draft.mode === "new-file" || draft.mode === "new-folder") &&
              draft.parentPath === node.path &&
              renderInlineInput(node.depth + 1, draft.mode)}
            {node.children.length === 0 &&
            !(draft && draft.parentPath === node.path) ? (
              <div
                className="py-1 text-xs italic text-muted-foreground"
                style={{ paddingLeft: `${indentPx + 24}px` }}
              >
                Empty folder
              </div>
            ) : (
              node.children.map((child) => renderNode(child))
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside
      style={{ width }}
      className="flex h-full shrink-0 flex-col border-r in-data-narrow:border-r-0 border-border bg-card/70 select-none"
      aria-label="Project file explorer"
    >
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void onUploadFiles(e.target.files, uploadTargetDir);
          }
          e.target.value = "";
        }}
      />

      {/* Explorer toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-border px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-xs font-semibold tracking-wider text-muted-foreground">
            FILES
          </span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {visibleFileCount}
          </span>
        </div>

        <div className="relative flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            title={`New File${targetDirForToolbar ? ` in ${targetDirForToolbar}/` : ""}`}
            aria-label="New file"
            onClick={() => startNewFile(targetDirForToolbar)}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            title={`New Folder${targetDirForToolbar ? ` in ${targetDirForToolbar}/` : ""}`}
            aria-label="New folder"
            onClick={() => startNewFolder(targetDirForToolbar)}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            title={`Upload File${targetDirForToolbar ? ` to ${targetDirForToolbar}/` : ""}`}
            aria-label="Upload file"
            onClick={() => triggerUpload(targetDirForToolbar)}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            title={allExpanded ? "Collapse all folders" : "Expand all folders"}
            aria-label={allExpanded ? "Collapse all folders" : "Expand all folders"}
            onClick={allExpanded ? onCollapseAll : onExpandAll}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {allExpanded ? (
              <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            title={`Sort files (${SORT_LABELS[sortMode]})`}
            aria-label="Sort files"
            aria-haspopup="menu"
            aria-expanded={sortMenuOpen}
            onClick={(e) => {
              e.stopPropagation();
              setSortMenuOpen((o) => !o);
            }}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ArrowUpDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            title={
              showHidden
                ? "Hide build & dotfiles"
                : `Show ${plural(hiddenCount, "hidden/build file")}`
            }
            aria-label={showHidden ? "Hide build and dotfiles" : "Show build and dotfiles"}
            onClick={onToggleHidden}
            className={cn(
              "inline-flex items-center gap-0.5 rounded p-1 transition-colors hover:bg-muted hover:text-foreground",
              showHidden ? "text-primary" : "text-muted-foreground"
            )}
          >
            {showHidden ? (
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            title="Refresh explorer"
            aria-label="Refresh explorer"
            onClick={onRefresh}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {sortMenuOpen && (
            <div
              ref={sortMenuRef}
              tabIndex={-1}
              role="menu"
              aria-label="Sort files by"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => handleMenuKeyDown(e, () => setSortMenuOpen(false))}
              className="focus:outline-none absolute right-0 top-8 z-30 w-36 rounded-md border border-border bg-popover p-1 shadow-md"
            >
              {(["name", "modified", "size"] as SortMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="menuitemradio"
                  aria-checked={sortMode === mode}
                  tabIndex={-1}
                  data-autofocus={sortMode === mode ? true : undefined}
                  onClick={() => {
                    onSortModeChange(mode);
                    setSortMenuOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs transition-colors hover:bg-accent focus:bg-accent focus:outline-none",
                    sortMode === mode && "bg-primary/10 font-medium text-primary"
                  )}
                >
                  <span>Sort: {SORT_LABELS[mode]}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Filter input & artifact pills */}
      <div className="shrink-0 space-y-1.5 border-b border-border px-2 py-1.5">
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter files..."
            aria-label="Filter files"
            className="h-7 w-full rounded-md border border-input bg-background pl-7 pr-6 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="Clear file filter"
              onClick={() => onSearchChange("")}
              className="absolute right-1.5 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="flex items-center justify-between gap-1.5 rounded border border-border/80 bg-muted/35 px-2 py-1 text-xs">
          <span className="min-w-0 truncate text-muted-foreground" title={targetDirForToolbar ? `${targetDirForToolbar}/` : "/"}>
            Uploading into:{" "}
            <code className="font-mono font-medium text-foreground">
              {targetDirForToolbar ? `${targetDirForToolbar}/` : "/"}
            </code>
          </span>
          <button
            type="button"
            onClick={() => triggerUpload(targetDirForToolbar)}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-xs font-medium text-foreground hover:bg-accent"
          >
            <Upload className="h-2.5 w-2.5" aria-hidden="true" />
            Upload
          </button>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Artifact quick filter">
          {(
            [
              { id: "all", label: "All" },
              { id: "briefs", label: `Briefs (${briefCount})` },
              { id: "figures", label: `Figures (${figureCount})` },
            ] as const
          ).map((pill) => (
            <button
              key={pill.id}
              type="button"
              aria-pressed={artifactFilter === pill.id}
              onClick={() => onArtifactFilterChange(pill.id)}
              className={cn(
                "rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums transition-colors",
                artifactFilter === pill.id
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              {pill.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tree list */}
      <div
        ref={treeRef}
        role="tree"
        aria-label="Files"
        onKeyDown={handleTreeKeyDown}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOverPath("__root__");
        }}
        onDragLeave={() => {
          if (dragOverPath === "__root__") setDragOverPath(null);
        }}
        onDrop={(e) => void handleDropOnFolder(e, "")}
        onClick={(e) => {
          if (e.target === e.currentTarget) onSelectFolder("");
        }}
        onContextMenu={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            setContextMenu(null);
            setEmptyMenu({ x: e.clientX, y: e.clientY });
          }
        }}
        className={cn(
          "ors-scroll min-h-0 flex-1 overflow-y-auto py-1 focus-visible:outline-none",
          dragOverPath === "__root__" && "bg-primary/5"
        )}
      >
        {draft &&
          (draft.mode === "new-file" || draft.mode === "new-folder") &&
          draft.parentPath === "" &&
          renderInlineInput(0, draft.mode)}

        {isLoading ? (
          <div className="space-y-1.5 px-3 py-2" aria-busy="true">
            {Array.from({ length: 10 }).map((_, idx) => (
              <div
                key={idx}
                className="h-5 animate-pulse rounded bg-muted"
                style={{ width: `${55 + ((idx * 13) % 40)}%` }}
              />
            ))}
          </div>
        ) : nodes.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-muted-foreground">
            {searchQuery
              ? `No files match "${searchQuery}".`
              : "Workspace is empty. Create a file or drop one here to upload."}
          </div>
        ) : (
          nodes.map((node) => renderNode(node))
        )}
      </div>

      {/* Portal Context Menu for empty explorer space */}
      <ContextMenu
        open={Boolean(emptyMenu)}
        x={emptyMenu?.x ?? 0}
        y={emptyMenu?.y ?? 0}
        ariaLabel="Workspace actions"
        onClose={() => setEmptyMenu(null)}
        items={
          [
            {
              id: "root-new-file",
              label: "New File…",
              icon: <FilePlus2 className="h-3.5 w-3.5 text-muted-foreground" />,
              onSelect: () => startNewFile(activeFolder || ""),
            },
            {
              id: "root-new-folder",
              label: "New Folder…",
              icon: <FolderPlus className="h-3.5 w-3.5 text-muted-foreground" />,
              onSelect: () => startNewFolder(activeFolder || ""),
            },
            {
              id: "root-upload",
              label: "Upload Files…",
              icon: <Upload className="h-3.5 w-3.5 text-muted-foreground" />,
              onSelect: () => triggerUpload(activeFolder || ""),
            },
          ] satisfies ContextMenuItem[]
        }
      />

      {/* Portal Context Menu */}
      {contextMenu &&
        createPortal(
          <div
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onClick={(e) => e.stopPropagation()}
            className="focus:outline-none fixed z-50 w-52 rounded-md border border-border bg-popover p-1 text-xs shadow-lg"
            ref={contextMenuRef}
            tabIndex={-1}
            role="menu"
            aria-label={`Actions for ${contextMenu.node.path}`}
            onKeyDown={(e) => handleMenuKeyDown(e, () => setContextMenu(null))}
          >
            {contextMenu.node.type === "file" && (
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                data-autofocus={contextMenu.byKeyboard || undefined}
                onClick={() => {
                  onSelectFile(contextMenu.node.path);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent focus:bg-accent focus:outline-none"
              >
                <FileNodeIcon kind={contextMenu.node.kind} />
                Open
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              data-autofocus={contextMenu.byKeyboard || undefined}
              onClick={() =>
                startNewFile(
                  contextMenu.node.type === "folder"
                    ? contextMenu.node.path
                    : getParentDir(contextMenu.node.path)
                )
              }
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent focus:bg-accent focus:outline-none"
            >
              <FilePlus2 className="h-3.5 w-3.5 text-muted-foreground" />
              New File…
            </button>
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() =>
                startNewFolder(
                  contextMenu.node.type === "folder"
                    ? contextMenu.node.path
                    : getParentDir(contextMenu.node.path)
                )
              }
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent focus:bg-accent focus:outline-none"
            >
              <FolderPlus className="h-3.5 w-3.5 text-muted-foreground" />
              New Folder…
            </button>
            {contextMenu.node.type === "folder" && (
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  triggerUpload(contextMenu.node.path);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent focus:bg-accent focus:outline-none"
              >
                <Upload className="h-3.5 w-3.5 text-muted-foreground" />
                Upload File Here…
              </button>
            )}
            <div role="separator" className="my-1 border-t border-border" />
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => startRename(contextMenu.node)}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent focus:bg-accent focus:outline-none"
            >
              <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
              Rename
            </button>
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setMoveModalNode(contextMenu.node);
                setMoveDestDir(getParentDir(contextMenu.node.path));
                setContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent focus:bg-accent focus:outline-none"
            >
              <FolderInput className="h-3.5 w-3.5 text-muted-foreground" />
              Move to…
            </button>
            <div role="separator" className="my-1 border-t border-border" />
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                onCopyText(contextMenu.node.path, "Relative path");
                setContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent focus:bg-accent focus:outline-none"
            >
              <Copy className="h-3.5 w-3.5 text-muted-foreground" />
              Copy Relative Path
            </button>
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                const full = rootPath ? `${rootPath}/${contextMenu.node.path}` : contextMenu.node.path;
                onCopyText(full, "Full path");
                setContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent focus:bg-accent focus:outline-none"
            >
              <Copy className="h-3.5 w-3.5 text-muted-foreground" />
              Copy Full Path
            </button>
            {contextMenu.node.type === "file" && (
              <a
                role="menuitem"
                tabIndex={-1}
                href={downloadUrlFor(contextMenu.node.path)}
                download
                onClick={() => setContextMenu(null)}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent focus:bg-accent focus:outline-none"
              >
                <Download className="h-3.5 w-3.5 text-muted-foreground" />
                Download
              </a>
            )}
            <div role="separator" className="my-1 border-t border-border" />
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setDeleteTarget(contextMenu.node);
                setContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-destructive hover:bg-destructive/10 focus:bg-destructive/10 focus:outline-none"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>,
          document.body
        )}

      {/* Move-to Dialog */}
      {moveModalNode &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setMoveModalNode(null);
            }}
          >
            <div
              ref={moveDialogRef}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-label={`Move ${moveModalNode.name}`}
              className="w-full max-w-sm rounded-lg border border-border bg-popover p-4 shadow-xl focus:outline-none"
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold">Move "{moveModalNode.name}"</h2>
                <button
                  type="button"
                  aria-label="Close move dialog"
                  onClick={() => setMoveModalNode(null)}
                  className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <label
                htmlFor="move-destination"
                className="mb-1.5 block text-xs text-muted-foreground"
              >
                Destination folder
              </label>
              <select
                id="move-destination"
                data-autofocus
                value={moveDestDir}
                onChange={(e) => setMoveDestDir(e.target.value)}
                className="mb-4 h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="">/ (project root)</option>
                {allFolderPaths
                  .filter(
                    (fp) =>
                      fp !== moveModalNode.path && !fp.startsWith(`${moveModalNode.path}/`)
                  )
                  .map((fp) => (
                    <option key={fp} value={fp}>
                      {fp}/
                    </option>
                  ))}
              </select>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setMoveModalNode(null)}
                  className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const dest = moveDestDir
                      ? `${moveDestDir}/${moveModalNode.name}`
                      : moveModalNode.name;
                    const src = moveModalNode.path;
                    setMoveModalNode(null);
                    if (src !== dest) await onMovePath(src, dest);
                  }}
                  className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
                >
                  Move
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </aside>
  );
}

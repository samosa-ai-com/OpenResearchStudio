import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Search } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import { askToConfirm } from "@/components/ui/ask";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { isPrimaryModEvent } from "@/lib/shortcuts";
import { plural } from "@/lib/labels";
import { useDialog } from "@/lib/useDialog";
import { useNarrow } from "@/lib/useNarrow";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { serializePendingAnchor, type PendingAnchor } from "./files/commentAnchors";
import { CommentsInspector } from "./files/CommentsInspector";
import { EditorWorkbench, type FileDetailResponse } from "./files/EditorWorkbench";
import { FileTreeSidebar } from "./files/FileTreeSidebar";
import { ProjectKnowledgeGraph } from "./files/ProjectKnowledgeGraph";
import {
  buildFileTree,
  classifyFile,
  filterFileTree,
  getBaseName,
  getParentDir,
  pickInitialFile,
  type CommentStats,
  type DirEntry,
  type FileEntry,
  type SortMode,
} from "./files/fileTreeUtils";
import {
  loadFilesWorkspace,
  saveFilesWorkspace,
  type SavedFilesWorkspace,
} from "./files/fileWorkspaceMemory";
import { PaneSwitch, type Pane } from "./files/PaneSwitch";
import { studioApi, type CommentItem } from "./studioApi";

const SIDEBAR_WIDTH_KEY = "ors.explorer.width";
const SIDEBAR_OPEN_KEY = "ors.explorer.open";
const COMMENTS_OPEN_KEY = "ors.comments.open";
const DEFAULT_SIDEBAR_WIDTH = 280;
const MIN_SIDEBAR_WIDTH = 236;
const MAX_SIDEBAR_WIDTH = 460;
/** Room for the tree, a readable file and the comments next to each other. */
const THREE_PANES_WIDTH = 960;
const clampSidebarWidth = (width: number) =>
  Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, width));

function normalizeRelDir(raw: string): string {
  return raw.trim().replace(/^\/+|\/+$/g, "");
}

function expandWithAncestors(prev: Set<string>, dirPath: string): Set<string> {
  const cleaned = normalizeRelDir(dirPath);
  if (!cleaned) return prev;
  const next = new Set(prev);
  let acc = "";
  for (const seg of cleaned.split("/")) {
    acc = acc ? `${acc}/${seg}` : seg;
    next.add(acc);
  }
  return next;
}

export default function FilesCommentsPage() {
  const { slug } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const lockTimerRef = useRef<number | null>(null);
  const autoExpandedSlugRef = useRef<string>("");
  const appliedQueryPathRef = useRef<string>("");
  const appliedQueryDirRef = useRef<string>("");
  const appliedQueryCommentRef = useRef<string>("");
  const appliedQueryPageRef = useRef<string>("");
  const pendingSyncedPathRef = useRef<string | null>(null);
  const pendingSyncedFromRef = useRef<string | null>(null);
  const jumpSeqRef = useRef<number>(0);
  const workspaceOwnerSlugRef = useRef<string | undefined>(slug);
  const hydratedSlugRef = useRef<string>("");
  const latestWorkspaceRef = useRef<{ ownerSlug: string | undefined } & SavedFilesWorkspace>({
    ownerSlug: slug,
    openTabs: [],
    selectedPath: "",
    activeFolder: "",
    expanded: [],
  });
  const initialSavedRef = useRef<SavedFilesWorkspace | null | undefined>(undefined);
  if (initialSavedRef.current === undefined) {
    initialSavedRef.current = slug ? loadFilesWorkspace(slug) : null;
  }
  const initialSaved = initialSavedRef.current;

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY));
      if (saved >= MIN_SIDEBAR_WIDTH && saved <= MAX_SIDEBAR_WIDTH) return saved;
    } catch {
      /* ignore */
    }
    return DEFAULT_SIDEBAR_WIDTH;
  });
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(SIDEBAR_OPEN_KEY);
      if (saved === "false") return false;
    } catch {
      /* ignore */
    }
    return true;
  });
  const [commentsPref, setCommentsPref] = useState<"auto" | "open" | "closed">(() => {
    try {
      const saved = window.localStorage.getItem(COMMENTS_OPEN_KEY);
      if (saved === "true") return "open";
      if (saved === "false") return "closed";
    } catch {
      /* ignore */
    }
    return "auto";
  });
  const setCommentsOpen = useCallback((next: boolean) => {
    setCommentsPref(next ? "open" : "closed");
    try {
      window.localStorage.setItem(COMMENTS_OPEN_KEY, String(next));
    } catch {
      /* ignore */
    }
  }, []);
  const initialHasDirOnly = Boolean(
    searchParams.get("dir") && !searchParams.get("path")
  );
  const [activeFolder, setActiveFolder] = useState<string>(
    () => normalizeRelDir(searchParams.get("dir") ?? "") || initialSaved?.activeFolder || ""
  );
  const [graphMode, setGraphMode] = useState<boolean>(
    () => searchParams.get("view") === "graph"
  );

  const pageRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(pageRef, THREE_PANES_WIDTH);
  const [pane, setPane] = useState<Pane>(() =>
    !initialHasDirOnly && (searchParams.get("path") || initialSaved?.selectedPath) ? "file" : "files"
  );
  const lastPane = useRef(pane);
  useEffect(() => {
    if (lastPane.current === pane) return;
    lastPane.current = pane;
    const active = document.activeElement;
    if (!narrow || (active && active !== document.body && active.checkVisibility?.())) return;
    pageRef.current
      ?.querySelector<HTMLElement>("[data-pane-switch] [aria-selected=true]")
      ?.focus({ preventScroll: true });
  }, [pane, narrow]);
  const showComments = () => {
    setCommentsOpen(true);
    setPane("comments");
  };

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_OPEN_KEY, String(sidebarOpen));
    } catch {
      /* ignore */
    }
  }, [sidebarOpen]);

  const [showHidden, setShowHidden] = useState(false);
  const [sortMode, setSortMode] = useState<SortMode>("name");
  const [searchQuery, setSearchQuery] = useState("");
  const [artifactFilter, setArtifactFilter] = useState<"all" | "briefs" | "figures">("all");
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(initialSaved?.expanded ?? [])
  );

  const [openTabs, setOpenTabs] = useState<string[]>(() => initialSaved?.openTabs ?? []);
  const [selectedPath, setSelectedPath] = useState<string>(() =>
    initialHasDirOnly ? "" : searchParams.get("path") || initialSaved?.selectedPath || ""
  );
  const [draftBuffers, setDraftBuffers] = useState<Record<string, string>>({});
  const [savedBuffers, setSavedBuffers] = useState<Record<string, string>>({});

  const [pendingAnchor, setPendingAnchor] = useState<PendingAnchor | null>(null);
  const [highlightedLine, setHighlightedLine] = useState<number | null>(null);
  const [jumpToPage, setJumpToPage] = useState<{ page: number; seq: number } | null>(null);
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
  const [typingLockActive, setTypingLockActive] = useState(false);

  // Cmd/Ctrl+P Quick File Switcher state
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherQuery, setSwitcherQuery] = useState("");
  const [switcherIdx, setSwitcherIdx] = useState(0);

  useEffect(() => {
    return () => {
      if (lockTimerRef.current !== null) window.clearTimeout(lockTimerRef.current);
    };
  }, []);

  useEffect(() => {
    latestWorkspaceRef.current = {
      ownerSlug: workspaceOwnerSlugRef.current,
      openTabs,
      selectedPath,
      activeFolder,
      expanded: Array.from(expanded),
    };
  }, [openTabs, selectedPath, activeFolder, expanded]);

  // Flush the active project's workspace state on unmount
  useEffect(() => {
    return () => {
      const latest = latestWorkspaceRef.current;
      if (latest.ownerSlug && hydratedSlugRef.current === latest.ownerSlug) {
        saveFilesWorkspace(latest.ownerSlug, {
          openTabs: latest.openTabs,
          selectedPath: latest.selectedPath,
          activeFolder: latest.activeFolder,
          expanded: latest.expanded,
        });
      }
    };
  }, []);

  // Persist per-project workspace state once hydrated for the current slug
  useEffect(() => {
    if (!slug) return;
    if (workspaceOwnerSlugRef.current !== slug || hydratedSlugRef.current !== slug) return;
    saveFilesWorkspace(slug, {
      openTabs,
      selectedPath,
      activeFolder,
      expanded: Array.from(expanded),
    });
  }, [slug, openTabs, selectedPath, activeFolder, expanded]);

  const prevSlugRef = useRef<string | undefined>(slug);
  useEffect(() => {
    if (prevSlugRef.current === slug) return;
    const prevSlug = prevSlugRef.current;
    // Flush previous project state ONLY if it belongs to prevSlug and was hydrated
    if (
      prevSlug &&
      workspaceOwnerSlugRef.current === prevSlug &&
      hydratedSlugRef.current === prevSlug
    ) {
      const latest = latestWorkspaceRef.current;
      saveFilesWorkspace(prevSlug, {
        openTabs: latest.openTabs,
        selectedPath: latest.selectedPath,
        activeFolder: latest.activeFolder,
        expanded: latest.expanded,
      });
    }
    prevSlugRef.current = slug;
    workspaceOwnerSlugRef.current = slug;
    hydratedSlugRef.current = "";
    if (lockTimerRef.current !== null) {
      window.clearTimeout(lockTimerRef.current);
      lockTimerRef.current = null;
    }
    appliedQueryDirRef.current = "";
    appliedQueryPathRef.current = "";
    appliedQueryCommentRef.current = "";
    appliedQueryPageRef.current = "";
    pendingSyncedPathRef.current = null;
    pendingSyncedFromRef.current = null;
    autoExpandedSlugRef.current = "";
    const saved = slug ? loadFilesWorkspace(slug) : null;
    const urlPath = searchParams.get("path") ?? "";
    const urlDir = normalizeRelDir(searchParams.get("dir") ?? "");
    const urlGraph = searchParams.get("view") === "graph";
    setGraphMode(urlGraph);
    const dirOnly = Boolean(urlDir && !urlPath);
    const nextTabs = saved?.openTabs ?? [];
    const nextSelected = dirOnly ? "" : urlPath || saved?.selectedPath || "";
    const nextFolder = urlDir || saved?.activeFolder || "";
    const nextExpanded = new Set(saved?.expanded ?? []);
    latestWorkspaceRef.current = {
      ownerSlug: slug,
      openTabs: nextTabs,
      selectedPath: nextSelected,
      activeFolder: nextFolder,
      expanded: Array.from(nextExpanded),
    };
    setOpenTabs(nextTabs);
    setSelectedPath(nextSelected);
    setDraftBuffers({});
    setSavedBuffers({});
    setPendingAnchor(null);
    setHighlightedLine(null);
    setJumpToPage(null);
    setActiveCommentId(null);
    setTypingLockActive(false);
    setSearchQuery("");
    setArtifactFilter("all");
    setExpanded(nextExpanded);
    setSwitcherOpen(false);
    setSwitcherQuery("");
    setSwitcherIdx(0);
    setActiveFolder(nextFolder);
    setPane(nextSelected ? "file" : "files");
  }, [slug, searchParams]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (isPrimaryModEvent(e) && e.key.toLowerCase() === "p") {
        if (document.querySelector('[role="dialog"]')) return;
        e.preventDefault();
        setSwitcherOpen((open) => !open);
        setSwitcherQuery("");
        setSwitcherIdx(0);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const switcherRef = useDialog({ open: switcherOpen, onClose: () => setSwitcherOpen(false) });

  const filesQ = useQuery({
    queryKey: ["studio", "files", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<{
        files: FileEntry[];
        directories?: DirEntry[];
        root_path?: string;
      }>(`/projects/${slug}/files`),
  });

  const allCommentsQ = useQuery({
    queryKey: ["studio", "comments", slug],
    enabled: Boolean(slug),
    queryFn: () => studioApi.get<{ comments: CommentItem[] }>(`/projects/${slug}/comments`),
  });

  const files = useMemo(() => filesQ.data?.files ?? [], [filesQ.data?.files]);
  const directories = useMemo(() => filesQ.data?.directories ?? [], [filesQ.data?.directories]);
  const rootPath = filesQ.data?.root_path ?? "";

  const isBriefFile = useCallback(
    (f: FileEntry) =>
      f.path.startsWith("briefs/") || classifyFile(f.path, f.ext) === "html",
    []
  );
  const isFigureFile = useCallback(
    (f: FileEntry) =>
      f.path.startsWith("figures/") || classifyFile(f.path, f.ext) === "image",
    []
  );
  const briefCount = useMemo(() => files.filter(isBriefFile).length, [files, isBriefFile]);
  const figureCount = useMemo(() => files.filter(isFigureFile).length, [files, isFigureFile]);
  const displayedFiles = useMemo(() => {
    if (artifactFilter === "briefs") return files.filter(isBriefFile);
    if (artifactFilter === "figures") return files.filter(isFigureFile);
    return files;
  }, [files, artifactFilter, isBriefFile, isFigureFile]);
  const allComments = useMemo(
    () => allCommentsQ.data?.comments ?? [],
    [allCommentsQ.data?.comments]
  );

  const knownFolderPaths = useMemo(() => {
    const set = new Set<string>();
    for (const d of directories) {
      if (d.path) set.add(normalizeRelDir(d.path));
    }
    for (const f of files) {
      let parent = getParentDir(f.path);
      while (parent) {
        set.add(parent);
        parent = getParentDir(parent);
      }
    }
    return set;
  }, [directories, files]);

  const selectedEntry = useMemo(
    () => files.find((f) => f.path === selectedPath),
    [files, selectedPath]
  );
  const selectedIsFolder = Boolean(selectedPath && knownFolderPaths.has(normalizeRelDir(selectedPath)));
  const selectedKind = selectedPath ? classifyFile(selectedPath, selectedEntry?.ext) : "text";
  const skipTextFetch = selectedKind === "image" || selectedKind === "pdf" || selectedIsFolder;

  const fileQ = useQuery({
    queryKey: ["studio", "file", slug, selectedPath],
    enabled: Boolean(
      slug &&
        workspaceOwnerSlugRef.current === slug &&
        selectedPath &&
        !skipTextFetch &&
        !filesQ.isPending
    ),
    queryFn: () =>
      studioApi.get<FileDetailResponse>(
        `/projects/${slug}/file?path=${encodeURIComponent(selectedPath)}`
      ),
  });

  // Sync fetched content into saved buffer without clobbering unsaved edits
  useEffect(() => {
    const detail = fileQ.data;
    if (!selectedPath || !detail || detail.content === undefined) return;
    if (detail.path !== selectedPath) return;
    const content = detail.content;
    setSavedBuffers((prev) => ({ ...prev, [selectedPath]: content }));
    setDraftBuffers((prev) => {
      if (prev[selectedPath] !== undefined) return prev;
      return { ...prev, [selectedPath]: content };
    });
  }, [fileQ.data, selectedPath]);

  // Deep-link ?dir=..., ?path=..., ?line=N, ?page=N, ?comment=ID sync
  const queryDir = normalizeRelDir(searchParams.get("dir") ?? "");
  const queryPath = searchParams.get("path") ?? "";
  const queryLineRaw = searchParams.get("line") ?? "";
  const queryLine =
    /^\d+$/.test(queryLineRaw) && Number(queryLineRaw) > 0 ? Number(queryLineRaw) : null;
  const queryPageRaw = searchParams.get("page") ?? "";
  const queryPage =
    /^\d+$/.test(queryPageRaw) && Number(queryPageRaw) > 0 ? Number(queryPageRaw) : null;
  const queryCommentId = searchParams.get("comment") ?? "";

  const syncPathParam = useCallback(
    (nextPath: string) => {
      if (slug) {
        if (nextPath !== queryPath) {
          pendingSyncedPathRef.current = nextPath;
          pendingSyncedFromRef.current = queryPath;
        } else {
          pendingSyncedPathRef.current = null;
          pendingSyncedFromRef.current = null;
          appliedQueryPathRef.current = nextPath ? `${slug}:${nextPath}` : "";
        }
      }
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("dir");
          next.delete("line");
          next.delete("page");
          next.delete("comment");
          if (nextPath) next.set("path", nextPath);
          else next.delete("path");
          return next;
        },
        { replace: true }
      );
    },
    [slug, queryPath, setSearchParams]
  );

  useEffect(() => {
    if (!slug) return;

    if (pendingSyncedPathRef.current !== null) {
      if (queryPath === pendingSyncedPathRef.current) {
        appliedQueryPathRef.current = queryPath ? `${slug}:${queryPath}` : "";
        pendingSyncedPathRef.current = null;
        pendingSyncedFromRef.current = null;
      } else if (queryPath !== pendingSyncedFromRef.current) {
        // An external navigation changed ?path= while our sync was in flight; let it win
        pendingSyncedPathRef.current = null;
        pendingSyncedFromRef.current = null;
      } else {
        return;
      }
    }

    // Reconcile persisted per-project workspace state once the file index loads
    if (filesQ.isSuccess && workspaceOwnerSlugRef.current === slug && hydratedSlugRef.current !== slug) {
      hydratedSlugRef.current = slug;
      const saved = loadFilesWorkspace(slug);
      const filePathSet = new Set(files.map((f) => f.path));
      const prunedTabs = (saved?.openTabs ?? []).filter((p) => filePathSet.has(p));

      // Handle expanded folders: preserve saved expansion (even empty = collapsed all) if present
      let nextExpandedBase: Set<string>;
      if (saved) {
        nextExpandedBase = new Set(saved.expanded.filter((d) => knownFolderPaths.has(d)));
      } else {
        nextExpandedBase = new Set<string>();
        for (const f of files) {
          const first = f.path.split("/")[0];
          if (f.path.includes("/") && first && !first.startsWith(".")) {
            nextExpandedBase.add(first);
          }
        }
      }
      if (queryDir) {
        nextExpandedBase = expandWithAncestors(nextExpandedBase, queryDir);
      }
      autoExpandedSlugRef.current = slug;

      if (queryDir && appliedQueryDirRef.current !== `${slug}:${queryDir}`) {
        appliedQueryDirRef.current = `${slug}:${queryDir}`;
        setOpenTabs(prunedTabs);
        setActiveFolder(queryDir);
        setExpanded(nextExpandedBase);
        if (!queryPath) {
          latestWorkspaceRef.current = {
            ownerSlug: slug,
            openTabs: prunedTabs,
            selectedPath: "",
            activeFolder: queryDir,
            expanded: Array.from(nextExpandedBase),
          };
          setSelectedPath("");
          setPane("files");
          setHighlightedLine(null);
          setJumpToPage(null);
          return;
        }
      }

      if (queryPath && !knownFolderPaths.has(normalizeRelDir(queryPath))) {
        appliedQueryPathRef.current = `${slug}:${queryPath}`;
        const mergedTabs = prunedTabs.includes(queryPath)
          ? prunedTabs
          : [...prunedTabs, queryPath];
        const parent = getParentDir(queryPath);
        latestWorkspaceRef.current = {
          ownerSlug: slug,
          openTabs: mergedTabs,
          selectedPath: queryPath,
          activeFolder: parent || "",
          expanded: Array.from(nextExpandedBase),
        };
        setOpenTabs(mergedTabs);
        setSelectedPath(queryPath);
        setHighlightedLine(queryLine);
        appliedQueryPageRef.current = queryPage ? `${slug}:${queryPath}:${queryPage}` : "";
        setJumpToPage(queryPage ? { page: queryPage, seq: ++jumpSeqRef.current } : null);
        if (queryCommentId && appliedQueryCommentRef.current !== `${slug}:${queryCommentId}`) {
          appliedQueryCommentRef.current = `${slug}:${queryCommentId}`;
          setActiveCommentId(queryCommentId);
          setCommentsOpen(true);
        }
        setPane("file");
        if (parent) setActiveFolder(parent);
        setExpanded(nextExpandedBase);
        return;
      }

      if (queryPath && knownFolderPaths.has(normalizeRelDir(queryPath))) {
        const normPath = normalizeRelDir(queryPath);
        appliedQueryPathRef.current = `${slug}:${queryPath}`;
        const finalExpanded = expandWithAncestors(nextExpandedBase, normPath);
        latestWorkspaceRef.current = {
          ownerSlug: slug,
          openTabs: prunedTabs,
          selectedPath: "",
          activeFolder: normPath,
          expanded: Array.from(finalExpanded),
        };
        setOpenTabs(prunedTabs);
        setActiveFolder(normPath);
        setSelectedPath("");
        setPane("files");
        setHighlightedLine(null);
        setJumpToPage(null);
        setExpanded(finalExpanded);
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            next.delete("path");
            next.delete("line");
            next.delete("page");
            next.set("dir", normPath);
            return next;
          },
          { replace: true }
        );
        return;
      }

      if (saved) {
        const validSelected =
          saved.selectedPath && filePathSet.has(saved.selectedPath)
            ? saved.selectedPath
            : prunedTabs[prunedTabs.length - 1] ?? "";
        const mergedTabs =
          validSelected && !prunedTabs.includes(validSelected)
            ? [...prunedTabs, validSelected]
            : prunedTabs;
        const parent = validSelected ? getParentDir(validSelected) : "";
        const validFolder = parent
          ? parent
          : saved.activeFolder && knownFolderPaths.has(saved.activeFolder)
            ? saved.activeFolder
            : "";
        latestWorkspaceRef.current = {
          ownerSlug: slug,
          openTabs: mergedTabs,
          selectedPath: validSelected,
          activeFolder: validFolder,
          expanded: Array.from(nextExpandedBase),
        };
        setOpenTabs(mergedTabs);
        setSelectedPath(validSelected);
        setExpanded(nextExpandedBase);
        setActiveFolder(validFolder);
        if (validSelected) {
          setPane("file");
          syncPathParam(validSelected);
        } else {
          setPane("files");
        }
        return;
      }

      // First-ever visit to this project with no saved state
      if (files.length > 0) {
        const initial = pickInitialFile(files);
        if (initial) {
          const parent = getParentDir(initial);
          latestWorkspaceRef.current = {
            ownerSlug: slug,
            openTabs: [initial],
            selectedPath: initial,
            activeFolder: parent || "",
            expanded: Array.from(nextExpandedBase),
          };
          setSelectedPath(initial);
          setOpenTabs([initial]);
          setPane("file");
          if (parent) setActiveFolder(parent);
          setExpanded(nextExpandedBase);
          return;
        }
      }
      latestWorkspaceRef.current = {
        ownerSlug: slug,
        openTabs: [],
        selectedPath: "",
        activeFolder: "",
        expanded: Array.from(nextExpandedBase),
      };
      setExpanded(nextExpandedBase);
      return;
    }

    if (queryDir && appliedQueryDirRef.current !== `${slug}:${queryDir}`) {
      appliedQueryDirRef.current = `${slug}:${queryDir}`;
      setActiveFolder(queryDir);
      setExpanded((prev) => expandWithAncestors(prev, queryDir));
      if (!queryPath) {
        setSelectedPath("");
        setHighlightedLine(null);
        setJumpToPage(null);
      }
      return;
    }

    if (queryPath && appliedQueryPathRef.current !== `${slug}:${queryPath}`) {
      if (filesQ.isPending) return;
      const normPath = normalizeRelDir(queryPath);
      if (knownFolderPaths.has(normPath)) {
        appliedQueryPathRef.current = `${slug}:${queryPath}`;
        setActiveFolder(normPath);
        setSelectedPath("");
        setHighlightedLine(null);
        setJumpToPage(null);
        setExpanded((prev) => expandWithAncestors(prev, normPath));
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            next.delete("path");
            next.delete("line");
            next.delete("page");
            next.set("dir", normPath);
            return next;
          },
          { replace: true }
        );
        return;
      }
      appliedQueryPathRef.current = `${slug}:${queryPath}`;
      setSelectedPath(queryPath);
      setHighlightedLine(queryLine);
      const pageKey = queryPage ? `${slug}:${queryPath}:${queryPage}` : "";
      appliedQueryPageRef.current = pageKey;
      setJumpToPage(queryPage ? { page: queryPage, seq: ++jumpSeqRef.current } : null);
      if (queryCommentId && appliedQueryCommentRef.current !== `${slug}:${queryCommentId}`) {
        appliedQueryCommentRef.current = `${slug}:${queryCommentId}`;
        setActiveCommentId(queryCommentId);
        setCommentsOpen(true);
      }
      setPane("file");
      setOpenTabs((tabs) => (tabs.includes(queryPath) ? tabs : [...tabs, queryPath]));
      const parent = getParentDir(queryPath);
      if (parent) {
        setActiveFolder(parent);
      }
      return;
    }
    if (queryPath && selectedPath === queryPath) {
      setHighlightedLine(queryLine);
      const pageKey = queryPage ? `${slug}:${queryPath}:${queryPage}` : "";
      if (pageKey !== appliedQueryPageRef.current) {
        appliedQueryPageRef.current = pageKey;
        setJumpToPage(queryPage ? { page: queryPage, seq: ++jumpSeqRef.current } : null);
      }
      if (queryCommentId && appliedQueryCommentRef.current !== `${slug}:${queryCommentId}`) {
        appliedQueryCommentRef.current = `${slug}:${queryCommentId}`;
        setActiveCommentId(queryCommentId);
        setCommentsOpen(true);
      }
    }
  }, [
    slug,
    files,
    filesQ.isPending,
    filesQ.isSuccess,
    knownFolderPaths,
    selectedPath,
    queryPath,
    queryDir,
    queryLine,
    queryPage,
    queryCommentId,
    setCommentsOpen,
    setSearchParams,
    syncPathParam,
  ]);

  const commentStatsByPath = useMemo(() => {
    const map: Record<string, CommentStats> = {};
    for (const c of allComments) {
      const cur = map[c.artifact_path] ?? { total: 0, open: 0, stale: 0 };
      cur.total += 1;
      if (c.status !== "resolved") cur.open += 1;
      if (c.stale_anchor) cur.stale += 1;
      map[c.artifact_path] = cur;
    }
    return map;
  }, [allComments]);

  const treeBuilt = useMemo(
    () =>
      buildFileTree(
        displayedFiles,
        artifactFilter === "all" ? directories : [],
        commentStatsByPath,
        { showHidden, sortMode }
      ),
    [displayedFiles, directories, artifactFilter, commentStatsByPath, showHidden, sortMode]
  );

  const filteredTree = useMemo(
    () => filterFileTree(treeBuilt.nodes, searchQuery),
    [treeBuilt.nodes, searchQuery]
  );

  const effectiveExpanded = useMemo(() => {
    if (!searchQuery.trim() && artifactFilter === "all") return expanded;
    const merged = new Set(expanded);
    if (artifactFilter !== "all") {
      for (const fp of treeBuilt.folderPaths) merged.add(fp);
    }
    for (const p of filteredTree.expandedPaths) merged.add(p);
    return merged;
  }, [expanded, filteredTree.expandedPaths, treeBuilt.folderPaths, searchQuery, artifactFilter]);

  const dirtyPaths = useMemo(() => {
    const dirty = new Set<string>();
    for (const [p, draftVal] of Object.entries(draftBuffers)) {
      if (savedBuffers[p] !== undefined && draftVal !== savedBuffers[p]) {
        dirty.add(p);
      }
    }
    return dirty;
  }, [draftBuffers, savedBuffers]);

  const selectFile = useCallback(
    (relPath: string) => {
      if (relPath === selectedPath) {
        setPane("file");
        return;
      }
      setSelectedPath(relPath);
      setPane("file");
      const parent = getParentDir(relPath);
      setActiveFolder(parent);
      syncPathParam(relPath);
      setPendingAnchor(null);
      setHighlightedLine(null);
      setJumpToPage(null);
      setActiveCommentId(null);
      setOpenTabs((tabs) => (tabs.includes(relPath) ? tabs : [...tabs, relPath]));
    },
    [selectedPath, syncPathParam]
  );

  const closeTabBatch = useCallback(
    async (toClose: string[]) => {
      if (toClose.length === 0) return;
      const dirtyInBatch = toClose.filter((p) => dirtyPaths.has(p));
      if (dirtyInBatch.length > 0) {
        const ok = await askToConfirm({
          title:
            dirtyInBatch.length === 1
              ? `Close ${getBaseName(dirtyInBatch[0])} with unsaved changes?`
              : `Close ${dirtyInBatch.length} files with unsaved changes?`,
          body: "Your unsaved edits in those tab(s) will be discarded.",
          confirmLabel: "Discard & Close",
          danger: true,
        });
        if (!ok) return;
      }
      const closeSet = new Set(toClose);
      const nextTabs = openTabs.filter((t) => !closeSet.has(t));
      setDraftBuffers((prev) => {
        const next = { ...prev };
        for (const p of dirtyInBatch) {
          if (savedBuffers[p] !== undefined) next[p] = savedBuffers[p];
          else delete next[p];
        }
        return next;
      });
      setOpenTabs(nextTabs);
      if (closeSet.has(selectedPath)) {
        const fallback = nextTabs[nextTabs.length - 1] ?? "";
        setSelectedPath(fallback);
        setPendingAnchor(null);
        setHighlightedLine(null);
        setJumpToPage(null);
        syncPathParam(fallback);
      }
    },
    [dirtyPaths, openTabs, savedBuffers, selectedPath, syncPathParam]
  );

  const closeTab = useCallback((relPath: string) => void closeTabBatch([relPath]), [closeTabBatch]);
  const closeOtherTabs = useCallback(
    (keepPath: string) => void closeTabBatch(openTabs.filter((t) => t !== keepPath)),
    [closeTabBatch, openTabs]
  );
  const closeTabsToRight = useCallback(
    (pivotPath: string) => {
      const idx = openTabs.indexOf(pivotPath);
      if (idx === -1) return;
      void closeTabBatch(openTabs.slice(idx + 1));
    },
    [closeTabBatch, openTabs]
  );
  const closeAllTabs = useCallback(() => void closeTabBatch([...openTabs]), [closeTabBatch, openTabs]);

  const revealInExplorer = useCallback((relPath: string) => {
    setSidebarOpen(true);
    setPane("files");
    const parent = getParentDir(relPath);
    setActiveFolder(parent);
    if (parent) {
      setExpanded((prev) => expandWithAncestors(prev, parent));
    }
    setArtifactFilter("all");
    setSearchQuery("");
  }, []);

  const saveM = useMutation({
    mutationFn: () =>
      studioApi.put(`/projects/${slug}/file`, {
        rel_path: selectedPath,
        content: draftBuffers[selectedPath] ?? "",
      }),
    onSuccess: () => {
      setSavedBuffers((prev) => ({ ...prev, [selectedPath]: draftBuffers[selectedPath] ?? "" }));
      pushToast(`Saved ${selectedPath}`);
      void qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const handleCopyText = useCallback((text: string, label: string) => {
    void copyToClipboard(text, { silent: true }).then((res) => {
      if (res.ok) pushToast(`${label} copied`);
      else pushToast("Copy failed", "destructive");
    });
  }, []);

  const handleCreateFile = async (relPath: string) => {
    try {
      await studioApi.put(`/projects/${slug}/file`, { rel_path: relPath, content: "" });
      pushToast(`Created ${relPath}`);
      await qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
      setSavedBuffers((prev) => ({ ...prev, [relPath]: "" }));
      setDraftBuffers((prev) => ({ ...prev, [relPath]: "" }));
      selectFile(relPath);
    } catch (e) {
      pushToast((e as Error).message, "destructive");
    }
  };

  const handleCreateFolder = async (relPath: string) => {
    try {
      await studioApi.post(`/projects/${slug}/folders`, { rel_path: relPath });
      pushToast(`Created folder ${relPath}`);
      setExpanded((prev) => expandWithAncestors(prev, relPath));
      await qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
    } catch (e) {
      pushToast((e as Error).message, "destructive");
    }
  };

  const handleMovePath = async (fromPath: string, toPath: string) => {
    try {
      await studioApi.post(`/projects/${slug}/file-move`, { from_path: fromPath, to_path: toPath });
      pushToast(`Moved to ${toPath}`);
      setOpenTabs((tabs) =>
        tabs.map((t) =>
          t === fromPath ? toPath : t.startsWith(`${fromPath}/`) ? `${toPath}${t.slice(fromPath.length)}` : t
        )
      );
      if (selectedPath === fromPath) {
        setSelectedPath(toPath);
        syncPathParam(toPath);
      } else if (selectedPath.startsWith(`${fromPath}/`)) {
        const nextP = `${toPath}${selectedPath.slice(fromPath.length)}`;
        setSelectedPath(nextP);
        syncPathParam(nextP);
      }
      await qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
      await qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
    } catch (e) {
      pushToast((e as Error).message, "destructive");
    }
  };

  const handleDeletePath = async (relPath: string, isFolder: boolean) => {
    try {
      await studioApi.del(
        `/projects/${slug}/file?path=${encodeURIComponent(relPath)}${isFolder ? "&recursive=true" : ""}`
      );
      pushToast(`Deleted ${relPath}`);
      setOpenTabs((tabs) =>
        tabs.filter((t) => t !== relPath && !t.startsWith(`${relPath}/`))
      );
      if (selectedPath === relPath || selectedPath.startsWith(`${relPath}/`)) {
        setSelectedPath("");
        syncPathParam("");
      }
      await qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
      await qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
    } catch (e) {
      pushToast((e as Error).message, "destructive");
    }
  };

  const handleUploadFiles = async (fileList: FileList, dirPath: string) => {
    let lastUploaded = "";
    let uploadedCount = 0;
    const total = fileList.length;
    for (const file of Array.from(fileList)) {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("dir_path", dirPath);
      try {
        const res = await studioApi.post<{ rel_path: string }>(`/projects/${slug}/file-upload`, fd);
        lastUploaded = res.rel_path;
        uploadedCount += 1;
      } catch (e) {
        pushToast(`Upload failed (${file.name}): ${(e as Error).message}`, "destructive");
      }
    }
    if (uploadedCount > 0) {
      pushToast(
        uploadedCount === total
          ? `Uploaded ${plural(uploadedCount, "file")}${dirPath ? ` to ${dirPath}/` : ""}`
          : `Uploaded ${uploadedCount}/${plural(total, "file")}${dirPath ? ` to ${dirPath}/` : ""}`
      );
      await qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
      if (lastUploaded) selectFile(lastUploaded);
    }
  };

  const commentM = useMutation({
    mutationFn: ({ body, severity }: { body: string; severity: string }) =>
      studioApi.post<{ comment: CommentItem }>(`/projects/${slug}/comments`, {
        artifact_path: selectedPath,
        artifact_kind:
          selectedKind === "image"
            ? "image"
            : selectedKind === "pdf"
              ? "pdf"
              : selectedKind === "csv"
                ? "table"
                : "text",
        anchor: serializePendingAnchor(pendingAnchor),
        body,
        severity,
      }),
    onSuccess: () => {
      pushToast("Comment added");
      setPendingAnchor(null);
      void qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const lastHeartbeatRef = useRef<number>(0);

  const handleReply = async (id: string, body: string) => {
    try {
      await studioApi.post(`/comments/${id}/reply`, { body });
      await qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
    } catch (e) {
      pushToast(e instanceof Error ? e.message : "Failed to post reply", "destructive");
    }
  };

  const handleEditComment = async (id: string, payload: { body: string; severity: string }) => {
    try {
      await studioApi.patch(`/comments/${id}`, payload);
      pushToast("Comment updated");
      await qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
    } catch (e) {
      pushToast(e instanceof Error ? e.message : "Failed to update comment", "destructive");
    }
  };

  const handleDeleteComment = async (id: string) => {
    try {
      await studioApi.del(`/comments/${id}`);
      pushToast("Comment deleted");
      if (activeCommentId === id) setActiveCommentId(null);
      await qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
    } catch (e) {
      pushToast(e instanceof Error ? e.message : "Failed to delete comment", "destructive");
    }
  };

  const handleToggleStatus = async (id: string, nextStatus: "open" | "resolved") => {
    try {
      await studioApi.patch(`/comments/${id}`, { status: nextStatus });
      await qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
    } catch (e) {
      pushToast(e instanceof Error ? e.message : "Failed to update comment", "destructive");
    }
  };

  const startResize = (startEvent: React.MouseEvent) => {
    startEvent.preventDefault();
    const startX = startEvent.clientX;
    const startW = sidebarWidth;
    const onMove = (ev: MouseEvent) => {
      setSidebarWidth(clampSidebarWidth(startW + (ev.clientX - startX)));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const resizeWithKeys = (e: React.KeyboardEvent) => {
    const next = {
      ArrowLeft: sidebarWidth - 16,
      ArrowRight: sidebarWidth + 16,
      Home: MIN_SIDEBAR_WIDTH,
      End: MAX_SIDEBAR_WIDTH,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setSidebarWidth(clampSidebarWidth(next));
  };

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    } catch {
      /* ignore */
    }
  }, [sidebarWidth]);

  const rawUrl = `/api/v1/studio/projects/${slug}/file-raw?path=${encodeURIComponent(selectedPath)}`;
  const downloadUrlFor = useCallback(
    (relPath: string) =>
      `/api/v1/studio/projects/${slug}/file-raw?path=${encodeURIComponent(relPath)}&download=1`,
    [slug]
  );
  const fileComments = useMemo(
    () => allComments.filter((c) => c.artifact_path === selectedPath),
    [allComments, selectedPath]
  );
  const commentsOpen =
    commentsPref === "open"
      ? true
      : commentsPref === "closed"
        ? false
        : fileComments.length > 0 || Boolean(pendingAnchor) || Boolean(searchParams.get("comment"));

  const switcherMatches = useMemo(() => {
    const q = switcherQuery.trim().toLowerCase();
    if (!q) return files.slice(0, 40);
    const scored: Array<{ file: FileEntry; score: number }> = [];
    for (const f of files) {
      const p = f.path.toLowerCase();
      const base = p.split("/").pop() ?? p;
      if (base === q) {
        scored.push({ file: f, score: 100 });
        continue;
      }
      if (base.startsWith(q)) {
        scored.push({ file: f, score: 80 });
        continue;
      }
      if (p.includes(q)) {
        scored.push({ file: f, score: 60 });
        continue;
      }
      let qi = 0;
      for (let pi = 0; pi < p.length && qi < q.length; pi++) {
        if (p[pi] === q[qi]) qi++;
      }
      if (qi === q.length) {
        scored.push({ file: f, score: 20 - Math.min(19, p.length / 10) });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path));
    return scored.slice(0, 40).map((s) => s.file);
  }, [files, switcherQuery]);

  const paneProps = (id: Pane) =>
    narrow
      ? {
          role: "tabpanel",
          id: `files-pane-${id}`,
          "aria-labelledby": `files-tab-${id}`,
          className: pane === id ? "flex min-w-0 flex-1" : "hidden",
        }
      : { className: "contents" };

  return (
    <div
      ref={pageRef}
      data-narrow={narrow || undefined}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {/* Accessible heading kept without spending an extra desktop header bar (Point #20) */}
      <h1 className="sr-only">Files &amp; Comments</h1>

      {/* Narrow-screen pane switcher bar (hidden on desktop to maximize reading height) */}
      {narrow && (
        <>
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-2.5">
            <PaneSwitch
              pane={pane}
              onChange={setPane}
              fileName={selectedPath}
              commentCount={fileComments.length}
            />
            <button
              type="button"
              title="Quick open file"
              aria-label="Quick open file"
              onClick={() => {
                setSwitcherQuery("");
                setSwitcherIdx(0);
                setSwitcherOpen(true);
              }}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          {pane !== "files" && (
            <div className="flex shrink-0 justify-end border-b border-border bg-card px-3 py-1">
              {pane === "file" ? (
                <AgentPromptButton
                  prompt={agentPrompts.explainVisually(slug ?? "")}
                  label="Visual Brief"
                  variant="secondary"
                  size="xs"
                />
              ) : (
                <AgentPromptButton
                  prompt={agentPrompts.reviewComments(slug ?? "")}
                  label="Review Open Comments"
                  size="xs"
                />
              )}
            </div>
          )}
        </>
      )}

      {(filesQ.isError || allCommentsQ.isError) && (
        <div className="shrink-0 px-3 py-1.5">
          <QueryErrorState
            compact
            title={filesQ.isError ? "Could not load project file list" : "Could not load comments"}
            error={filesQ.isError ? filesQ.error : allCommentsQ.error}
            onRetry={() => {
              if (filesQ.isError) void filesQ.refetch();
              if (allCommentsQ.isError) void allCommentsQ.refetch();
            }}
          />
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {(sidebarOpen || narrow) && (
          <div {...paneProps("files")}>
            <FileTreeSidebar
              width={narrow ? "100%" : sidebarWidth}
              rootPath={rootPath}
              nodes={filteredTree.nodes}
              allFolderPaths={treeBuilt.folderPaths}
              visibleFileCount={treeBuilt.visibleFileCount}
              hiddenCount={treeBuilt.hiddenCount}
              isLoading={filesQ.isPending}
              selectedPath={selectedPath}
              activeFolder={activeFolder}
              showHidden={showHidden}
              sortMode={sortMode}
              searchQuery={searchQuery}
              artifactFilter={artifactFilter}
              briefCount={briefCount}
              figureCount={figureCount}
              expanded={effectiveExpanded}
              onSelectFolder={setActiveFolder}
              onSearchChange={setSearchQuery}
              onArtifactFilterChange={setArtifactFilter}
              onToggleHidden={() => setShowHidden((h) => !h)}
              onSortModeChange={setSortMode}
              onToggleFolder={(path) => {
                setExpanded((prev) => {
                  const next = new Set(prev);
                  if (next.has(path)) next.delete(path);
                  else next.add(path);
                  return next;
                });
              }}
              onExpandAll={() => setExpanded(new Set(treeBuilt.folderPaths))}
              onCollapseAll={() => setExpanded(new Set())}
              onSelectFile={selectFile}
              onRefresh={() => {
                void qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
                void qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
              }}
              onCreateFile={handleCreateFile}
              onCreateFolder={handleCreateFolder}
              onMovePath={handleMovePath}
              onDeletePath={handleDeletePath}
              onUploadFiles={handleUploadFiles}
              onCopyText={handleCopyText}
              downloadUrlFor={downloadUrlFor}
            />
            {!narrow && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize file explorer"
                aria-valuenow={sidebarWidth}
                aria-valuemin={MIN_SIDEBAR_WIDTH}
                aria-valuemax={MAX_SIDEBAR_WIDTH}
                tabIndex={0}
                onKeyDown={resizeWithKeys}
                onMouseDown={startResize}
                className="w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-primary/40 focus-visible:bg-primary focus-visible:outline-none active:bg-primary/60"
              />
            )}
          </div>
        )}

        <div {...paneProps("file")}>
          {!skipTextFetch && fileQ.isError && Boolean(selectedPath) ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="w-full max-w-md">
                <QueryErrorState
                  title={`Could not load "${getBaseName(selectedPath)}"`}
                  error={fileQ.error}
                  fallback="Editing is paused so your saved file is not overwritten."
                  onRetry={() => void fileQ.refetch()}
                />
              </div>
            </div>
          ) : (
            <EditorWorkbench
              projectSlug={slug}
              rootPath={rootPath}
              openTabs={openTabs}
              selectedPath={selectedPath}
              activeFolder={activeFolder}
              isSymlink={Boolean(selectedEntry?.is_symlink)}
              isLinkedExternal={Boolean(
                selectedEntry?.is_linked_external || fileQ.data?.is_linked_external
              )}
              fileData={fileQ.data?.path === selectedPath ? fileQ.data : undefined}
              isLoadingFile={!skipTextFetch && fileQ.isPending && Boolean(selectedPath)}
              editorText={draftBuffers[selectedPath] ?? ""}
              dirtyPaths={dirtyPaths}
              saving={saveM.isPending}
              typingLockActive={typingLockActive}
              comments={fileComments}
              pendingAnchor={pendingAnchor}
              highlightedLine={highlightedLine}
              jumpToPage={jumpToPage}
              activeCommentId={activeCommentId}
              commentsOpen={commentsOpen && !narrow}
              sidebarOpen={sidebarOpen}
              narrow={narrow}
              rawUrl={rawUrl}
              downloadUrl={selectedPath ? downloadUrlFor(selectedPath) : "#"}
              onSelectTab={(p) => {
                setGraphMode(false);
                selectFile(p);
              }}
              graphMode={graphMode}
              onToggleGraphMode={() => {
                setGraphMode((prev) => {
                  const next = !prev;
                  setSearchParams(
                    (sp) => {
                      const out = new URLSearchParams(sp);
                      if (next) out.set("view", "graph");
                      else out.delete("view");
                      return out;
                    },
                    { replace: true }
                  );
                  return next;
                });
              }}
              graphContent={
                slug ? (
                  <ProjectKnowledgeGraph
                    slug={slug}
                    selectedPath={selectedPath}
                    onOpenFile={(relPath) => {
                      setGraphMode(false);
                      setSearchParams(
                        (sp) => {
                          const out = new URLSearchParams(sp);
                          out.delete("view");
                          out.set("path", relPath);
                          return out;
                        },
                        { replace: true }
                      );
                      selectFile(relPath);
                    }}
                  />
                ) : null
              }
              onCloseTab={closeTab}
              onCloseOtherTabs={closeOtherTabs}
              onCloseTabsToRight={closeTabsToRight}
              onCloseAllTabs={closeAllTabs}
              onRevealInExplorer={revealInExplorer}
              onOpenQuickOpen={() => {
                setSwitcherQuery("");
                setSwitcherIdx(0);
                setSwitcherOpen(true);
              }}
              onToggleSidebar={() => setSidebarOpen((o) => !o)}
              onEditorChange={(val) => {
                if (!selectedPath) return;
                if (!skipTextFetch && (fileQ.isError || fileQ.isPending)) return;
                if (selectedEntry?.is_linked_external || fileQ.data?.is_linked_external) return;
                setDraftBuffers((prev) => ({ ...prev, [selectedPath]: val }));
                if (slug) {
                  setTypingLockActive(true);
                  if (lockTimerRef.current !== null) window.clearTimeout(lockTimerRef.current);
                  lockTimerRef.current = window.setTimeout(() => setTypingLockActive(false), 8000);
                  const nowMs = Date.now();
                  if (nowMs - lastHeartbeatRef.current >= 3000) {
                    lastHeartbeatRef.current = nowMs;
                    void studioApi
                      .post(`/projects/${slug}/typing-heartbeat`, { rel_path: selectedPath })
                      .catch(() => {});
                  }
                }
              }}
              onSave={() => {
                if (!skipTextFetch && (fileQ.isError || fileQ.isPending)) return;
                saveM.mutate();
              }}
              onDiscard={() => {
                if (!selectedPath) return;
                setDraftBuffers((prev) => ({
                  ...prev,
                  [selectedPath]: savedBuffers[selectedPath] ?? "",
                }));
              }}
              onAnchorSelect={(anchor) => {
                setPendingAnchor(anchor);
                showComments();
              }}
              onFocusComment={(id) => {
                setActiveCommentId(id);
                showComments();
              }}
              onCopyText={handleCopyText}
              onToggleComments={() => (narrow ? setPane("comments") : setCommentsOpen(!commentsOpen))}
              onUploadFiles={handleUploadFiles}
            />
          )}
        </div>

        {(commentsOpen || narrow) && (
          <div {...paneProps("comments")}>
            <CommentsInspector
              key={slug ?? ""}
              slug={slug ?? ""}
              selectedPath={selectedPath}
              allComments={allComments}
              pendingAnchor={pendingAnchor}
              activeCommentId={activeCommentId}
              submitting={commentM.isPending}
              onClearAnchors={() => setPendingAnchor(null)}
              onSubmitComment={async ({ body, severity }) => {
                await commentM.mutateAsync({ body, severity });
              }}
              onEditComment={handleEditComment}
              onDeleteComment={handleDeleteComment}
              onReply={handleReply}
              onToggleStatus={handleToggleStatus}
              onJumpToComment={(c) => {
                if (c.artifact_path !== selectedPath) {
                  selectFile(c.artifact_path);
                }
                const targetLine =
                  typeof c.anchor?.line_start === "number" && c.anchor.line_start > 0
                    ? c.anchor.line_start
                    : null;
                const targetPage =
                  typeof c.anchor?.page === "number" && c.anchor.page > 0
                    ? c.anchor.page
                    : null;
                if (targetLine) setHighlightedLine(targetLine);
                if (targetPage) setJumpToPage({ page: targetPage, seq: ++jumpSeqRef.current });
                setPane("file");
                setActiveCommentId(c.id);
              }}
            />
          </div>
        )}
      </div>

      {/* Cmd/Ctrl+P Quick File Switcher Overlay */}
      {switcherOpen && (
        <div
          ref={switcherRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Quick file switcher"
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[12vh] backdrop-blur-[1px] focus:outline-none"
          onClick={() => setSwitcherOpen(false)}
        >
          <div
            className="w-full max-w-lg overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-border px-3">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <input
                data-autofocus
                aria-label="File name or path"
                value={switcherQuery}
                onChange={(e) => {
                  setSwitcherQuery(e.target.value);
                  setSwitcherIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSwitcherIdx((i) => Math.min(Math.max(0, switcherMatches.length - 1), i + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSwitcherIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const picked = switcherMatches[switcherIdx] ?? switcherMatches[0];
                    if (picked) {
                      selectFile(picked.path);
                      setSwitcherOpen(false);
                    }
                  }
                }}
                placeholder="Type a filename or path to open..."
                className="h-11 w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
              <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                ESC
              </kbd>
            </div>
            <div className="max-h-[320px] overflow-y-auto p-1.5">
              {switcherMatches.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  No workspace files match &ldquo;{switcherQuery}&rdquo;.
                </p>
              ) : (
                switcherMatches.map((f, idx) => {
                  const active = idx === switcherIdx;
                  return (
                    <button
                      key={f.path}
                      type="button"
                      onMouseEnter={() => setSwitcherIdx(idx)}
                      onClick={() => {
                        selectFile(f.path);
                        setSwitcherOpen(false);
                      }}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors",
                        active ? "bg-accent text-accent-foreground" : "text-foreground"
                      )}
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate font-mono">{f.path}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

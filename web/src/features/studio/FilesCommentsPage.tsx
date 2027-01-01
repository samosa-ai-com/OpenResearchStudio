import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, FileText, MessageSquare, MessageSquarePlus, PanelLeft, Search } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { plural } from "@/lib/labels";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { formatShortcut, isPrimaryModEvent } from "@/lib/shortcuts";
import { useDialog } from "@/lib/useDialog";
import { useNarrow } from "@/lib/useNarrow";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { CommentsInspector } from "./files/CommentsInspector";
import { EditorWorkbench, type FileDetailResponse } from "./files/EditorWorkbench";
import { FileTreeSidebar } from "./files/FileTreeSidebar";
import { PaneSwitch, type Pane } from "./files/PaneSwitch";
import {
  buildFileTree,
  classifyFile,
  filterFileTree,
  getParentDir,
  pickInitialFile,
  type CommentStats,
  type DirEntry,
  type FileEntry,
  type SortMode,
} from "./files/fileTreeUtils";
import { studioApi, type CommentItem } from "./studioApi";

const SIDEBAR_WIDTH_KEY = "ors.explorer.width";
const SIDEBAR_OPEN_KEY = "ors.explorer.open";
const COMMENTS_OPEN_KEY = "ors.comments.open";
const DEFAULT_SIDEBAR_WIDTH = 292;
const MIN_SIDEBAR_WIDTH = 250;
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
  const [commentsOpen, setCommentsOpen] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(COMMENTS_OPEN_KEY);
      if (saved === "false") return false;
    } catch {
      /* ignore */
    }
    return true;
  });
  const [activeFolder, setActiveFolder] = useState<string>("");

  const pageRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(pageRef, THREE_PANES_WIDTH);
  const [pane, setPane] = useState<Pane>(() => (searchParams.get("path") ? "file" : "files"));
  // The control that was used may be in the pane that just went away.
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

  useEffect(() => {
    try {
      window.localStorage.setItem(COMMENTS_OPEN_KEY, String(commentsOpen));
    } catch {
      /* ignore */
    }
  }, [commentsOpen]);
  const [showHidden, setShowHidden] = useState(false);
  const [sortMode, setSortMode] = useState<SortMode>("name");
  const [searchQuery, setSearchQuery] = useState("");
  const [artifactFilter, setArtifactFilter] = useState<"all" | "briefs" | "figures">("all");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [draftBuffers, setDraftBuffers] = useState<Record<string, string>>({});
  const [savedBuffers, setSavedBuffers] = useState<Record<string, string>>({});

  const [pendingPin, setPendingPin] = useState<{ x_pct: number; y_pct: number } | null>(null);
  const [pendingLineAnchor, setPendingLineAnchor] = useState<number | null>(null);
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

  const prevSlugRef = useRef<string | undefined>(slug);
  useEffect(() => {
    if (prevSlugRef.current === slug) return;
    prevSlugRef.current = slug;
    if (lockTimerRef.current !== null) {
      window.clearTimeout(lockTimerRef.current);
      lockTimerRef.current = null;
    }
    appliedQueryDirRef.current = "";
    appliedQueryPathRef.current = "";
    autoExpandedSlugRef.current = "";
    setOpenTabs([]);
    setSelectedPath("");
    setDraftBuffers({});
    setSavedBuffers({});
    setPendingPin(null);
    setPendingLineAnchor(null);
    setActiveCommentId(null);
    setTypingLockActive(false);
    setSearchQuery("");
    setArtifactFilter("all");
    setExpanded(new Set());
    setSwitcherOpen(false);
    setSwitcherQuery("");
    setSwitcherIdx(0);
    setActiveFolder("");
    setPane("files");
  }, [slug]);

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

  useEffect(() => {
    if (artifactFilter === "briefs" && briefCount === 0) setArtifactFilter("all");
    else if (artifactFilter === "figures" && figureCount === 0) setArtifactFilter("all");
  }, [artifactFilter, briefCount, figureCount]);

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
    enabled: Boolean(slug && selectedPath && !skipTextFetch && !filesQ.isPending),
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

  // Deep-link ?dir=... and ?path=... sync and smart initial file selection
  const queryDir = normalizeRelDir(searchParams.get("dir") ?? "");
  const queryPath = searchParams.get("path") ?? "";
  useEffect(() => {
    if (!slug) return;

    if (queryDir && appliedQueryDirRef.current !== `${slug}:${queryDir}`) {
      appliedQueryDirRef.current = `${slug}:${queryDir}`;
      setActiveFolder(queryDir);
      setExpanded((prev) => expandWithAncestors(prev, queryDir));
      if (!queryPath) {
        setSelectedPath("");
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
        setExpanded((prev) => expandWithAncestors(prev, normPath));
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            next.delete("path");
            next.set("dir", normPath);
            return next;
          },
          { replace: true }
        );
        return;
      }
      appliedQueryPathRef.current = `${slug}:${queryPath}`;
      setSelectedPath(queryPath);
      setPane("file");
      setOpenTabs((tabs) => (tabs.includes(queryPath) ? tabs : [...tabs, queryPath]));
      const parent = getParentDir(queryPath);
      if (parent) {
        setActiveFolder(parent);
        setExpanded((prev) => expandWithAncestors(prev, parent));
      }
      return;
    }
    if (files.length === 0) return;
    if (!selectedPath && !queryPath && !queryDir) {
      const initial = pickInitialFile(files);
      if (initial) {
        setSelectedPath(initial);
        setOpenTabs([initial]);
        const parent = getParentDir(initial);
        if (parent) setActiveFolder(parent);
      }
    }
    if (autoExpandedSlugRef.current !== slug) {
      const topFolders = new Set<string>();
      for (const f of files) {
        const first = f.path.split("/")[0];
        if (f.path.includes("/") && first && !first.startsWith(".")) {
          topFolders.add(first);
        }
      }
      setExpanded((prev) => {
        const merged = new Set(topFolders);
        for (const p of prev) merged.add(p);
        if (queryDir) return expandWithAncestors(merged, queryDir);
        return merged;
      });
      autoExpandedSlugRef.current = slug;
    }
  }, [slug, files, filesQ.isPending, knownFolderPaths, selectedPath, queryPath, queryDir, setSearchParams]);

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

  const selectFile = useCallback((relPath: string) => {
    setSelectedPath(relPath);
    setPane("file");
    if (slug) appliedQueryPathRef.current = `${slug}:${relPath}`;
    const parent = getParentDir(relPath);
    setActiveFolder(parent);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("dir");
      next.set("path", relPath);
      return next;
    }, { replace: true });
    setPendingPin(null);
    setPendingLineAnchor(null);
    setActiveCommentId(null);
    setOpenTabs((tabs) => (tabs.includes(relPath) ? tabs : [...tabs, relPath]));
    if (parent) {
      setExpanded((prev) => expandWithAncestors(prev, parent));
    }
  }, [slug, setSearchParams]);

  const closeTab = useCallback(
    (relPath: string) => {
      setOpenTabs((tabs) => {
        const next = tabs.filter((t) => t !== relPath);
        if (selectedPath === relPath) {
          setSelectedPath(next[next.length - 1] ?? "");
          setPendingPin(null);
          setPendingLineAnchor(null);
        }
        return next;
      });
    },
    [selectedPath]
  );

  const saveM = useMutation({
    mutationFn: () =>
      studioApi.put(`/projects/${slug}/file`, {
        rel_path: selectedPath,
        content: draftBuffers[selectedPath] ?? "",
      }),
    onSuccess: () => {
      const savedContent = draftBuffers[selectedPath] ?? "";
      setSavedBuffers((prev) => ({ ...prev, [selectedPath]: savedContent }));
      pushToast(`Saved ${selectedPath}`);
      void qc.invalidateQueries({ queryKey: ["studio", "file", slug, selectedPath] });
      void qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const handleCopyText = useCallback((text: string, label: string) => {
    void copyToClipboard(text, { label });
  }, []);

  const copyPrompt = useCallback(async (prompt: string) => {
    let ok = false;
    try {
      ok = (await copyToClipboard(prompt, { silent: true })).ok;
    } catch {
      ok = false;
    }
    pushToast(
      ok ? "Copied. Paste it into your agent." : "Could not copy",
      ok ? "default" : "destructive"
    );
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
      pushToast(`Created folder ${relPath}/`);
      await qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
      setExpanded((prev) => new Set([...prev, relPath]));
    } catch (e) {
      pushToast((e as Error).message, "destructive");
    }
  };

  const handleMovePath = async (fromPath: string, toPath: string) => {
    try {
      await studioApi.post(`/projects/${slug}/file-move`, {
        from_path: fromPath,
        to_path: toPath,
      });
      pushToast(`Moved ${fromPath} → ${toPath}`);
      const rekeyBuffers = (prev: Record<string, string>) => {
        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (k === fromPath) next[toPath] = v;
          else if (k.startsWith(`${fromPath}/`)) next[`${toPath}${k.slice(fromPath.length)}`] = v;
          else if (k !== toPath && !k.startsWith(`${toPath}/`)) next[k] = v;
        }
        return next;
      };
      setSavedBuffers(rekeyBuffers);
      setDraftBuffers(rekeyBuffers);
      setOpenTabs((tabs) =>
        tabs.map((t) =>
          t === fromPath ? toPath : t.startsWith(`${fromPath}/`) ? `${toPath}${t.slice(fromPath.length)}` : t
        )
      );
      if (selectedPath === fromPath) {
        setSelectedPath(toPath);
      } else if (selectedPath.startsWith(`${fromPath}/`)) {
        setSelectedPath(`${toPath}${selectedPath.slice(fromPath.length)}`);
      }
      await qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
      await qc.invalidateQueries({ queryKey: ["studio", "file", slug] });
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
      const dropBuffers = (prev: Record<string, string>) => {
        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (k !== relPath && !k.startsWith(`${relPath}/`)) next[k] = v;
        }
        return next;
      };
      setSavedBuffers(dropBuffers);
      setDraftBuffers(dropBuffers);
      setOpenTabs((tabs) =>
        tabs.filter((t) => t !== relPath && !t.startsWith(`${relPath}/`))
      );
      if (selectedPath === relPath || selectedPath.startsWith(`${relPath}/`)) {
        setSelectedPath("");
      }
      await qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
      await qc.invalidateQueries({ queryKey: ["studio", "file", slug] });
      await qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
    } catch (e) {
      pushToast((e as Error).message, "destructive");
    }
  };

  const handleUploadFiles = async (fileList: FileList, dirPath: string) => {
    let lastUploaded = "";
    let uploadedCount = 0;
    const uploadedPaths: string[] = [];
    const total = fileList.length;
    for (const file of Array.from(fileList)) {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("dir_path", dirPath);
      try {
        const res = await studioApi.post<{ rel_path: string }>(`/projects/${slug}/file-upload`, fd);
        lastUploaded = res.rel_path;
        uploadedPaths.push(res.rel_path);
        uploadedCount += 1;
      } catch (e) {
        pushToast(`Upload failed (${file.name}): ${(e as Error).message}`, "destructive");
      }
    }
    if (uploadedCount > 0) {
      const uploadedSet = new Set(uploadedPaths);
      const dropUploaded = (prev: Record<string, string>) => {
        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (!uploadedSet.has(k)) next[k] = v;
        }
        return next;
      };
      setSavedBuffers(dropUploaded);
      setDraftBuffers(dropUploaded);
      const where = dirPath ? ` to ${dirPath}/` : "";
      pushToast(
        uploadedCount === total
          ? `Added ${plural(uploadedCount, "file")}${where}`
          : `Added ${uploadedCount} of ${plural(total, "file")}${where}`
      );
      await qc.invalidateQueries({ queryKey: ["studio", "files", slug] });
      await qc.invalidateQueries({ queryKey: ["studio", "file", slug] });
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
        anchor: pendingPin
          ? { x_pct: pendingPin.x_pct, y_pct: pendingPin.y_pct, w_pct: 4, h_pct: 4 }
          : { line_start: pendingLineAnchor ?? 1 },
        body,
        severity,
      }),
    onSuccess: () => {
      pushToast("Comment added");
      setPendingPin(null);
      setPendingLineAnchor(null);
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
      throw e;
    }
  };

  const handleToggleStatus = async (id: string, nextStatus: "open" | "resolved") => {
    try {
      await studioApi.patch(`/comments/${id}`, { status: nextStatus });
      await qc.invalidateQueries({ queryKey: ["studio", "comments", slug] });
    } catch (e) {
      pushToast(e instanceof Error ? e.message : "Failed to update comment", "destructive");
      throw e;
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
      // Subsequence fuzzy match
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

  // Hidden, not removed: a half-written comment is still there after a look at the file.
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
      {/* Slim Workbench Top Bar */}
      <div className="relative z-20 flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4">
        {narrow ? (
          <>
            <h1
              data-focus="page"
              tabIndex={-1}
              className="sr-only focus:outline-none"
            >
              Files &amp; Comments
            </h1>
            <PaneSwitch
              pane={pane}
              onChange={setPane}
              fileName={selectedPath}
              commentCount={fileComments.length}
            />
          </>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              title={sidebarOpen ? "Collapse explorer" : "Expand explorer"}
              aria-label={sidebarOpen ? "Collapse explorer" : "Expand explorer"}
              onClick={() => setSidebarOpen((o) => !o)}
              className={cn(
                "rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                sidebarOpen && "text-foreground"
              )}
            >
              <PanelLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <h1
              data-focus="page"
              tabIndex={-1}
              className="truncate text-sm font-semibold tracking-tight text-foreground focus:outline-none"
            >
              Files &amp; Comments
            </h1>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            title={`Quick open file (${formatShortcut("P")})`}
            aria-label="Quick open file"
            onClick={() => {
              setSwitcherQuery("");
              setSwitcherIdx(0);
              setSwitcherOpen(true);
            }}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Quick Open</span>
            <kbd className="hidden rounded border border-border bg-muted px-1 py-0 text-xs font-medium sm:inline">
              {formatShortcut("P")}
            </kbd>
          </button>
          <ActionsMenu
            label="Ask your agent"
            text={narrow ? undefined : "Ask your agent"}
            actions={[
              {
                label: "Go through the open comments",
                Icon: MessageSquare,
                onSelect: () => void copyPrompt(agentPrompts.reviewComments(slug ?? "")),
              },
              {
                label: "Comment on this file",
                Icon: MessageSquarePlus,
                disabled: !selectedPath,
                onSelect: () =>
                  void copyPrompt(agentPrompts.addComment(slug ?? "", selectedPath || undefined)),
              },
              {
                label: "Make a visual summary",
                Icon: Eye,
                onSelect: () => void copyPrompt(agentPrompts.explainVisually(slug ?? "")),
              },
            ]}
          />
        </div>
      </div>

      {/* The wrappers take no part in the layout while all three panes fit. */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {(sidebarOpen || narrow) && (
          <div {...paneProps("files")}>
            <FileTreeSidebar
              width={narrow ? "100%" : sidebarWidth}
              rootPath={rootPath}
              nodes={filteredTree.nodes}
              allFolderPaths={treeBuilt.folderPaths}
              isLoading={filesQ.isPending}
              filesError={filesQ.isError ? filesQ.error : null}
              onRetryFiles={() => void filesQ.refetch()}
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
          <EditorWorkbench
            projectSlug={slug}
            rootPath={rootPath}
            openTabs={openTabs}
            selectedPath={selectedPath}
            activeFolder={activeFolder}
            isSymlink={Boolean(selectedEntry?.is_symlink)}
            fileData={fileQ.data?.path === selectedPath ? fileQ.data : undefined}
            isLoadingFile={!skipTextFetch && fileQ.isPending && Boolean(selectedPath)}
            fileError={!skipTextFetch && fileQ.isError ? fileQ.error : null}
            onRetryFile={() => void fileQ.refetch()}
            editorText={draftBuffers[selectedPath] ?? ""}
            dirtyPaths={dirtyPaths}
            saving={saveM.isPending}
            typingLockActive={typingLockActive}
            comments={fileComments}
            pendingPin={pendingPin}
            pendingLineAnchor={pendingLineAnchor}
            activeCommentId={activeCommentId}
            commentsOpen={commentsOpen && !narrow}
            rawUrl={rawUrl}
            downloadUrl={selectedPath ? downloadUrlFor(selectedPath) : "#"}
            onSelectTab={selectFile}
            onCloseTab={closeTab}
            onEditorChange={(val) => {
              if (!selectedPath) return;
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
            onSave={() => saveM.mutate()}
            onDiscard={() => {
              if (!selectedPath) return;
              setDraftBuffers((prev) => ({ ...prev, [selectedPath]: savedBuffers[selectedPath] ?? "" }));
            }}
            onImagePinClick={(pin) => {
              setPendingPin(pin);
              setPendingLineAnchor(null);
              showComments();
            }}
            onLineAnchorClick={(line) => {
              setPendingLineAnchor(line);
              setPendingPin(null);
              showComments();
            }}
            onFocusComment={(id) => {
              setActiveCommentId(id);
              showComments();
            }}
            onCopyText={handleCopyText}
            onToggleComments={() => (narrow ? setPane("comments") : setCommentsOpen((o) => !o))}
            onUploadFiles={handleUploadFiles}
          />
        </div>

        {(commentsOpen || narrow) && (
          <div {...paneProps("comments")}>
            <CommentsInspector
              key={slug ?? ""}
              selectedPath={selectedPath}
              allComments={allComments}
              pendingPin={pendingPin}
              pendingLineAnchor={pendingLineAnchor}
              activeCommentId={activeCommentId}
              submitting={commentM.isPending}
              onClearAnchors={() => {
                setPendingPin(null);
                setPendingLineAnchor(null);
              }}
              onSubmitComment={async ({ body, severity }) => {
                await commentM.mutateAsync({ body, severity });
              }}
              onReply={handleReply}
              onToggleStatus={handleToggleStatus}
              onJumpToComment={(c) => {
                if (c.artifact_path !== selectedPath) {
                  selectFile(c.artifact_path);
                }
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
          className="focus:outline-none fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[12vh] backdrop-blur-[1px]"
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

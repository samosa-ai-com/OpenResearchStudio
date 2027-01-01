import katex from "katex";
import {
  buildProjectFileHref,
  parsePathAndLine,
  resolveProjectRef,
  tokenizeProjectFileRefs,
  type ProjectFileIndex,
} from "../projectFileLinks";

export interface FileEntry {
  path: string;
  size: number;
  mtime?: string;
  is_symlink: boolean;
  is_linked_external?: boolean;
  via_workspace_link?: string;
  via_dataset_symlink?: string;
  ext: string;
}

export interface DirEntry {
  path: string;
}

export type FileKind =
  | "markdown"
  | "html"
  | "latex"
  | "bibtex"
  | "code"
  | "json"
  | "yaml"
  | "csv"
  | "image"
  | "pdf"
  | "zip"
  | "binary"
  | "text";

export type SortMode = "name" | "modified" | "size";

export interface CommentStats {
  total: number;
  open: number;
  stale: number;
}

export interface FolderNode {
  type: "folder";
  name: string;
  path: string;
  depth: number;
  children: TreeNode[];
  fileCount: number;
  openCommentCount: number;
  staleCommentCount: number;
  isLinkedExternal?: boolean;
}

export interface FileNode {
  type: "file";
  name: string;
  path: string;
  depth: number;
  entry: FileEntry;
  kind: FileKind;
  openCommentCount: number;
  staleCommentCount: number;
}

export type TreeNode = FolderNode | FileNode;

const BUILD_EXT_SUFFIXES = [
  ".aux",
  ".bbl",
  ".blg",
  ".log",
  ".out",
  ".fls",
  ".fdb_latexmk",
  ".synctex.gz",
  ".toc",
  ".lof",
  ".lot",
  ".nav",
  ".snm",
];

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".svg", ".webp", ".gif", ".bmp"]);
const CODE_EXTS = new Set([
  ".py",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".sh",
  ".bash",
  ".r",
  ".m",
  ".sql",
  ".css",
  ".xml",
  ".toml",
  ".ini",
  ".cfg",
]);
const BINARY_EXTS = new Set([
  ".gz",
  ".tar",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".mp4",
  ".mov",
  ".avi",
  ".wav",
  ".mp3",
  ".edf",
  ".bdf",
  ".fif",
  ".h5",
  ".hdf5",
  ".pt",
  ".pth",
  ".ckpt",
  ".pkl",
  ".pickle",
  ".npy",
  ".npz",
  ".parquet",
  ".xlsx",
  ".xls",
  ".docx",
  ".doc",
  ".pptx",
  ".ppt",
  ".pyc",
]);

export function getBaseName(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

export function getParentDir(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

export function getExt(path: string): string {
  const base = getBaseName(path);
  const idx = base.lastIndexOf(".");
  if (idx <= 0) return "";
  return base.slice(idx).toLowerCase();
}

export function isBuildOrHiddenFile(path: string): boolean {
  const base = getBaseName(path).toLowerCase();
  if (base.startsWith(".")) return true;
  if (BUILD_EXT_SUFFIXES.some((s) => base.endsWith(s))) return true;
  return false;
}

export function classifyFile(path: string, ext?: string): FileKind {
  const base = getBaseName(path).toLowerCase();
  const e = (ext ?? getExt(path)).toLowerCase();
  if (e === ".md" || e === ".mdx" || e === ".markdown") return "markdown";
  if (e === ".html" || e === ".htm") return "html";
  if (e === ".tex" || e === ".cls" || e === ".sty") return "latex";
  if (e === ".bib") return "bibtex";
  if (e === ".json" || e === ".jsonl") return "json";
  if (e === ".yaml" || e === ".yml") return "yaml";
  if (e === ".csv" || e === ".tsv" || e === ".data") return "csv";
  if (IMAGE_EXTS.has(e)) return "image";
  if (e === ".pdf") return "pdf";
  if (e === ".zip") return "zip";
  if (CODE_EXTS.has(e) || base === "makefile" || base === "dockerfile") return "code";
  if (BINARY_EXTS.has(e)) return "binary";
  return "text";
}

export function fileKindLabel(kind: FileKind): string {
  switch (kind) {
    case "markdown":
      return "Markdown";
    case "html":
      return "HTML Brief";
    case "latex":
      return "LaTeX";
    case "bibtex":
      return "BibTeX";
    case "code":
      return "Code";
    case "json":
      return "JSON";
    case "yaml":
      return "YAML";
    case "csv":
      return "Tabular";
    case "image":
      return "Image";
    case "pdf":
      return "PDF";
    case "zip":
      return "ZIP Archive";
    case "binary":
      return "Binary";
    default:
      return "Text";
  }
}

export function buildFileTree(
  files: FileEntry[],
  directories: DirEntry[],
  commentStatsByPath: Record<string, CommentStats>,
  options: { showHidden: boolean; sortMode: SortMode }
): { nodes: TreeNode[]; hiddenCount: number; visibleFileCount: number; folderPaths: string[] } {
  const { showHidden, sortMode } = options;

  interface MutableFolder {
    name: string;
    path: string;
    subfolders: Map<string, MutableFolder>;
    files: FileEntry[];
  }

  const root: MutableFolder = { name: "", path: "", subfolders: new Map(), files: [] };

  const ensureFolder = (folderPath: string): MutableFolder => {
    if (!folderPath) return root;
    const parts = folderPath.split("/").filter(Boolean);
    let curr = root;
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      let next = curr.subfolders.get(part);
      if (!next) {
        next = { name: part, path: acc, subfolders: new Map(), files: [] };
        curr.subfolders.set(part, next);
      }
      curr = next;
    }
    return curr;
  };

  for (const dir of directories) {
    const clean = dir.path.replace(/^\/+|\/+$/g, "");
    if (!clean) continue;
    if (!showHidden && clean.split("/").some((seg) => seg.startsWith("."))) continue;
    ensureFolder(clean);
  }

  let hiddenCount = 0;
  let visibleFileCount = 0;

  for (const f of files) {
    const clean = f.path.replace(/^\/+/, "");
    const parts = clean.split("/");
    const hasHiddenSegment = parts.slice(0, -1).some((seg) => seg.startsWith("."));
    const hidden = hasHiddenSegment || isBuildOrHiddenFile(clean);
    if (hidden) {
      hiddenCount += 1;
      if (!showHidden) continue;
    }
    visibleFileCount += 1;
    const parent = ensureFolder(getParentDir(clean));
    parent.files.push({ ...f, path: clean });
  }

  const folderPaths: string[] = [];

  const compareFiles = (a: FileEntry, b: FileEntry): number => {
    if (sortMode === "size") {
      if (b.size !== a.size) return b.size - a.size;
    } else if (sortMode === "modified") {
      const am = a.mtime ?? "";
      const bm = b.mtime ?? "";
      if (bm !== am) return bm.localeCompare(am);
    }
    return getBaseName(a.path).localeCompare(getBaseName(b.path), undefined, {
      sensitivity: "base",
      numeric: true,
    });
  };

  const finalize = (folder: MutableFolder, depth: number): TreeNode[] => {
    const dirNodes: FolderNode[] = [];
    const sortedDirs = Array.from(folder.subfolders.values()).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })
    );
    for (const sf of sortedDirs) {
      folderPaths.push(sf.path);
      const children = finalize(sf, depth + 1);
      let fileCount = 0;
      let openCommentCount = 0;
      let staleCommentCount = 0;
      let isLinkedExternal = false;
      for (const ch of children) {
        if (ch.type === "folder") {
          fileCount += ch.fileCount;
          openCommentCount += ch.openCommentCount;
          staleCommentCount += ch.staleCommentCount;
          if (ch.isLinkedExternal) {
            isLinkedExternal = true;
          }
        } else {
          fileCount += 1;
          openCommentCount += ch.openCommentCount;
          staleCommentCount += ch.staleCommentCount;
          const wsRoot = ch.entry.via_workspace_link?.replace(/^\/+|\/+$/g, "");
          if (
            ch.entry.is_linked_external &&
            wsRoot &&
            (sf.path === wsRoot || sf.path.startsWith(`${wsRoot}/`))
          ) {
            isLinkedExternal = true;
          }
        }
      }
      dirNodes.push({
        type: "folder",
        name: sf.name,
        path: sf.path,
        depth,
        children,
        fileCount,
        openCommentCount,
        staleCommentCount,
        ...(isLinkedExternal ? { isLinkedExternal: true } : {}),
      });
    }

    const fileNodes: FileNode[] = folder.files.sort(compareFiles).map((entry) => {
      const st = commentStatsByPath[entry.path];
      return {
        type: "file",
        name: getBaseName(entry.path),
        path: entry.path,
        depth,
        entry,
        kind: classifyFile(entry.path, entry.ext),
        openCommentCount: st?.open ?? 0,
        staleCommentCount: st?.stale ?? 0,
      };
    });

    return [...dirNodes, ...fileNodes];
  };

  return {
    nodes: finalize(root, 0),
    hiddenCount,
    visibleFileCount,
    folderPaths,
  };
}

export function filterFileTree(
  nodes: TreeNode[],
  query: string
): { nodes: TreeNode[]; expandedPaths: Set<string> } {
  const q = query.trim().toLowerCase();
  if (!q) return { nodes, expandedPaths: new Set() };
  const expandedPaths = new Set<string>();

  const walk = (list: TreeNode[]): TreeNode[] => {
    const out: TreeNode[] = [];
    for (const node of list) {
      if (node.type === "file") {
        if (node.path.toLowerCase().includes(q) || node.name.toLowerCase().includes(q)) {
          out.push(node);
        }
      } else {
        const folderMatches = node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q);
        const filteredChildren = walk(node.children);
        if (filteredChildren.length > 0) {
          expandedPaths.add(node.path);
          out.push({ ...node, children: filteredChildren });
        } else if (folderMatches) {
          expandedPaths.add(node.path);
          out.push(node);
        }
      }
    }
    return out;
  };

  return { nodes: walk(nodes), expandedPaths };
}

export function flattenVisibleNodes(
  nodes: TreeNode[],
  expanded: Set<string>
): TreeNode[] {
  const out: TreeNode[] = [];
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      out.push(node);
      if (node.type === "folder" && expanded.has(node.path)) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

export function pickInitialFile(files: FileEntry[]): string {
  if (files.length === 0) return "";
  const preferred = [
    "notes/00_brief.md",
    "HANDOFF.md",
    "AGENTS.md",
    "manuscript/main.tex",
    "README.md",
  ];
  for (const p of preferred) {
    if (files.some((f) => f.path === p)) return p;
  }
  const firstMd = files.find((f) => !isBuildOrHiddenFile(f.path) && f.ext === ".md");
  if (firstMd) return firstMd.path;
  const firstVisible = files.find((f) => !isBuildOrHiddenFile(f.path));
  return firstVisible?.path ?? files[0].path;
}

export function parseCsv(
  text: string,
  maxRows = 300
): { headers: string[]; rows: string[][]; totalRows: number; delimiter: string } {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!lines.trim()) return { headers: [], rows: [], totalRows: 0, delimiter: "," };

  const firstLine = lines.split("\n", 1)[0] ?? "";
  const tabCount = (firstLine.match(/\t/g) ?? []).length;
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const delimiter = tabCount > commaCount ? "\t" : ",";

  const parsed: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < lines.length; i += 1) {
    const ch = lines[i];
    if (inQuotes) {
      if (ch === '"') {
        if (lines[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      if (row.length > 1 || row[0] !== "") parsed.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") parsed.push(row);
  }

  const headers = parsed[0] ?? [];
  const dataRows = parsed.slice(1);
  return {
    headers,
    rows: dataRows.slice(0, maxRows),
    totalRows: dataRows.length,
    delimiter,
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface MarkdownRenderOptions {
  projectSlug?: string;
  filePath?: string;
  existingFiles?: ReadonlySet<string>;
  existingDirs?: ReadonlySet<string>;
  uniqueBasenames?: ReadonlyMap<string, string>;
  /** Attach 1-based `data-line-start` / `data-line-end` attributes for comment anchoring. */
  includeLineAttrs?: boolean;
  /** Internal recursion offset (1-based line number of line 0 in `md`). */
  _lineOffset?: number;
  /** Internal blockquote/callout recursion depth cap. */
  _depth?: number;
}

function encodeBase64Utf8(raw: string): string {
  const bytes = new TextEncoder().encode(raw);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

/**
 * Resolve a relative Markdown image path against `fromFilePath` within a
 * project workspace. Returns null for absolute URLs, unsafe schemes, or paths
 * that traverse above the project root.
 */
export function resolveRelativeProjectPath(
  fromFilePath: string,
  relTarget: string
): string | null {
  const stripped = relTarget.trim().split(/[?#]/)[0] ?? "";
  if (!stripped) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(stripped)) return null;
  if (stripped.startsWith("/") || stripped.startsWith("//") || stripped.includes("\\")) {
    return null;
  }
  const baseDir = getParentDir(fromFilePath);
  const parts = baseDir ? baseDir.split("/").filter(Boolean) : [];
  for (const seg of stripped.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.length > 0 ? parts.join("/") : null;
}

function renderKatexSafe(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      trust: false,
      strict: "ignore",
    });
  } catch {
    return `<code>${escapeHtml(expr)}</code>`;
  }
}

function resolveMarkdownProjectLink(
  opts: MarkdownRenderOptions,
  rawTarget: string
): { path: string; kind: "file" | "dir"; line?: number; href: string } | null {
  const slug = opts.projectSlug;
  if (!slug) return null;
  const trimmed = rawTarget.trim();
  if (!trimmed) return null;
  if (
    /^(?:[a-z][a-z0-9+.-]*:\/\/|(?:mailto|javascript|data|vbscript|tel|urn|file|about|blob):)/i.test(
      trimmed
    )
  ) {
    return null;
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return null;
  }

  let line: number | undefined;
  let withoutLine = trimmed;
  const hashMatch = /#L(\d+)(?:-L?\d+)?$/i.exec(withoutLine);
  if (hashMatch) {
    const parsedLine = Number(hashMatch[1]);
    if (parsedLine > 0) line = parsedLine;
    withoutLine = withoutLine.slice(0, hashMatch.index);
  } else {
    const hashIdx = withoutLine.indexOf("#");
    if (hashIdx >= 0) withoutLine = withoutLine.slice(0, hashIdx);
    const qIdx = withoutLine.indexOf("?");
    if (qIdx >= 0) withoutLine = withoutLine.slice(0, qIdx);
    const colonMatch = /:(\d+)(?:-\d+|:\d+)?$/.exec(withoutLine);
    if (colonMatch) {
      const candidateBase = withoutLine.slice(0, colonMatch.index);
      const looksLikeScheme =
        !candidateBase.includes("/") &&
        !candidateBase.includes(".") &&
        /^[a-z][a-z0-9+.-]*$/i.test(candidateBase) &&
        !opts.existingFiles?.has(candidateBase) &&
        !opts.uniqueBasenames?.has(candidateBase);
      if (looksLikeScheme) return null;
      const parsedLine = Number(colonMatch[1]);
      if (parsedLine > 0) line = parsedLine;
      withoutLine = candidateBase;
    }
  }

  if (!withoutLine) return null;
  const isDirHint = withoutLine.endsWith("/");
  const relCandidate = resolveRelativeProjectPath(opts.filePath ?? "", withoutLine);
  const rootCandidate = resolveRelativeProjectPath("", withoutLine);
  const hasIndex = Boolean(opts.existingFiles?.size || opts.existingDirs?.size);

  if (hasIndex) {
    for (const cand of [relCandidate, rootCandidate]) {
      if (!cand) continue;
      if (opts.existingFiles?.has(cand)) {
        return {
          path: cand,
          kind: "file",
          line,
          href: buildProjectFileHref(slug, "file", cand, line),
        };
      }
      if (opts.existingDirs?.has(cand)) {
        return {
          path: cand,
          kind: "dir",
          href: buildProjectFileHref(slug, "dir", cand),
        };
      }
    }
    if (relCandidate && !withoutLine.includes("/") && !isDirHint) {
      const mapped = opts.uniqueBasenames?.get(withoutLine);
      if (mapped) {
        return {
          path: mapped,
          kind: "file",
          line,
          href: buildProjectFileHref(slug, "file", mapped, line),
        };
      }
    }
  }

  if (!relCandidate) return null;
  const fallbackKind: "file" | "dir" = isDirHint ? "dir" : "file";
  return {
    path: relCandidate,
    kind: fallbackKind,
    line: fallbackKind === "file" ? line : undefined,
    href: buildProjectFileHref(slug, fallbackKind, relCandidate, line),
  };
}

function buildOptionalFileIndex(opts?: MarkdownRenderOptions): ProjectFileIndex | null {
  if (!opts?.projectSlug) return null;
  const files = opts.existingFiles;
  const dirs = opts.existingDirs;
  if (!files?.size && !dirs?.size) return null;
  return {
    files: files ?? new Set<string>(),
    dirs: dirs ?? new Set<string>(),
    uniqueBasenames: opts.uniqueBasenames ?? new Map<string, string>(),
    ready: true,
  };
}

function formatLinkAnchorTitle(path: string, kind: "file" | "dir", line?: number): string {
  if (kind === "dir") return `Open folder ${path} in Files`;
  return `Open ${path}${line ? ` (line ${line})` : ""} in Files`;
}

function renderInline(raw: string, opts?: MarkdownRenderOptions): string {
  const tokens: string[] = [];
  const stash = (html: string) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000TOK${idx}\u0000`;
  };
  const fileIndex = buildOptionalFileIndex(opts);

  const restoreForLinkLabel = (labelRaw: string): string => {
    const escaped = escapeHtml(labelRaw);
    // eslint-disable-next-line no-control-regex
    return escaped.replace(/\u0000TOK(\d+)\u0000/g, (_m, idxStr: string) => {
      const tok = tokens[Number(idxStr)] ?? "";
      // Prevent nested <a> inside <a> when a link label wraps an auto-linked inline code span.
      const unwrapped = /^<a\s[^>]*data-ors-internal-link="true"[^>]*>([\s\S]*)<\/a>$/.exec(tok);
      return unwrapped ? unwrapped[1] : tok;
    });
  };

  // 1. Protect inline code spans before escaping / math / emphasis
  let working = raw.replace(/`([^`]+)`/g, (_m, code: string) => {
    if (fileIndex && opts?.projectSlug) {
      const parsed = parsePathAndLine(code);
      if (parsed) {
        const resolved = resolveProjectRef(opts.projectSlug, code, fileIndex, {
          allowUniqueBasename: true,
          requireSlashForDir: true,
        });
        if (resolved && resolved.exists) {
          const title = formatLinkAnchorTitle(resolved.path, resolved.kind, resolved.line);
          return stash(
            `<a href="${escapeHtml(resolved.href)}" data-ors-internal-link="true" class="ors-md-file-link" title="${escapeHtml(title)}"><code>${escapeHtml(code)}</code></a>`
          );
        }
      }
    }
    return stash(`<code>${escapeHtml(code)}</code>`);
  });

  // 2. Protect escaped literal dollar signs (\$)
  working = working.replace(/\\\$/g, () => stash("$"));

  // 3. Inline LaTeX math $...$ (non-whitespace inner edges, not currency like "$5 and $10")
  working = working.replace(
    /(^|[^\\A-Za-z0-9])\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?![0-9A-Za-z])/g,
    (_m, prefix: string, expr: string) => `${prefix}${stash(renderKatexSafe(expr, false))}`
  );

  // 4. Markdown images ![alt](src) — external http(s) or safe project-relative paths
  working = working.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string, src: string) => {
    const safeAlt = escapeHtml(alt);
    if (/^https?:\/\//i.test(src)) {
      return stash(
        `<img class="ors-md-img" src="${escapeHtml(src)}" alt="${safeAlt}" loading="lazy" />`
      );
    }
    if (opts?.projectSlug) {
      let resolved = resolveRelativeProjectPath(opts.filePath ?? "", src);
      if (fileIndex && resolved && !fileIndex.files.has(resolved)) {
        const rootCandidate = resolveRelativeProjectPath("", src);
        if (rootCandidate && fileIndex.files.has(rootCandidate)) {
          resolved = rootCandidate;
        }
      }
      if (resolved) {
        const url = `/api/v1/studio/projects/${encodeURIComponent(opts.projectSlug)}/file-raw?path=${encodeURIComponent(resolved)}`;
        return stash(
          `<img class="ors-md-img" src="${escapeHtml(url)}" alt="${safeAlt}" loading="lazy" />`
        );
      }
    }
    return stash(safeAlt ? `[image: ${safeAlt}]` : "[image]");
  });

  // 4b. Markdown links [label](url) — external http(s) or safe relative project paths
  working = working.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (fullMatch, label: string, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      return stash(
        `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${restoreForLinkLabel(label)}</a>`
      );
    }
    if (opts?.projectSlug) {
      const resolved = resolveMarkdownProjectLink(opts, url);
      if (resolved) {
        const title = formatLinkAnchorTitle(resolved.path, resolved.kind, resolved.line);
        return stash(
          `<a href="${escapeHtml(resolved.href)}" data-ors-internal-link="true" class="ors-md-file-link" title="${escapeHtml(title)}">${restoreForLinkLabel(label)}</a>`
        );
      }
    }
    return fullMatch;
  });

  // 5. Auto-link bare existing project paths in plain text segments before emphasis mangles underscores
  if (fileIndex && opts?.projectSlug) {
    // eslint-disable-next-line no-control-regex
    const chunks = working.split(/(\u0000TOK\d+\u0000)/);
    working = chunks
      .map((chunk) => {
        if (!chunk) return chunk;
        // eslint-disable-next-line no-control-regex
        if (/^\u0000TOK\d+\u0000$/.test(chunk)) return chunk;
        const segs = tokenizeProjectFileRefs(chunk, opts.projectSlug!, fileIndex, {
          allowUniqueBasename: true,
        });
        if (segs.length === 1 && segs[0].type === "text") return chunk;
        return segs
          .map((seg) => {
            if (seg.type === "text") return seg.value;
            const title = formatLinkAnchorTitle(
              seg.resolved.path,
              seg.resolved.kind,
              seg.resolved.line
            );
            return stash(
              `<a href="${escapeHtml(seg.resolved.href)}" data-ors-internal-link="true" class="ors-md-file-link" title="${escapeHtml(title)}">${escapeHtml(seg.raw)}</a>`
            );
          })
          .join("");
      })
      .join("");
  }

  let s = escapeHtml(working);
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  s = s.replace(/(^|\s)_([^_]+)_(?=\s|$|[.,;:!?])/g, "$1<em>$2</em>");
  // eslint-disable-next-line no-control-regex
  s = s.replace(/\u0000TOK(\d+)\u0000/g, (_m, idxStr: string) => tokens[Number(idxStr)] ?? "");
  return s;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

export function renderMarkdownHtml(md: string, opts?: MarkdownRenderOptions): string {
  if (typeof md !== "string") return "";
  const depth = opts?._depth ?? 0;
  if (depth > 12) {
    return `<pre>${escapeHtml(md)}</pre>`;
  }
  const lines = md.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const out: string[] = [];
  const lineOffset = opts?._lineOffset ?? 1;
  const lineAttr = (startIdx: number, endIdx: number): string => {
    if (!opts?.includeLineAttrs) return "";
    const s = lineOffset + startIdx;
    const e = lineOffset + Math.max(startIdx, endIdx);
    return ` data-line-start="${s}" data-line-end="${e}"`;
  };
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block (including Mermaid diagrams)
    if (/^```/.test(line.trim())) {
      const startIdx = i;
      const lang = line.trim().slice(3).trim();
      const rawLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        rawLines.push(lines[i]);
        i += 1;
      }
      const endIdx = Math.min(i, lines.length - 1);
      i += 1;
      const rawContent = rawLines.join("\n");
      if (lang.toLowerCase() === "mermaid") {
        const b64 = encodeBase64Utf8(rawContent);
        out.push(
          `<div class="ors-mermaid"${lineAttr(startIdx, endIdx)} data-mermaid-b64="${b64}" data-mermaid-raw="${escapeHtml(rawContent)}"><pre class="ors-mermaid-fallback"><code>${escapeHtml(rawContent)}</code></pre></div>`
        );
      } else {
        const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
        out.push(`<pre${lineAttr(startIdx, endIdx)}><code${cls}>${escapeHtml(rawContent)}</code></pre>`);
      }
      continue;
    }

    // Display math block ($$ ... $$ single-line or multi-line)
    if (/^\s*\$\$/.test(line)) {
      const startIdx = i;
      const trimmed = line.trim();
      const singleLineMatch = /^\$\$(.+?)\$\$\s*$/.exec(trimmed);
      if (singleLineMatch) {
        out.push(`<div class="ors-math-display"${lineAttr(startIdx, startIdx)}>${renderKatexSafe(singleLineMatch[1], true)}</div>`);
        i += 1;
        continue;
      }
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i += 1;
      while (i < lines.length && !/\$\$\s*$/.test(lines[i].trim())) {
        mathLines.push(lines[i]);
        i += 1;
      }
      const endIdx = Math.min(i, lines.length - 1);
      if (i < lines.length) {
        const endText = lines[i].trim().replace(/\$\$\s*$/, "").trim();
        if (endText) mathLines.push(endText);
        i += 1;
      }
      out.push(`<div class="ors-math-display"${lineAttr(startIdx, endIdx)}>${renderKatexSafe(mathLines.join("\n"), true)}</div>`);
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line.trim())) {
      out.push(`<hr${lineAttr(i, i)} />`);
      i += 1;
      continue;
    }

    // Headings
    const hm = /^(#{1,6})\s+(.*)$/.exec(line);
    if (hm) {
      const level = hm[1].length;
      out.push(`<h${level}${lineAttr(i, i)}>${renderInline(hm[2], opts)}</h${level}>`);
      i += 1;
      continue;
    }

    // Blockquote / GitHub-style Callout
    if (/^>\s?/.test(line)) {
      const startIdx = i;
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      const endIdx = Math.max(startIdx, i - 1);
      const calloutMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(
        (buf[0] ?? "").trim()
      );
      if (calloutMatch) {
        const kind = calloutMatch[1].toLowerCase();
        const label = calloutMatch[1].toUpperCase();
        const firstExtra = calloutMatch[2].trim();
        const restLines = firstExtra ? [firstExtra, ...buf.slice(1)] : buf.slice(1);
        const childOffset = lineOffset + startIdx + (firstExtra ? 0 : 1);
        out.push(
          `<div class="ors-callout ors-callout-${kind}"${lineAttr(startIdx, endIdx)}><div class="ors-callout-title">${label}</div><div class="ors-callout-body">${renderMarkdownHtml(restLines.join("\n"), { ...opts, _lineOffset: childOffset, _depth: depth + 1 })}</div></div>`
        );
      } else {
        out.push(
          `<blockquote${lineAttr(startIdx, endIdx)}>${renderMarkdownHtml(buf.join("\n"), { ...opts, _lineOffset: lineOffset + startIdx, _depth: depth + 1 })}</blockquote>`
        );
      }
      continue;
    }

    // Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]+\|?\s*$/.test(lines[i + 1])
    ) {
      const startIdx = i;
      const headers = splitTableRow(line);
      i += 2;
      const bodyRows: Array<{ cells: string[]; lineIdx: number }> = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        bodyRows.push({ cells: splitTableRow(lines[i]), lineIdx: i });
        i += 1;
      }
      const endIdx = Math.max(startIdx, i - 1);
      const thead = `<thead><tr${lineAttr(startIdx, startIdx)}>${headers.map((h) => `<th>${renderInline(h, opts)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map((r) => `<tr${lineAttr(r.lineIdx, r.lineIdx)}>${headers.map((_, ci) => `<td>${renderInline(r.cells[ci] ?? "", opts)}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      out.push(`<div class="ors-table-wrap"${lineAttr(startIdx, endIdx)}><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered / task list
    if (/^\s*[-*+]\s+/.test(line)) {
      const startIdx = i;
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const text = lines[i].replace(/^\s*[-*+]\s+/, "");
        const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
        if (task) {
          const checked = task[1].toLowerCase() === "x";
          items.push(
            `<li class="ors-task"${lineAttr(i, i)}><input type="checkbox" disabled ${checked ? "checked" : ""} /><span>${renderInline(task[2], opts)}</span></li>`
          );
        } else {
          items.push(`<li${lineAttr(i, i)}>${renderInline(text, opts)}</li>`);
        }
        i += 1;
      }
      const endIdx = Math.max(startIdx, i - 1);
      out.push(`<ul${lineAttr(startIdx, endIdx)}>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const startIdx = i;
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li${lineAttr(i, i)}>${renderInline(lines[i].replace(/^\s*\d+\.\s+/, ""), opts)}</li>`);
        i += 1;
      }
      const endIdx = Math.max(startIdx, i - 1);
      out.push(`<ol${lineAttr(startIdx, endIdx)}>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph
    const startIdx = i;
    const pbuf: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,6}\s|```|\s*\$\$|>\s?|\s*[-*+]\s|\s*\d+\.\s|(\*{3,}|-{3,}|_{3,})\s*$)/.test(lines[i])
    ) {
      pbuf.push(renderInline(lines[i], opts));
      i += 1;
    }
    const endIdx = Math.max(startIdx, i - 1);
    out.push(`<p${lineAttr(startIdx, endIdx)}>${pbuf.join("<br />")}</p>`);
  }

  return out.join("\n");
}

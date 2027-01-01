export interface ProjectFileIndex {
  files: ReadonlySet<string>;
  dirs: ReadonlySet<string>;
  uniqueBasenames: ReadonlyMap<string, string>;
  ready: boolean;
}

export interface ResolvedProjectRef {
  exists: boolean;
  kind: "file" | "dir";
  path: string;
  line?: number;
  href: string;
}

export type TextSegment =
  | { type: "text"; value: string }
  | { type: "ref"; raw: string; resolved: ResolvedProjectRef };

export const EMPTY_PROJECT_FILE_INDEX: ProjectFileIndex = {
  files: new Set<string>(),
  dirs: new Set<string>(),
  uniqueBasenames: new Map<string, string>(),
  ready: false,
};

const UNIQUE_BASENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.[A-Za-z0-9]{1,10}$/;
const UNSAFE_OR_URL_SCHEME_RE =
  /^(?:[a-z][a-z0-9+.-]*:\/\/|(?:mailto|javascript|data|vbscript|tel|urn|file|about|blob):|[a-z]:[\\/])/i;
const DOI_RE = /^10\.\d{4,9}\//i;
const NUMERIC_SLASH_RE = /^\d+(?:\/\d+)+$/;
const VERSION_RE = /^v?\d+\.\d+(?:\.\d+)*$/i;
const HASH_LINE_RE = /#L(\d+)(?:-L?\d+)?$/i;
const COLON_LINE_RE = /:(\d+)(?:-\d+|:\d+)?$/;
const LEADING_WRAP_RE = /^([([{"'<`*_~]+)/;
const TRAILING_WRAP_RE = /([.,;)\]}"'>`!?:*_~]+)$/;

function parentDirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

/**
 * Normalize a project-relative workspace path.
 * Returns "" if empty or unsafe (contains backslash, NUL, or `..` segment).
 */
export function normalizeWorkspacePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\\") || trimmed.includes("\0")) return "";
  let cleaned = trimmed.replace(/\/{2,}/g, "/");
  while (cleaned.startsWith("./")) cleaned = cleaned.slice(2);
  cleaned = cleaned.replace(/^\/+|\/+$/g, "");
  if (!cleaned) return "";
  const parts = cleaned.split("/");
  const out: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") return "";
    out.push(seg);
  }
  return out.join("/");
}

/**
 * Build an indexed lookup of project files, directories (including ancestors),
 * and unambiguous basenames that carry a file extension.
 */
export function buildProjectFileIndex(
  files: ReadonlyArray<{ path: string }>,
  dirs: ReadonlyArray<{ path: string }> = [],
  ready = true
): ProjectFileIndex {
  const fileSet = new Set<string>();
  const dirSet = new Set<string>();
  const basenameCounts = new Map<string, number>();
  const basenameFirst = new Map<string, string>();

  for (const f of files) {
    const norm = normalizeWorkspacePath(f.path);
    if (!norm) continue;
    fileSet.add(norm);
    let parent = parentDirOf(norm);
    while (parent) {
      dirSet.add(parent);
      parent = parentDirOf(parent);
    }
    const base = norm.includes("/") ? norm.slice(norm.lastIndexOf("/") + 1) : norm;
    if (UNIQUE_BASENAME_RE.test(base)) {
      const nextCount = (basenameCounts.get(base) ?? 0) + 1;
      basenameCounts.set(base, nextCount);
      if (nextCount === 1) basenameFirst.set(base, norm);
    }
  }

  for (const d of dirs) {
    const norm = normalizeWorkspacePath(d.path);
    if (!norm) continue;
    dirSet.add(norm);
    let parent = parentDirOf(norm);
    while (parent) {
      dirSet.add(parent);
      parent = parentDirOf(parent);
    }
  }

  const uniqueBasenames = new Map<string, string>();
  for (const [base, count] of basenameCounts.entries()) {
    if (count === 1) {
      const path = basenameFirst.get(base);
      if (path) uniqueBasenames.set(base, path);
    }
  }

  return { files: fileSet, dirs: dirSet, uniqueBasenames, ready };
}

export function buildProjectFileHref(
  slug: string,
  kind: "file" | "dir",
  path: string,
  line?: number
): string {
  const encodedSlug = encodeURIComponent(slug);
  if (kind === "dir") {
    return `/projects/${encodedSlug}/files?dir=${encodeURIComponent(path)}`;
  }
  const lineSuffix =
    typeof line === "number" && Number.isFinite(line) && line > 0
      ? `&line=${Math.floor(line)}`
      : "";
  return `/projects/${encodedSlug}/files?path=${encodeURIComponent(path)}${lineSuffix}`;
}

export function parsePathAndLine(
  raw: string
): { cleanPath: string; line?: number; isDirHint: boolean } | null {
  let working = raw.trim();
  if (!working) return null;
  if (
    UNSAFE_OR_URL_SCHEME_RE.test(working) ||
    working.startsWith("//") ||
    working.includes("@") ||
    working.includes("\\") ||
    working.includes("\0")
  ) {
    return null;
  }

  let line: number | undefined;
  const hashMatch = HASH_LINE_RE.exec(working);
  if (hashMatch) {
    const parsedLine = Number(hashMatch[1]);
    if (parsedLine > 0) line = parsedLine;
    working = working.slice(0, hashMatch.index);
  } else {
    const colonMatch = COLON_LINE_RE.exec(working);
    if (colonMatch) {
      const parsedLine = Number(colonMatch[1]);
      if (parsedLine > 0) line = parsedLine;
      working = working.slice(0, colonMatch.index);
    }
  }

  const isDirHint = working.endsWith("/");
  const cleanPath = normalizeWorkspacePath(working);
  if (!cleanPath) return null;
  // Reject unknown `scheme:123` (e.g. PMID:12345678, localhost:3000) unless base looks like a file path.
  if (
    line !== undefined &&
    !hashMatch &&
    !cleanPath.includes("/") &&
    !cleanPath.includes(".") &&
    /^[a-z][a-z0-9+.-]*$/i.test(cleanPath)
  ) {
    return null;
  }
  return { cleanPath, line, isDirHint };
}

export function resolveProjectRef(
  slug: string,
  rawPath: string,
  index: ProjectFileIndex,
  opts?: { allowUniqueBasename?: boolean; explicitLine?: number; requireSlashForDir?: boolean }
): ResolvedProjectRef | null {
  if (!slug) return null;
  const parsed = parsePathAndLine(rawPath);
  if (!parsed) return null;
  const line = opts?.explicitLine ?? parsed.line;
  const { cleanPath, isDirHint } = parsed;

  if (index.files.has(cleanPath)) {
    return {
      exists: true,
      kind: "file",
      path: cleanPath,
      line,
      href: buildProjectFileHref(slug, "file", cleanPath, line),
    };
  }
  if (
    index.dirs.has(cleanPath) &&
    (!opts?.requireSlashForDir || isDirHint || cleanPath.includes("/"))
  ) {
    return {
      exists: true,
      kind: "dir",
      path: cleanPath,
      href: buildProjectFileHref(slug, "dir", cleanPath),
    };
  }
  if (opts?.allowUniqueBasename && !cleanPath.includes("/") && !isDirHint) {
    const mapped = index.uniqueBasenames.get(cleanPath);
    if (mapped) {
      return {
        exists: true,
        kind: "file",
        path: mapped,
        line,
        href: buildProjectFileHref(slug, "file", mapped, line),
      };
    }
  }

  const fallbackKind: "file" | "dir" = isDirHint ? "dir" : "file";
  return {
    exists: false,
    kind: fallbackKind,
    path: cleanPath,
    line: fallbackKind === "file" ? line : undefined,
    href: buildProjectFileHref(slug, fallbackKind, cleanPath, line),
  };
}

function isExcludedCandidate(candidate: string): boolean {
  if (!candidate) return true;
  if (/^www\./i.test(candidate)) return true;
  if (UNSAFE_OR_URL_SCHEME_RE.test(candidate)) return true;
  if (DOI_RE.test(candidate)) return true;
  if (candidate.includes("@")) return true;
  if (candidate.startsWith("//") || candidate.includes("\\")) return true;
  if (candidate.split("/").includes("..")) return true;
  if (NUMERIC_SLASH_RE.test(candidate)) return true;
  if (VERSION_RE.test(candidate)) return true;
  return false;
}

function appendText(segments: TextSegment[], value: string) {
  if (!value) return;
  const last = segments[segments.length - 1];
  if (last && last.type === "text") {
    last.value += value;
  } else {
    segments.push({ type: "text", value });
  }
}

/**
 * Tokenize plain prose text into alternating text and verified project-file
 * reference segments. Only tokens that exist in `index` are emitted as `ref`.
 */
export function tokenizeProjectFileRefs(
  text: string,
  slug: string,
  index: ProjectFileIndex,
  opts?: { allowUniqueBasename?: boolean }
): TextSegment[] {
  if (!text) return [];
  if (!slug || !index.ready || (index.files.size === 0 && index.dirs.size === 0)) {
    return [{ type: "text", value: text }];
  }
  const allowUniqueBasename = opts?.allowUniqueBasename ?? true;
  const segments: TextSegment[] = [];
  const parts = text.split(/(\s+)/);

  for (const part of parts) {
    if (!part) continue;
    if (/^\s+$/.test(part)) {
      appendText(segments, part);
      continue;
    }

    let leading = "";
    let trailing = "";
    let candidate = part;

    const leadMatch = LEADING_WRAP_RE.exec(candidate);
    if (leadMatch) {
      leading = leadMatch[1];
      candidate = candidate.slice(leading.length);
    }

    const trailMatch = TRAILING_WRAP_RE.exec(candidate);
    if (trailMatch) {
      trailing = trailMatch[1];
      candidate = candidate.slice(0, candidate.length - trailing.length);
    }

    if (
      !candidate ||
      isExcludedCandidate(candidate) ||
      (!candidate.includes("/") && !candidate.includes("."))
    ) {
      appendText(segments, part);
      continue;
    }

    const resolved = resolveProjectRef(slug, candidate, index, {
      allowUniqueBasename,
      requireSlashForDir: true,
    });
    if (resolved && resolved.exists) {
      appendText(segments, leading);
      segments.push({ type: "ref", raw: candidate, resolved });
      appendText(segments, trailing);
    } else {
      appendText(segments, part);
    }
  }

  return segments;
}

const PROJECT_LAST_ROUTE_KEY = "ors.project.last_route";
const MAX_SAVED_PROJECT_ROUTES = 50;

const SECTION_LABELS: Record<string, string> = {
  data: "Data",
  files: "Files & Comments",
  pipeline: "Pipeline & Gates",
  literature: "Literature",
  memory: "Memory",
  submission: "Submission",
};

const VALID_SECTIONS = new Set(Object.keys(SECTION_LABELS));

function readRouteMap(): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const raw = window.localStorage.getItem(PROJECT_LAST_ROUTE_KEY);
    if (!raw) return out;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === "string" && k.trim() && typeof v === "string" && v.trim()) {
        out.set(k, v);
      }
    }
  } catch {
    /* ignore corrupt storage */
  }
  return out;
}

function writeRouteMap(map: Map<string, string>): void {
  try {
    const entries = Array.from(map.entries());
    const trimmed =
      entries.length > MAX_SAVED_PROJECT_ROUTES
        ? entries.slice(entries.length - MAX_SAVED_PROJECT_ROUTES)
        : entries;
    const obj: Record<string, string> = Object.create(null);
    for (const [k, v] of trimmed) {
      obj[k] = v;
    }
    window.localStorage.setItem(PROJECT_LAST_ROUTE_KEY, JSON.stringify(obj));
  } catch {
    /* ignore storage quota / privacy mode errors */
  }
}

export function isValidProjectRoute(slug: string, route: string): boolean {
  if (!slug || !route) return false;
  // Reject control characters, whitespace, backslashes, and protocol-relative URLs
  for (let i = 0; i < route.length; i += 1) {
    const code = route.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  if (route.startsWith("//") || route.includes("\\")) {
    return false;
  }
  const qIdx = route.indexOf("?");
  const hIdx = route.indexOf("#");
  const endPathIdx =
    qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx >= 0 ? hIdx : route.length;
  const pathname = route.slice(0, endPathIdx);
  if (pathname.includes("://")) return false;

  const encodedPrefix = `/projects/${encodeURIComponent(slug)}/`;
  const rawPrefix = `/projects/${slug}/`;
  let rest: string | null = null;
  if (pathname.startsWith(encodedPrefix)) {
    rest = pathname.slice(encodedPrefix.length);
  } else if (pathname.startsWith(rawPrefix)) {
    rest = pathname.slice(rawPrefix.length);
  }
  if (!rest || rest.startsWith("/")) return false;
  const segment = rest.split("/")[0];
  return VALID_SECTIONS.has(segment);
}

function normalizeProjectPathname(slug: string, pathname: string): string | null {
  if (!slug || !pathname) return null;
  const encodedPrefix = `/projects/${encodeURIComponent(slug)}`;
  const rawPrefix = `/projects/${slug}`;
  let suffix: string | null = null;
  if (pathname.startsWith(`${encodedPrefix}/`)) {
    suffix = pathname.slice(encodedPrefix.length);
  } else if (pathname.startsWith(`${rawPrefix}/`)) {
    suffix = pathname.slice(rawPrefix.length);
  }
  if (!suffix || suffix === "/") return null;
  return `${encodedPrefix}${suffix}`;
}

export function saveProjectLastRoute(slug: string, pathname: string, search = ""): void {
  const normalizedPath = normalizeProjectPathname(slug, pathname);
  if (!normalizedPath) return;
  const cleanSearch = search && search !== "?" ? (search.startsWith("?") ? search : `?${search}`) : "";
  const route = `${normalizedPath}${cleanSearch}`;
  if (!isValidProjectRoute(slug, route)) return;

  const map = readRouteMap();
  // Move slug to the end so eviction drops the least-recently-visited projects
  map.delete(slug);
  map.set(slug, route);
  writeRouteMap(map);
}

export function getProjectLastRoute(slug: string): string | null {
  if (!slug) return null;
  const map = readRouteMap();
  const saved = map.get(slug);
  if (!saved || !isValidProjectRoute(slug, saved)) return null;
  return saved;
}

export function resolveProjectRoute(slug: string, fallbackSegment = "pipeline"): string {
  const saved = getProjectLastRoute(slug);
  if (saved) return saved;
  const safeSegment = fallbackSegment.replace(/^\/+/, "") || "pipeline";
  return `/projects/${encodeURIComponent(slug)}/${safeSegment}`;
}

export function getProjectLastSectionLabels(): Map<string, string> {
  const map = readRouteMap();
  const labels = new Map<string, string>();
  for (const [slug, route] of map.entries()) {
    if (!isValidProjectRoute(slug, route)) continue;
    const match = /^\/projects\/[^/]+\/([^/?#]+)/.exec(route);
    if (!match) continue;
    const label = SECTION_LABELS[match[1]];
    if (label) labels.set(slug, label);
  }
  return labels;
}

export function getProjectLastSectionLabel(slug: string): string | null {
  return getProjectLastSectionLabels().get(slug) ?? null;
}

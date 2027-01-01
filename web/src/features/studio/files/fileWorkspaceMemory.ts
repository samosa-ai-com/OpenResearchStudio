const FILES_WORKSPACE_KEY = "ors.files.workspace.v1";
const MAX_SAVED_WORKSPACES = 40;

export interface SavedFilesWorkspace {
  openTabs: string[];
  selectedPath: string;
  activeFolder: string;
  expanded: string[];
}

function dedupeStrings(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function readAllWorkspaces(): Map<string, SavedFilesWorkspace> {
  const out = new Map<string, SavedFilesWorkspace>();
  try {
    const raw = window.localStorage.getItem(FILES_WORKSPACE_KEY);
    if (!raw) return out;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
    for (const [slug, value] of Object.entries(parsed)) {
      if (!slug.trim() || !value || typeof value !== "object" || Array.isArray(value)) continue;
      const obj = value as Record<string, unknown>;
      out.set(slug, {
        openTabs: dedupeStrings(obj.openTabs),
        selectedPath: typeof obj.selectedPath === "string" ? obj.selectedPath.trim() : "",
        activeFolder: typeof obj.activeFolder === "string" ? obj.activeFolder.trim() : "",
        expanded: dedupeStrings(obj.expanded),
      });
    }
  } catch {
    /* ignore corrupt storage */
  }
  return out;
}

function writeAllWorkspaces(map: Map<string, SavedFilesWorkspace>): void {
  try {
    const entries = Array.from(map.entries());
    const trimmed =
      entries.length > MAX_SAVED_WORKSPACES
        ? entries.slice(entries.length - MAX_SAVED_WORKSPACES)
        : entries;
    const obj: Record<string, SavedFilesWorkspace> = Object.create(null);
    for (const [k, v] of trimmed) {
      obj[k] = v;
    }
    window.localStorage.setItem(FILES_WORKSPACE_KEY, JSON.stringify(obj));
  } catch {
    /* ignore storage quota / privacy mode errors */
  }
}

export function loadFilesWorkspace(slug: string): SavedFilesWorkspace | null {
  if (!slug) return null;
  const map = readAllWorkspaces();
  return map.get(slug) ?? null;
}

export function saveFilesWorkspace(slug: string, state: SavedFilesWorkspace): void {
  if (!slug) return;
  const map = readAllWorkspaces();
  map.delete(slug);
  map.set(slug, {
    openTabs: dedupeStrings(state.openTabs),
    selectedPath: typeof state.selectedPath === "string" ? state.selectedPath.trim() : "",
    activeFolder: typeof state.activeFolder === "string" ? state.activeFolder.trim() : "",
    expanded: dedupeStrings(state.expanded),
  });
  writeAllWorkspaces(map);
}

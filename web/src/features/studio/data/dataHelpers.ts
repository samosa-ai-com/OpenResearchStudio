import type { DatasetItem } from "../studioApi";

export type DatasetSortKey =
  | "updated_desc"
  | "created_desc"
  | "name_asc"
  | "size_desc"
  | "phi_desc";

export const DATASET_SORT_OPTIONS: ReadonlyArray<{ value: DatasetSortKey; label: string }> = [
  { value: "updated_desc", label: "Recently Updated" },
  { value: "created_desc", label: "Recently Created" },
  { value: "name_asc", label: "Name (A–Z)" },
  { value: "size_desc", label: "Largest Size" },
  { value: "phi_desc", label: "Most PHI Findings" },
];

export const DATASET_TIER_FILTER_OPTIONS = [
  { value: "", label: "All tiers" },
  { value: "public", label: "public" },
  { value: "deidentified", label: "deidentified" },
  { value: "restricted-phi", label: "restricted-phi" },
] as const;

export const DATASET_PAGE_SIZE_OPTIONS = [10, 20, 50] as const;

export interface DatasetFilterOptions {
  searchQuery: string;
  tierFilter: string;
  projectFilter: string;
  unreviewedPhiOnly: boolean;
  sortKey: DatasetSortKey;
}

export function filterAndSortDatasets(
  datasets: DatasetItem[],
  opts: DatasetFilterOptions
): DatasetItem[] {
  const q = opts.searchQuery.trim().toLowerCase();
  const filtered = datasets.filter((d) => {
    if (opts.tierFilter && d.privacy_tier !== opts.tierFilter) return false;
    if (opts.unreviewedPhiOnly && (d.unreviewed_high_phi_count ?? 0) === 0) return false;
    if (opts.projectFilter === "__unassigned__") {
      if (d.projects.length > 0) return false;
    } else if (opts.projectFilter) {
      if (!d.projects.some((p) => p.project_id === opts.projectFilter)) return false;
    }
    if (!q) return true;
    if (d.name.toLowerCase().includes(q)) return true;
    if (d.local_path.toLowerCase().includes(q)) return true;
    if (d.sha256_root.toLowerCase().includes(q)) return true;
    if (d.storage_mode.toLowerCase().includes(q)) return true;
    const cols = d.schema?.columns ?? [];
    if (cols.some((c) => c.toLowerCase().includes(q))) return true;
    return false;
  });

  const toEpoch = (iso?: string) => {
    if (!iso) return 0;
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? 0 : ms;
  };

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    let cmp = 0;
    switch (opts.sortKey) {
      case "created_desc": {
        cmp =
          toEpoch(b.created_at ?? b.updated_at) - toEpoch(a.created_at ?? a.updated_at);
        break;
      }
      case "name_asc":
        cmp = a.name.localeCompare(b.name);
        break;
      case "size_desc": {
        cmp = (b.size_bytes ?? 0) - (a.size_bytes ?? 0);
        break;
      }
      case "phi_desc": {
        const aUnrev = a.unreviewed_high_phi_count ?? 0;
        const bUnrev = b.unreviewed_high_phi_count ?? 0;
        cmp = bUnrev !== aUnrev
          ? bUnrev - aUnrev
          : (b.phi_findings?.length ?? 0) - (a.phi_findings?.length ?? 0);
        break;
      }
      case "updated_desc":
      default: {
        cmp = toEpoch(b.updated_at) - toEpoch(a.updated_at);
        break;
      }
    }
    if (cmp !== 0) return cmp;
    const nameCmp = a.name.localeCompare(b.name);
    return nameCmp !== 0 ? nameCmp : a.id.localeCompare(b.id);
  });
  return sorted;
}

export function paginateDatasets<T>(
  items: T[],
  page: number,
  pageSize: number
): { pageItems: T[]; totalPages: number; safePage: number; startIdx: number; endIdx: number } {
  const safeSize = Math.max(1, Math.floor(Number(pageSize) || 10));
  const totalPages = Math.max(1, Math.ceil(items.length / safeSize));
  const safePage = Math.max(1, Math.min(totalPages, Math.floor(page) || 1));
  const startIdx = (safePage - 1) * safeSize;
  const endIdx = Math.min(items.length, startIdx + safeSize);
  return {
    pageItems: items.slice(startIdx, endIdx),
    totalPages,
    safePage,
    startIdx,
    endIdx,
  };
}

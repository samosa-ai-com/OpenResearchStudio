import { useCallback, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { pushToast } from "@/components/ui/toast";
import { studioApi } from "../studioApi";
import type {
  PaperRow,
  PapersResponse,
  PaywallResponse,
  PaywallRow,
  ProjectResponse,
  UploadResult,
} from "./types";

const SOURCE_LABELS: Record<string, string> = {
  openalex: "OpenAlex",
  europe_pmc: "Europe PMC",
  arxiv: "arXiv",
  crossref: "Crossref",
};

export function errorSourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

const PURPOSE_LABELS: Record<string, string> = {
  "core-cited": "Key paper",
  "protocol-advisory": "Methods paper",
  background: "Background",
  excluded: "Left out",
};

export function purposeLabel(purpose: string): string {
  return PURPOSE_LABELS[purpose] ?? purpose;
}

export function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

export function normKey(doi?: string | null, title?: string | null): string {
  if (doi && doi.trim()) return `doi:${doi.trim().toLowerCase()}`;
  return `title:${(title ?? "").trim().toLowerCase()}`;
}

function addKeys(set: Set<string>, doi?: string | null, title?: string | null) {
  set.add(normKey(doi, title));
  if (title && title.trim()) set.add(`title:${title.trim().toLowerCase()}`);
}

export function buildSavedSet(papers: PaperRow[]): Set<string> {
  const set = new Set<string>();
  for (const paper of papers) addKeys(set, paper.doi, paper.title);
  return set;
}

export function buildQueuedSet(items: PaywallRow[]): Set<string> {
  const set = new Set<string>();
  for (const item of items) {
    if (item.status === "resolved" || item.status === "skipped") continue;
    addKeys(set, item.doi, item.title);
  }
  return set;
}

export function hasPaperKey(
  set: Set<string>,
  doi?: string | null,
  title?: string | null
): boolean {
  if (set.has(normKey(doi, title))) return true;
  return Boolean(title && title.trim() && set.has(`title:${title.trim().toLowerCase()}`));
}

export function useAllPapers(slug: string) {
  return useQuery({
    queryKey: ["studio", "papers", slug, "all"],
    enabled: Boolean(slug),
    queryFn: () => studioApi.get<PapersResponse>(`/projects/${slug}/papers?limit=5000`),
  });
}

export function useSearchPapers(slug: string, text: string) {
  const q = text.trim();
  return useQuery({
    queryKey: ["studio", "papers", slug, "search", text],
    enabled: Boolean(slug) && q !== "",
    placeholderData: keepPreviousData,
    queryFn: () => {
      const params = new URLSearchParams();
      params.set("limit", "5000");
      params.set("q", q);
      return studioApi.get<PapersResponse>(`/projects/${slug}/papers?${params.toString()}`);
    },
  });
}

export function usePaywallQueue(slug: string) {
  return useQuery({
    queryKey: ["studio", "paywall", slug],
    enabled: Boolean(slug),
    queryFn: () => studioApi.get<PaywallResponse>(`/projects/${slug}/paywall-queue`),
  });
}

export function useProjectRoot(slug: string) {
  return useQuery({
    queryKey: ["studio", "project", slug],
    enabled: Boolean(slug),
    queryFn: () => studioApi.get<ProjectResponse>(`/projects/${slug}`),
  });
}

export function useLiteratureRefresh(slug: string) {
  const qc = useQueryClient();
  return useCallback(() => {
    const keys = [
      ["studio", "papers", slug],
      ["studio", "paywall", slug],
      ["studio", "live-status"],
      ["studio", "human-requests"],
      ["studio", "project", slug],
    ];
    return Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })));
  }, [qc, slug]);
}

export function useAddPdfs(slug: string) {
  const refresh = useLiteratureRefresh(slug);
  const uploadingRef = useRef(false);
  const [isUploading, setIsUploading] = useState(false);

  const addFiles = useCallback(
    async (
      files: File[],
      queueId?: string
    ): Promise<{ matched: number; changed: boolean }> => {
      if (uploadingRef.current || files.length === 0) {
        return { matched: 0, changed: false };
      }
      uploadingRef.current = true;
      setIsUploading(true);
      let matched = 0;
      const unmatchedNames: string[] = [];
      let changed = false;
      try {
        for (const file of files) {
          const fd = new FormData();
          fd.append("file", file);
          if (queueId) fd.append("queue_id", queueId);
          try {
            const res = await studioApi.post<UploadResult>(
              `/projects/${slug}/paywall-queue/upload`,
              fd
            );
            changed = true;
            if (res.resolved_queue_id) matched += 1;
            else unmatchedNames.push(file.name);
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            pushToast(`Could not add ${file.name}: ${message}`, "destructive");
          }
        }
        if (matched > 0) pushToast(matched === 1 ? "PDF added" : `${matched} PDFs added`);
        if (unmatchedNames.length === 1) {
          pushToast(`${unmatchedNames[0]} was saved as a new paper. It matched no missing one.`);
        } else if (unmatchedNames.length > 1) {
          pushToast(
            `${unmatchedNames.length} PDFs were saved as new papers. They matched no missing ones.`
          );
        }
        if (changed) await refresh();
        return { matched, changed };
      } finally {
        uploadingRef.current = false;
        setIsUploading(false);
      }
    },
    [slug, refresh]
  );
  return { addFiles, isUploading };
}

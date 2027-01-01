import { useContext, useMemo } from "react";
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query";
import type { DirEntry, FileEntry } from "./files/fileTreeUtils";
import {
  buildProjectFileIndex,
  EMPTY_PROJECT_FILE_INDEX,
  type ProjectFileIndex,
} from "./projectFileLinks";
import { studioApi } from "./studioApi";

const FALLBACK_QUERY_CLIENT = new QueryClient({
  defaultOptions: {
    queries: {
      enabled: false,
      retry: false,
    },
  },
});

interface ProjectFilesPayload {
  files?: FileEntry[];
  directories?: DirEntry[];
}

const INDEX_CACHE = new WeakMap<ProjectFilesPayload, ProjectFileIndex>();

/**
 * Shared cached index of existing files and directories for a project.
 * Reuses the exact `["studio", "files", slug]` query cache used by Files & Comments
 * and memoizes the built index per payload object via WeakMap so many mounted
 * `<AutoLinkProjectFiles>` instances share one Set/Map allocation.
 */
export function useProjectFileIndex(slug?: string | null): ProjectFileIndex {
  const ctxClient = useContext(QueryClientContext);
  const cleanSlug = slug?.trim() ?? "";

  const q = useQuery<ProjectFilesPayload>(
    {
      queryKey: ["studio", "files", cleanSlug],
      enabled: Boolean(ctxClient && cleanSlug),
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      retry: false,
      refetchOnWindowFocus: false,
      queryFn: () =>
        studioApi.get<ProjectFilesPayload>(
          `/projects/${encodeURIComponent(cleanSlug)}/files`
        ),
    },
    ctxClient ?? FALLBACK_QUERY_CLIENT
  );

  return useMemo(() => {
    if (!cleanSlug || !q.data) return EMPTY_PROJECT_FILE_INDEX;
    const cached = INDEX_CACHE.get(q.data);
    if (cached) return cached;
    const built = buildProjectFileIndex(q.data.files ?? [], q.data.directories ?? [], true);
    INDEX_CACHE.set(q.data, built);
    return built;
  }, [cleanSlug, q.data]);
}

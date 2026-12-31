import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

/** Reloads everything that shows this project after it changed. */
export function useProjectRefresh(slug: string) {
  const qc = useQueryClient();
  return useCallback(() => {
    for (const key of [
      ["project", slug],
      ["projects"],
      ["tasks", slug],
      ["provenance", slug],
      ["checklists", slug],
      ["journals"],
      ["live-status"],
      ["human-requests"],
    ]) {
      void qc.invalidateQueries({ queryKey: ["studio", ...key] });
    }
  }, [qc, slug]);
}

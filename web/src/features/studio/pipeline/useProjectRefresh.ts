import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

/** Reloads everything that shows this project after it changed. Done when the new data is there. */
export function useProjectRefresh(slug: string) {
  const qc = useQueryClient();
  return useCallback(() => {
    const keys = [
      ["project", slug],
      ["projects"],
      ["gate-packet", slug],
      ["files", slug],
      ["file", slug],
      ["tasks", slug],
      ["provenance", slug],
      ["checklists", slug],
      ["journals"],
      ["live-status"],
      ["human-requests"],
    ];
    return Promise.all(
      keys.map((key) => qc.invalidateQueries({ queryKey: ["studio", ...key] })),
    );
  }, [qc, slug]);
}

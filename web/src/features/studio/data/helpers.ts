import type { QueryClient } from "@tanstack/react-query";
import type { DatasetItem, ProjectSummary } from "../studioApi";
import type { DiscoveredDataset, MinedDatasetCandidate } from "./types";

export function refreshDatasets(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
  void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
  void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
  void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
}

export function humanizeKind(kind: string): string {
  return kind.replace(/_/g, " ");
}

/** The projects a dataset is in, with their names. */
export function projectsOf(dataset: DatasetItem, projects: ProjectSummary[]) {
  return dataset.projects.map(({ project_id: id }) => {
    const project = projects.find((p) => p.id === id);
    return { id, slug: project?.slug, name: project?.name ?? id };
  });
}

const SOURCE_LABELS: Record<string, string> = {
  zenodo: "Zenodo",
  huggingface: "Hugging Face",
  hugging_face: "Hugging Face",
  openml: "OpenML",
};

export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source.toLowerCase()] ?? source.replace(/_/g, " ");
}

export function accessLabel(accessType: string): string {
  if (accessType === "open") return "Free to download";
  if (accessType === "open_account") return "Needs a free account";
  if (accessType === "credentialed") return "Needs permission";
  return "Check the source first";
}

export function benchmarkPrompt(ds: MinedDatasetCandidate, slug?: string): string {
  return [
    `Download and register the literature-mined benchmark dataset "${ds.name}" (${ds.registry}) into OpenResearchStudio${slug ? ` project \`${slug}\`` : ""}.`,
    ds.url ? `- Official URL: ${ds.url}` : `- Verify official download URL for: ${ds.lookup_query}`,
    `- Access tier: \`${ds.access_type}\` | Used by ${ds.paper_count} similar paper(s) (${ds.total_citations} total citations).`,
    "1. Load skill `ors:baseline-comparison-and-replication` via `studio__skills_load`.",
    "2. Verify license and run `studio__scan_phi` before registering with `studio__link_local_dataset`.",
    "3. Record prior studies in `protocol/baseline_comparison.md` (Tier 1 direct re-run if code is reproducible, Tier 2 faithful re-implementation, or Tier 3 audited reported-number comparison disclosing exact split/leakage differences).",
  ].join("\n");
}

export function archivePrompt(cand: DiscoveredDataset, slug?: string): string {
  return [
    `Download and register the open dataset "${cand.title}" from ${cand.source} into OpenResearchStudio${slug ? ` project \`${slug}\`` : ""}.`,
    `- URL: ${cand.url}`,
    cand.doi ? `- DOI: ${cand.doi}` : "",
    "1. Verify license and check for PHI headers before linking or registering.",
    "2. Download into an approved local directory and register via `studio__link_local_dataset` (tier: `public`).",
  ]
    .filter(Boolean)
    .join("\n");
}

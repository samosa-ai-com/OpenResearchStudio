export type PrivacyTier = "public" | "deidentified" | "restricted-phi";
export type StorageMode = "link" | "copy";

export interface LocalItem {
  path: string;
  name: string;
  is_dir: boolean;
}

export interface DiscoveredDataset {
  source: string;
  dataset_id: string;
  title: string;
  doi?: string;
  license?: string;
  downloads?: number;
  url: string;
}

export interface MinedPaperRef {
  title: string;
  year: number | null;
  venue: string;
  doi: string | null;
  pmid: string | null;
  citation_count: number;
  publisher_url: string;
  from_saved_library: boolean;
  code_urls: string[];
  code_url_detected: boolean;
  metric_snippets: string[];
}

export interface MinedDatasetCandidate {
  dataset_key: string;
  name: string;
  registry: string;
  url: string | null;
  access_type: "open" | "open_account" | "credentialed" | "unverified" | string;
  modality: string;
  source_confidence: string;
  lookup_query: string;
  papers: MinedPaperRef[];
  paper_count: number;
  total_citations: number;
  code_available_papers: number;
  comparison_note: string;
}

export interface MinedLiteratureResponse {
  topic: string;
  queries_run: string[];
  papers_analyzed: number;
  saved_papers_scanned: number;
  papers_with_datasets: number;
  datasets: MinedDatasetCandidate[];
  errors: Array<{ source: string; error: string }>;
}

export interface PilotReport {
  file: string;
  sampled_rows: number;
  column_count: number;
  columns: string[];
  missing_pct: number;
  has_group_id: boolean;
  phi_findings: Array<{ kind: string; severity: string; column?: string; detail?: string }>;
  feasibility_score: number;
  recommendation: "go" | "caution" | "no-go" | string;
  warnings: string[];
}

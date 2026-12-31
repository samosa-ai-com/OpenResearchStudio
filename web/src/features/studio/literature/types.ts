export interface PaperRow {
  id: string;
  title: string;
  year: number | null;
  venue: string;
  doi: string | null;
  abstract?: string | null;
  purpose: string;
  source_db: string;
  symlink_path: string | null;
  oa_pdf_url?: string | null;
  is_retracted: boolean;
}

export interface PaywallRow {
  id: string;
  title: string;
  doi: string | null;
  publisher_url: string;
  status: string;
  priority: number;
}

export interface SearchPaperResult {
  title: string;
  authors?: string[];
  year?: number;
  venue?: string;
  doi?: string;
  pmid?: string;
  arxiv_id?: string;
  abstract?: string;
  source_db?: string;
  oa_pdf_url?: string;
  is_oa?: boolean;
  publisher_url?: string;
}

export interface SearchError {
  source: string;
  error: string;
}

export interface SearchResponse {
  papers: SearchPaperResult[];
  errors?: SearchError[];
}

export interface PapersResponse {
  papers: PaperRow[];
}

export interface PaywallResponse {
  items: PaywallRow[];
}

export interface UploadResult {
  paper_id?: string;
  resolved_queue_id?: string | null;
}

export interface ProjectResponse {
  project: {
    root_path?: string;
  };
}

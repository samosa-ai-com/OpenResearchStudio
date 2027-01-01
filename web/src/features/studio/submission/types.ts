export interface JournalSpec {
  id: string;
  name: string;
  short_name?: string;
  publisher: string;
  domain_pack?: string;
  formats: string[];
  abstract_max_words: number;
  checklists?: string[];
  official_url?: string;
  author_guidelines_url?: string;
  is_custom?: boolean;
}

export interface JournalsResponse {
  journals: JournalSpec[];
}

export interface ChecklistItem {
  id: string;
  label: string;
  checked: boolean;
  note?: string;
}

export interface ChecklistSpec {
  id: string;
  title: string;
  items: ChecklistItem[];
  completed_count: number;
  total_count: number;
}

export interface ChecklistsResponse {
  checklists: ChecklistSpec[];
  completed_count: number;
  total_count: number;
  target_journal_id: string | null;
  reporting_standard: string | null;
}

export interface TemplateItem {
  id: string;
  journal_name: string;
  official_url: string;
  status: string;
}

export interface TemplatesResponse {
  templates: TemplateItem[];
}

export interface AuditorFinding {
  severity?: string;
  kind?: string;
  file?: string;
  line?: number;
  citation_key?: string;
  label?: string;
  source?: string;
  excerpt?: string;
  offset?: number;
  expected?: string | number;
  actual?: string | number;
  reported?: string | number;
  finding_hash?: string;
  detail?: string;
  message?: string;
}

export interface SingleAuditorResult {
  passed: boolean;
  checked_count?: number;
  abstract_words?: number;
  abstract_limit?: number;
  findings: AuditorFinding[];
  waived_findings?: AuditorFinding[];
}

export interface AuditorResult {
  all_passed: boolean;
  auditors: Record<string, SingleAuditorResult>;
}

export interface SubmissionBundleItem {
  filename: string;
  rel_path: string;
  size_bytes: number;
  modified_at: string;
  download_url: string;
}

export interface BundleExportResult {
  rel_path: string;
  included_files: number;
  download_url: string;
}

export interface CompilePdfResult {
  ok: boolean;
  pdf_rel_path?: string;
  warnings?: string[];
  log_excerpt?: string;
}

export interface ExportDocxResult {
  ok: boolean;
  docx_rel_path?: string;
}

export interface VerifyBundleResult {
  ok?: boolean;
  signature_verified?: boolean;
}

export interface ReviewRole {
  role?: string;
  title: string;
  focus?: string;
  prompt: string;
}

export interface ReviewFinding {
  severity?: string;
  section?: string;
  finding?: string;
  issue?: string;
  detail?: string;
  recommendation?: string;
}

export interface ReviewReport {
  id: string;
  reviewer_role: string;
  verdict: string;
  summary?: string;
  findings?: ReviewFinding[];
}

export interface ReviewPacket {
  id: string;
  round_num: number;
  status?: string;
  created_at?: string;
  roles: ReviewRole[];
  reports: ReviewReport[];
}

export interface AiTwinInfo {
  manifest: Record<string, unknown>;
  manifest_chars: number;
  manifest_tokens_est: number;
  budget_chars: number;
  claims_count: number;
  repro_recipe: {
    step_count: number;
    steps: Array<{ id: string; kind: string; freshness?: string; script_path?: string }>;
  };
  signing_key_fingerprint: string;
}

export interface WaiveFindingInput {
  auditorName: string;
  findingHash: string;
  rationale: string;
}

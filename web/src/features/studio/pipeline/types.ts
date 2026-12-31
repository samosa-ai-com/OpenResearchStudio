import type { PhaseDriftSummary, ProjectSummary } from "../studioApi";

export interface GateRow {
  gate_key: string;
  title: string;
  status: string;
  unlocks_stage: string;
  summary: string;
  reviewer_note: string;
  decided_by: string | null;
  decided_at?: string | null;
  attestation_id: string | null;
  brief_path?: string;
  required_artifacts?: string[];
  missing_checks?: string[];
}

export interface TaskRow {
  id: string;
  title: string;
  description?: string;
  owner: string;
  phase: string;
  category: string;
  status: string;
  checklist?: Array<{ text?: string; label?: string; done?: boolean }>;
}

export interface CommitRow {
  sha: string;
  short_sha: string;
  subject: string;
  date: string;
  agent_role: string;
  phase: string;
}

export interface CommitDetail {
  sha: string;
  summary: string;
  stat: string;
}

export interface BatchQcRow {
  id: string;
  batch_label: string;
  record_count: number;
  qc_status: string;
  metrics: Record<string, unknown>;
  anomalies: string[];
  advice_markdown: string;
  created_at: string;
}

export interface ProvenanceSnapshot {
  id: string;
  trigger: string;
  root_hash: string;
  git_commit_sha: string | null;
  file_count: number;
  dir_count: number;
  bytes_hashed: number;
  note: string;
  created_at: string;
}

export interface RevisionRow {
  id: string;
  title: string;
  impact_class: string;
  status: string;
  rationale: string;
  options?: Array<{ label?: string; name?: string; description?: string; detail?: string; trade_offs?: string }>;
}

export interface ProjectDetail {
  project: ProjectSummary;
  gates: GateRow[];
  commits: CommitRow[];
  batches: BatchQcRow[];
  phase_drift?: PhaseDriftSummary;
  revisions: RevisionRow[];
}

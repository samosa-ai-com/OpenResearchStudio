export interface HumanRequestDTO {
  id: string;
  project_id: string | null;
  project_slug: string | null;
  project_name: string | null;
  kind:
    | "dataset_download"
    | "paper_or_pdf"
    | "file_upload"
    | "decision_or_input"
    | "credential_or_secret"
    | "manual_action"
    | string;
  title: string;
  reason: string;
  instructions: string;
  target_url: string;
  expected_artifact: string;
  destination_hint: string;
  privacy_tier: "public" | "deidentified" | "restricted-phi" | string;
  priority: "blocking" | "high" | "normal" | "low" | string;
  status: "open" | "fulfilled" | "dismissed" | string;
  requested_by: string;
  response_text: string;
  response_artifact: string;
  response_meta: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  action_url: string;
}

export interface PivotInboxItem {
  id: string;
  project_id: string;
  project_slug: string;
  project_name: string;
  revision_type: string;
  impact_class: string;
  title: string;
  rationale: string;
  options: Array<{ label?: string; name?: string; description?: string; detail?: string; trade_offs?: string }>;
  created_at: string;
}

export interface TaskInboxItem {
  id: string;
  project_id: string;
  project_slug: string;
  project_name: string;
  title: string;
  description: string;
  owner: string;
  phase: string;
  category: string;
  status: string;
  updated_at: string;
}

export interface InboxResponse {
  requests: HumanRequestDTO[];
  counts: {
    open: number;
    fulfilled: number;
    dismissed: number;
    blocking: number;
    pending_gates?: number;
    open_pivots?: number;
    open_human_tasks?: number;
    open_paywall?: number;
    open_templates?: number;
    blocker_comments?: number;
    unreviewed_phi?: number;
    failed_batches?: number;
    phase_drift?: number;
    dismissed_alerts?: number;
    total_actionable?: number;
  };
  pending_gates: Array<{
    gate_key: string;
    status?: string;
    title: string;
    summary: string;
    project_slug: string;
    project_name: string;
  }>;
  open_pivots?: PivotInboxItem[];
  open_human_tasks?: TaskInboxItem[];
  open_paywall_items: Array<{
    id: string;
    title: string;
    doi: string | null;
    publisher_url: string;
    project_slug: string;
    project_name: string;
  }>;
  open_template_items: Array<{
    id: string;
    journal_name: string;
    official_url: string;
    project_slug: string;
    project_name: string;
  }>;
  blocker_comments?: Array<{
    id: string;
    artifact_path: string;
    body: string;
    severity: string;
    author_role: string;
    project_slug: string;
    project_name: string;
    fingerprint?: string;
  }>;
  unreviewed_phi_datasets?: Array<{
    id: string;
    name: string;
    privacy_tier: string;
    unreviewed_high_phi_count: number;
    project_slug: string | null;
    project_name: string | null;
  }>;
  failed_batches?: Array<{
    id: string;
    batch_label: string;
    record_count: number;
    anomalies: string[];
    project_slug: string;
    project_name: string;
    fingerprint?: string;
  }>;
  phase_drift_items?: Array<{
    project_id: string;
    project_slug: string;
    project_name: string;
    recorded_phase: string;
    detected_stage: string;
    bypassed_gates: string[];
    summary: string;
    fingerprint?: string;
  }>;
  dismissed_alerts?: DismissedAlertItem[];
  total_actionable?: number;
}

export interface DismissedAlertItem {
  alert_kind: "phase_drift" | "failed_batch" | "comment_alert" | string;
  entity_id: string;
  title: string;
  summary: string;
  project_slug: string | null;
  project_name: string | null;
  acknowledged_at: string | null;
  note: string;
}

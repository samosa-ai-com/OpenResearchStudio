/* eslint-disable @typescript-eslint/no-explicit-any */

export interface DomainPackInfo {
  id: string;
  group?: string;
  label: string;
  short_label: string;
  description: string;
  skill_preset?: string | null;
  order?: number;
  enabled?: boolean;
  skills_count?: number;
  journals_count?: number;
  checklists_count?: number;
}

export interface PhaseDriftSummary {
  out_of_sync: boolean;
  recorded_phase: string;
  detected_stage: string;
  evidence: string[];
  bypassed_gates: string[];
  summary: string;
  acknowledged?: boolean;
  acknowledged_at?: string | null;
  acknowledged_note?: string;
  fingerprint?: string;
}

export interface ProjectSummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  domain_pack: string;
  secondary_domain_packs?: string[];
  deliverable_type: string;
  rigor_mode?: "exploratory" | "standard" | "preregistered_clinical";
  autonomy_mode?: "supervised" | "delegated_gates" | "autopilot_to_submission";
  delegated_gates?: string[];
  current_phase: string;
  workflow_status: string;
  target_journal_id: string | null;
  reporting_standard: string | null;
  root_path: string;
  open_comments_count: number;
  pending_gate: string | null;
  pending_gate_status?: string | null;
  pending_pivots_count?: number;
  data_tiers: string[];
  pending_human_tasks: number;
  pending_joint_tasks?: number;
  pending_ai_tasks: number;
  blocked_tasks_count?: number;
  papers_count?: number;
  phase_drift?: PhaseDriftSummary;
  updated_at: string;
}

export interface PhiFindingItem {
  kind: string;
  severity: string;
  column?: string;
  file?: string;
  detail?: string;
  finding_hash?: string;
  disposition?: "unreviewed" | "dismissed_fp" | "confirmed_phi" | "remediated";
  category?: string;
  review?: { decision: string; note: string; decided_at: string } | null;
}

export interface DatasetItem {
  id: string;
  name: string;
  source_kind: string;
  storage_mode: string;
  local_path: string;
  privacy_tier: "public" | "deidentified" | "restricted-phi";
  sha256_root: string;
  size_bytes: number;
  file_count: number;
  schema: { format?: string; columns?: string[]; sample_rows?: string[][]; signal_count?: number; duration_s?: number; shape?: number[]; modality_note?: string };
  phi_findings: PhiFindingItem[];
  phi_attestation?: { basis?: string; note?: string; attested_at?: string };
  column_tags?: Record<string, "safe" | "quasi-id" | "phi">;
  unreviewed_high_phi_count?: number;
  projects: Array<{ project_id: string; role: string }>;
}

export interface CommentItem {
  id: string;
  project_id: string;
  artifact_path: string;
  artifact_kind: string;
  anchor: Record<string, any>;
  artifact_sha256: string;
  live_sha256: string;
  stale_anchor: boolean;
  author_role: string;
  body: string;
  severity: string;
  status: string;
  created_at: string;
  replies: Array<{ id: string; author_role: string; body: string; created_at: string }>;
}

export interface StudioApiError extends Error {
  code?: string;
}

export function getApiErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: any = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { detail: res.ok ? "Invalid JSON response from server" : text.slice(0, 240) };
    }
  }
  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new Event("ors:unauthenticated"));
    }
    const err: StudioApiError = new Error(
      data?.error?.message || data?.detail || `HTTP ${res.status}`
    );
    const code = data?.error?.code;
    err.code = typeof code === "string" ? code : undefined;
    throw err;
  }
  return data as T;
}

export const studioApi = {
  get: <T>(path: string) => req<T>(`/api/v1/studio${path}`),
  post: <T>(path: string, body?: unknown) =>
    req<T>(`/api/v1/studio${path}`, {
      method: "POST",
      body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
    }),
  put: <T>(path: string, body?: unknown) =>
    req<T>(`/api/v1/studio${path}`, {
      method: "PUT",
      body: JSON.stringify(body ?? {}),
    }),
  patch: <T>(path: string, body?: unknown) =>
    req<T>(`/api/v1/studio${path}`, {
      method: "PATCH",
      body: JSON.stringify(body ?? {}),
    }),
  del: <T>(path: string) => req<T>(`/api/v1/studio${path}`, { method: "DELETE" }),
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

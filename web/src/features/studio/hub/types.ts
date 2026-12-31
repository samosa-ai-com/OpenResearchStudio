export interface SkillRow {
  id: string;
  name: string;
  description: string;
  domain: string;
  phase: string;
  category: string;
  rigidity: string;
  origin: string;
  source_repo: string;
  license: string;
  audit_status: string;
  audit_notes?: string;
  precedence: number;
  enabled: boolean;
  language: string;
}

interface Facet {
  value: string;
  count: number;
}

export interface SkillCounts {
  total: number;
  verified: number;
  patched: number;
  quarantined: number;
  enabled: number;
  disabled: number;
  non_english: number;
}

export interface SkillsResponse {
  skills: SkillRow[];
  total: number;
  counts: SkillCounts;
  facets: {
    domains: Facet[];
    categories: Facet[];
    source_repos: Facet[];
    languages: Facet[];
  };
}

export interface MemoryRow {
  id: string;
  scope: "lab" | "project" | string;
  project_id: string | null;
  category: string;
  title: string;
  lesson: string;
  applies_when: string;
  tags: string[];
  status: "active" | "proposed" | "archived" | string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface MemoryResponse {
  entries: MemoryRow[];
  counts: {
    total: number;
    active: number;
    proposed: number;
    archived: number;
    agent_authored: number;
    human_authored: number;
  };
}

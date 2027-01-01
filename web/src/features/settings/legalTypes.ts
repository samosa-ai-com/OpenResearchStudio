export interface LegalDocumentItem {
  id: string;
  title: string;
  short_title: string;
  summary: string;
  last_updated: string;
  content: string;
}

export interface LegalBundleResponse {
  policy_version: number;
  effective_date: string;
  effective_date_display: string;
  publisher: string;
  registered_office: string;
  contact_email: string;
  website: string;
  license: string;
  terms_accepted: boolean;
  accepted_version: number;
  accepted_at: string | null;
  documents: LegalDocumentItem[];
}

export const RESEARCH_RESPONSIBILITY_HIGHLIGHTS: string[] = [
  "AI agents can fabricate citations, statistics, proofs, or code — you must independently verify every claim before publishing.",
  "Deterministic auditors and Gates 1–5 are decision-support aids only, not certifications of scientific validity or journal acceptance.",
  "Privacy tiers and PHI scanning are best-effort helpers — not HIPAA/GDPR/FERPA certification, not a BAA, and never medical advice or a substitute for IRB approval.",
  "You retain 100% ownership of your research data and remain responsible for backups, network security, agent actions, and paywall/copyright compliance.",
];

export const FALLBACK_LEGAL_PUBLISHER = "Samosa AI Private Limited";
export const FALLBACK_LEGAL_CONTACT_EMAIL = "contact@samosa-ai.com";

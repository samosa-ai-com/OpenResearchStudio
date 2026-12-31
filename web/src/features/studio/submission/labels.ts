import { agentPrompts } from "../agentPrompts";
import type { AuditorFinding, AuditorResult, SingleAuditorResult } from "./types";

export const AUDITOR_LABELS: Record<string, string> = {
  citation_verifier: "Citations",
  numeric_diff: "Numbers",
  integrity_auditor: "Data and scripts",
  phi_scanner: "Patient data and passwords",
  style_lint: "Journal style",
  dual_consistency: "Version for AI readers",
};

export const AUDITOR_ORDER = [
  "citation_verifier",
  "numeric_diff",
  "integrity_auditor",
  "phi_scanner",
  "style_lint",
  "dual_consistency",
];

export const RUN_CHECKS_TEST_ID = "ask-agent-run-auditors";

export function runChecksPrompt(slug: string): string {
  return agentPrompts.runAuditors(slug);
}

export function runChecksPath(slug: string): string {
  return `/projects/${slug}/auditors/run`;
}

export function leaveFindingPath(slug: string): string {
  return `/projects/${slug}/auditors/waivers`;
}

export interface AuditorEntry {
  name: string;
  result: SingleAuditorResult;
}

export function auditEntries(audit: AuditorResult): AuditorEntry[] {
  const names = [
    ...AUDITOR_ORDER,
    ...Object.keys(audit.auditors).filter((name) => !AUDITOR_ORDER.includes(name)),
  ];
  return names
    .filter((name) => audit.auditors[name])
    .map((name) => ({ name, result: audit.auditors[name] }));
}

export function auditorLabel(name: string): string {
  return AUDITOR_LABELS[name] ?? name.replace(/_/g, " ");
}

const FORMAT_LABELS: Record<string, string> = {
  latex: "LaTeX",
  docx: "Word",
  pdf: "PDF",
};

export function formatsWords(formats: string[]): string {
  const words = formats.map((format) => FORMAT_LABELS[format] ?? format);
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

export function normalizeStandardId(std: string | null | undefined): string {
  if (!std) return "";
  return std.toLowerCase().replace(/\+/g, "_plus_").replace(/[-\s]+/g, "_");
}

export function findingSentence(finding: AuditorFinding): string {
  if (finding.detail) return finding.detail;
  if (finding.message) return finding.message;
  return finding.kind ? finding.kind.replace(/_/g, " ") : "";
}

export function verdictLabel(verdict: string): {
  label: string;
  tone: "success" | "warning" | "danger" | "neutral";
} {
  if (verdict === "accept") return { label: "Ready to submit", tone: "success" };
  if (verdict === "minor_revision") return { label: "Small changes needed", tone: "warning" };
  if (verdict === "major_revision") return { label: "Large changes needed", tone: "danger" };
  if (verdict === "reject") return { label: "Not ready", tone: "danger" };
  return { label: verdict.replace(/_/g, " "), tone: "neutral" };
}

export function severityLabel(severity: string): {
  label: string;
  tone: "danger" | "warning";
} {
  const important = severity === "critical" || severity === "high" || severity === "major";
  return {
    label: severity.charAt(0).toUpperCase() + severity.slice(1),
    tone: important ? "danger" : "warning",
  };
}

export function resumeMessage(slug: string): string {
  return [
    `Resume OpenResearchStudio project "${slug}".`,
    `1. Read \`.ors/manifest.json\` (or call \`studio__project_overview("${slug}")\`) and search Second Brain memory with \`studio__memory_search\` first, then follow \`.ors/claims_index.json\` and \`.ors/repro_recipe.json\`.`,
    "2. Keep literature reviews comprehensive (>=50-100+ screened papers where warranted), read/fetch full-text PDFs instead of abstract-only summaries (queue paywalled papers for human retrieval), and verify dataset provenance independently.",
    "3. Delegate independent parallel tasks (screening, baseline comparisons, 3-persona peer reviews) to sub-agents when supported, and record durable lessons learned via `studio__memory_record` (`lab_context`, `lessons_learned`, `preferences`, or `study_summaries`).",
  ].join("\n");
}

export function fullTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

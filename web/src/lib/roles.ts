export interface BuiltInRoleMeta {
  slug: string;
  displayName: string;
  shortName: string;
  subtitle: string;
  tier: "primary" | "restricted";
}

export const BUILT_IN_ROLES: Record<string, BuiltInRoleMeta> = {
  "lead-researcher": {
    slug: "lead-researcher",
    displayName: "Full Researcher",
    shortName: "Full Researcher",
    subtitle: "Default — Read, write, run experiments & configure Studio",
    tier: "primary",
  },
  "data-curator": {
    slug: "data-curator",
    displayName: "Data & PHI Curator",
    shortName: "Data & PHI Curator",
    subtitle: "Datasets, PHI scanning & QC only — cannot edit manuscripts",
    tier: "restricted",
  },
  reviewer: {
    slug: "reviewer",
    displayName: "Blind Peer Reviewer",
    shortName: "Blind Peer Reviewer",
    subtitle: "Read-only + submit review reports — cannot modify files",
    tier: "restricted",
  },
  "advisory-qa": {
    slug: "advisory-qa",
    displayName: "Read-Only Advisor",
    shortName: "Read-Only Advisor",
    subtitle: "Inspect & answer questions only — zero write access",
    tier: "restricted",
  },
};

export function isBuiltInRole(slug: string | null | undefined): boolean {
  if (!slug) return false;
  return slug in BUILT_IN_ROLES;
}

export function isPrimaryRole(slug: string | null | undefined): boolean {
  if (!slug) return false;
  return BUILT_IN_ROLES[slug]?.tier === "primary";
}

export function isRestrictedRole(slug: string | null | undefined): boolean {
  if (!slug) return false;
  return BUILT_IN_ROLES[slug]?.tier === "restricted";
}

export function getRoleDisplayName(
  slug: string | null | undefined,
  fallbackName?: string | null
): string {
  if (slug && slug in BUILT_IN_ROLES) {
    return BUILT_IN_ROLES[slug].displayName;
  }
  return fallbackName?.trim() || slug?.trim() || "Custom Role";
}

export function getRoleSubtitle(slug: string | null | undefined): string | null {
  if (!slug) return null;
  return BUILT_IN_ROLES[slug]?.subtitle ?? null;
}

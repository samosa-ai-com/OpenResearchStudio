import { describe, expect, it } from "vitest";
import {
  getRoleDisplayName,
  getRoleSubtitle,
  isBuiltInRole,
  isPrimaryRole,
  isRestrictedRole,
} from "./roles";

describe("roles metadata", () => {
  it("maps built-in role slugs to clear researcher-friendly display names", () => {
    expect(getRoleDisplayName("lead-researcher", "Lead Researcher")).toBe("Full Researcher");
    expect(getRoleDisplayName("data-curator", "Data Curator")).toBe("Data & PHI Curator");
    expect(getRoleDisplayName("reviewer", "Independent Reviewer")).toBe("Blind Peer Reviewer");
    expect(getRoleDisplayName("advisory-qa", "Advisory Q&A")).toBe("Read-Only Advisor");
  });

  it("preserves custom role display names verbatim", () => {
    expect(getRoleDisplayName("custom-biostat", "Biostats Helper")).toBe("Biostats Helper");
    expect(getRoleSubtitle("custom-biostat")).toBeNull();
    expect(isBuiltInRole("custom-biostat")).toBe(false);
  });

  it("classifies primary vs restricted built-in roles", () => {
    expect(isPrimaryRole("lead-researcher")).toBe(true);
    expect(isRestrictedRole("lead-researcher")).toBe(false);
    expect(isRestrictedRole("data-curator")).toBe(true);
    expect(isRestrictedRole("reviewer")).toBe(true);
    expect(isRestrictedRole("advisory-qa")).toBe(true);
    expect(getRoleSubtitle("lead-researcher")).toMatch(/Default/i);
  });
});

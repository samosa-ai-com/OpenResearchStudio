import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as askModule from "@/components/ui/ask";
import HubPage from "./HubPage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeSkills(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    id: idx === 0 ? "ors:comprehensive-literature-review" : `test:skill-${idx}`,
    name: idx === 0 ? "Comprehensive Literature Review" : `Research Skill ${idx}`,
    description: `Methodology guidance for item ${idx}.`,
    domain: idx === 0 ? "general" : "biomedical-engineering",
    phase: idx === 0 ? "lit_review" : "full_analysis",
    category: "domain",
    rigidity: "rigid",
    origin: "builtin",
    source_repo: "openresearchstudio",
    license: "MIT",
    audit_status: "verified",
    precedence: idx === 0 ? 50 : 20 - idx * 0.1,
    enabled: true,
    is_core: idx === 0,
    language: "en",
  }));
}

function renderHub() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <MemoryRouter initialEntries={["/hub"]}>
      <QueryClientProvider client={client}>
        <HubPage />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe("HubPage (M8 compact pagination, table view, core locks & quick curate)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("uses limit=12 grid view by default, switches to limit=15 compact table persisted in localStorage, locks core skills, skips core in Select Page, and renders clear Quick Curate controls", async () => {
    const allSkills = makeSkills(20);
    const requestedUrls: string[] = [];
    let resetCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/v1/studio/skills/reset-overrides" && init?.method === "POST") {
        resetCalls += 1;
        return jsonResponse({
          cleared_overrides: 4,
          updated_count: 2,
          enabled_domain_packs: ["biomedical-engineering"],
          include_non_english_skills: false,
          counts: {
            total: 20,
            verified: 20,
            patched: 0,
            quarantined: 0,
            enabled: 20,
            disabled: 0,
            non_english: 0,
            core_protected: 7,
            overrides: 0,
          },
        });
      }
      if (url.startsWith("/api/v1/studio/skills/ors%3Acomprehensive-literature-review")) {
        return jsonResponse({
          ...allSkills[0],
          section: null,
          truncated: false,
          content: "# Comprehensive Literature Review\n\nAlways conduct exhaustive searches.",
        });
      }
      if (url.startsWith("/api/v1/studio/skills?")) {
        requestedUrls.push(url);
        const parsed = new URL(url, "http://test");
        const limit = Number(parsed.searchParams.get("limit") ?? "12");
        const offset = Number(parsed.searchParams.get("offset") ?? "0");
        return jsonResponse({
          skills: allSkills.slice(offset, offset + limit),
          total: allSkills.length,
          counts: {
            total: 20,
            verified: 20,
            patched: 0,
            quarantined: 0,
            enabled: 20,
            disabled: 0,
            non_english: 0,
            core_protected: 7,
            overrides: 4,
          },
          facets: {
            domains: [{ value: "biomedical-engineering", count: 19 }],
            categories: [{ value: "domain", count: 20 }],
            source_repos: [{ value: "openresearchstudio", count: 20 }],
            languages: [{ value: "en", count: 20 }],
          },
        });
      }
      if (url.startsWith("/api/v1/studio/memory")) {
        return jsonResponse({
          entries: [],
          counts: { total: 0, active: 0, proposed: 0, archived: 0, agent_authored: 0, human_authored: 0 },
        });
      }
      if (url.startsWith("/api/v1/studio/projects")) {
        return jsonResponse({ projects: [] });
      }
      return jsonResponse({});
    });

    renderHub();

    // Auto-Selection explainer & clear Quick Curate bar (no Biomedical Core / English Only buttons)
    await screen.findByText(/How skill auto-selection works:/i);
    const manageLinks = screen.getAllByRole("link", { name: /Manage 12 Fields/i });
    expect(manageLinks[0].getAttribute("href")).toBe("/settings?tab=defaults");

    expect(screen.getByRole("button", { name: "Hide Generic Personas" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide Non-English" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: /Reset Overrides to Active Fields \(4\)/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Biomedical Core" })).toBeNull();
    expect(screen.queryByRole("button", { name: "English Only" })).toBeNull();

    // Default Grid requests limit=12
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes("limit=12&offset=0"))).toBe(true);
    });

    // Both top & bottom pagination bars render
    const pagers = screen.getAllByRole("navigation", { name: "Skills catalog pagination" });
    expect(pagers).toHaveLength(2);
    expect(pagers[0].textContent).toContain("Page 1 of 2");
    expect(pagers[1].textContent).toContain("Page 1 of 2");

    // Core skill renders locked badge and disabled Select checkbox
    expect(screen.getByText("Core · Always On")).toBeTruthy();
    const coreSelectCheckbox = screen.getByRole("checkbox", {
      name: "Select Comprehensive Literature Review for bulk action",
    }) as HTMLInputElement;
    expect(coreSelectCheckbox.disabled).toBe(true);

    // Select Page selects only the 11 non-core skills on page 1
    const selectPage = screen.getByRole("checkbox", { name: /Select Page/i });
    fireEvent.click(selectPage);
    await screen.findByText("11 selected");

    // Navigate to page 2
    fireEvent.click(within(pagers[1]).getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes("limit=12&offset=12"))).toBe(true);
    });

    // Switch to Compact Table view -> requests limit=15&offset=0 (no stale offset=12!) and persists in localStorage
    const beforeTableCount = requestedUrls.length;
    fireEvent.click(screen.getByTestId("skills-view-table"));
    await waitFor(() => {
      expect(screen.getByRole("table")).toBeTruthy();
    });
    expect(window.localStorage.getItem("ors:hub:skillsView")).toBe("table");
    const newUrls = requestedUrls.slice(beforeTableCount);
    expect(newUrls.some((u) => u.includes("limit=15&offset=0"))).toBe(true);
    expect(newUrls.some((u) => u.includes("limit=15&offset=12"))).toBe(false);

    // Open Core skill drawer -> shows Core · Always On badge and disabled button
    fireEvent.click(screen.getByRole("button", { name: "Comprehensive Literature Review" }));
    const dialog = await screen.findByRole("dialog", { name: /Skill details: Comprehensive Literature Review/i });
    expect(within(dialog).getByText("Core · Always On")).toBeTruthy();
    const lockedBtn = within(dialog).getByRole("button", {
      name: /Core Skill · Always Active/i,
    }) as HTMLButtonElement;
    expect(lockedBtn.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close skill drawer" }));

    // Trigger Reset Overrides -> confirm dialog -> POST /skills/reset-overrides
    const confirmSpy = vi.spyOn(askModule, "askToConfirm").mockResolvedValue(true);
    fireEvent.click(screen.getByRole("button", { name: /Reset Overrides to Active Fields/i }));
    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(resetCalls).toBe(1);
    });
    expect(confirmSpy.mock.calls[0]?.[0]?.title).toContain("Reset manual overrides");
  });
});

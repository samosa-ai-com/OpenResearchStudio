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

function makeMemories(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `mem-${idx}`,
    scope: "lab",
    project_id: null,
    category: "lessons_learned",
    title: `Lab Memory ${idx + 1}`,
    lesson: `Detailed lesson body for memory ${idx + 1}. Always cross-check validation splits.`,
    applies_when: `Running workflow ${idx + 1}`,
    tags: ["qa"],
    status: "active",
    created_by: idx % 2 === 0 ? "agent-1" : "human",
    created_at: "2027-01-01T00:00:00Z",
    updated_at: "2027-01-01T00:00:00Z",
  }));
}

const DOMAIN_PACKS = [
  {
    id: "biomedical-engineering",
    label: "Biomedical Engineering & Clinical AI",
    short_label: "Biomedical",
    description: "Clinical studies and biosignals.",
    group: "health_life",
    skills_count: 563,
    journals_count: 10,
    checklists_count: 4,
    enabled: true,
  },
  {
    id: "mathematics",
    label: "Mathematics & Computational Theory",
    short_label: "Mathematics",
    description: "Proofs, combinatorics, symbolic math.",
    group: "math_computing",
    skills_count: 8,
    journals_count: 7,
    checklists_count: 3,
    enabled: false,
  },
];

function renderHub(initialUrl = "/hub") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <MemoryRouter initialEntries={[initialUrl]}>
      <QueryClientProvider client={client}>
        <HubPage />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe("HubPage (M8 compact pagination, name-only skills, inline fields & paginated memory)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("defaults to active-only name-only skills (limit=12 grid, limit=15 table), locks core skills, syncs Active Fields inline, and resets overrides", async () => {
    const allSkills = makeSkills(20);
    const requestedUrls: string[] = [];
    let resetCalls = 0;
    let savedPacks: string[] | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/v1/studio/domain-packs") {
        return jsonResponse({
          domain_packs: DOMAIN_PACKS,
          enabled_domain_packs: ["biomedical-engineering"],
        });
      }
      if (url === "/api/v1/studio/preferences" && (!init?.method || init.method === "GET")) {
        return jsonResponse({
          preferences: {
            enabled_domain_packs: ["biomedical-engineering"],
            default_domain_pack: "biomedical-engineering",
          },
        });
      }
      if (url === "/api/v1/studio/preferences" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body ?? "{}"));
        savedPacks = body.enabled_domain_packs;
        return jsonResponse({ preferences: body });
      }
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
            domains: [
              { value: "general", count: 1 },
              { value: "biomedical-engineering", count: 19 },
            ],
            categories: [{ value: "domain", count: 20 }],
            source_repos: [{ value: "openresearchstudio", count: 20 }],
            languages: [{ value: "en", count: 20 }],
          },
        });
      }
      if (url.startsWith("/api/v1/studio/memory")) {
        return jsonResponse({
          entries: [],
          total: 0,
          counts: { total: 0, active: 0, proposed: 0, archived: 0, agent_authored: 0, human_authored: 0 },
        });
      }
      if (url.startsWith("/api/v1/studio/projects")) {
        return jsonResponse({ projects: [] });
      }
      return jsonResponse({});
    });

    renderHub();

    // Active Fields bar with inline editor
    expect(await screen.findByTestId("hub-active-field-biomedical-engineering")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide Generic Personas" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide Non-English" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: /Reset Overrides \(4\)/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Biomedical Core" })).toBeNull();
    expect(screen.queryByRole("button", { name: "English Only" })).toBeNull();

    // Defaults to Active Only (enabled_filter=enabled) and limit=12
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes("enabled_filter=enabled") && u.includes("limit=12&offset=0"))).toBe(true);
    });

    // Short descriptions are NOT rendered on Grid cards
    expect(screen.queryByText("Methodology guidance for item 0.")).toBeNull();
    expect(screen.queryByText("Methodology guidance for item 1.")).toBeNull();

    // Inline Edit Fields updates PUT /api/v1/studio/preferences
    fireEvent.click(screen.getByTestId("hub-edit-fields-btn"));
    fireEvent.click(await screen.findByTestId("toggle-field-pack-mathematics"));
    fireEvent.click(screen.getByTestId("hub-save-fields-btn"));
    await waitFor(() => {
      expect(savedPacks).toEqual(["biomedical-engineering", "mathematics"]);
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
    fireEvent.click(screen.getByRole("checkbox", { name: /Select Page/i }));
    await screen.findByText("11 selected");

    // Navigate to page 2
    fireEvent.click(within(pagers[1]).getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes("limit=12&offset=12"))).toBe(true);
    });

    // Switch to Compact Table view -> requests limit=15&offset=0 and persists in localStorage
    const beforeTableCount = requestedUrls.length;
    fireEvent.click(screen.getByTestId("skills-view-table"));
    await waitFor(() => {
      expect(screen.getByRole("table")).toBeTruthy();
    });
    expect(window.localStorage.getItem("ors:hub:skillsView")).toBe("table");
    const newUrls = requestedUrls.slice(beforeTableCount);
    expect(newUrls.some((u) => u.includes("limit=15&offset=0"))).toBe(true);
    expect(newUrls.some((u) => u.includes("limit=15&offset=12"))).toBe(false);
    // Short descriptions are NOT rendered in Table view either
    expect(screen.queryByText("Methodology guidance for item 0.")).toBeNull();

    // Open Core skill drawer -> full description IS shown in drawer + locked control
    fireEvent.click(screen.getByRole("button", { name: "Comprehensive Literature Review" }));
    const dialog = await screen.findByRole("dialog", { name: /Skill details: Comprehensive Literature Review/i });
    expect(within(dialog).getByText("Core · Always On")).toBeTruthy();
    expect(within(dialog).getByText("Methodology guidance for item 0.")).toBeTruthy();
    const lockedBtn = within(dialog).getByRole("button", {
      name: /Core Skill · Always Active/i,
    }) as HTMLButtonElement;
    expect(lockedBtn.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close skill drawer" }));

    // Trigger Reset Overrides -> confirm dialog -> POST /skills/reset-overrides
    const confirmSpy = vi.spyOn(askModule, "askToConfirm").mockResolvedValue(true);
    fireEvent.click(screen.getByRole("button", { name: /Reset Overrides/i }));
    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(resetCalls).toBe(1);
    });
  });

  it("paginates Second-Brain Memory (limit=8 cards, limit=12 table) and opens MemoryDetailDrawer", async () => {
    const allMemories = makeMemories(14);
    const memUrls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("/api/v1/studio/memory?")) {
        memUrls.push(url);
        const parsed = new URL(url, "http://test");
        const limit = Number(parsed.searchParams.get("limit") ?? "8");
        const offset = Number(parsed.searchParams.get("offset") ?? "0");
        return jsonResponse({
          entries: allMemories.slice(offset, offset + limit),
          total: allMemories.length,
          limit,
          offset,
          counts: {
            total: 14,
            active: 14,
            proposed: 0,
            archived: 0,
            agent_authored: 7,
            human_authored: 7,
          },
        });
      }
      if (url === "/api/v1/studio/domain-packs") {
        return jsonResponse({ domain_packs: DOMAIN_PACKS, enabled_domain_packs: ["biomedical-engineering"] });
      }
      if (url === "/api/v1/studio/preferences") {
        return jsonResponse({ preferences: { enabled_domain_packs: ["biomedical-engineering"] } });
      }
      if (url.startsWith("/api/v1/studio/skills?")) {
        return jsonResponse({
          skills: [],
          total: 0,
          counts: { total: 0, verified: 0, patched: 0, quarantined: 0, enabled: 0, disabled: 0, non_english: 0 },
          facets: { domains: [], categories: [], source_repos: [], languages: [] },
        });
      }
      if (url.startsWith("/api/v1/studio/projects")) {
        return jsonResponse({ projects: [] });
      }
      return jsonResponse({});
    });

    renderHub("/hub?tab=memory");

    await screen.findByText("Lab Memory 1");
    expect(memUrls.some((u) => u.includes("limit=8&offset=0"))).toBe(true);

    const pagers = screen.getAllByRole("navigation", { name: "Memory pagination" });
    expect(pagers).toHaveLength(2);
    expect(pagers[0].textContent).toContain("Page 1 of 2");

    // Open MemoryDetailDrawer
    fireEvent.click(screen.getByRole("button", { name: "Lab Memory 1" }));
    const drawer = await screen.findByRole("dialog", { name: /Memory details: Lab Memory 1/i });
    expect(within(drawer).getByText("Running workflow 1")).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "Close memory drawer" }));

    // Next page
    fireEvent.click(within(pagers[1]).getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(screen.getByText("Lab Memory 9")).toBeTruthy();
    });
    expect(memUrls.some((u) => u.includes("limit=8&offset=8"))).toBe(true);

    // Switch to Table view (limit=12, offset=0)
    fireEvent.click(screen.getByTestId("memory-view-table"));
    await waitFor(() => {
      expect(screen.getByRole("table")).toBeTruthy();
    });
    expect(window.localStorage.getItem("ors:hub:memoryView")).toBe("table");
    expect(memUrls.some((u) => u.includes("limit=12&offset=0"))).toBe(true);
  });
});

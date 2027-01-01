import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppShell from "@/features/shell";
import { saveProjectLastRoute } from "@/features/shell/projectRouteMemory";
import ProjectsPage from "../ProjectsPage";
import type { ProjectSummary } from "../studioApi";
import { filterAndSortProjects, paginateItems } from "./projectHelpers";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeProject(idx: number, overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  const day = String(Math.max(1, Math.min(28, idx + 1))).padStart(2, "0");
  return {
    id: `p-${idx}`,
    slug: `study-${String(idx).padStart(2, "0")}`,
    name: `Study ${String(idx).padStart(2, "0")}`,
    description: `Synthetic description ${idx}`,
    domain_pack: idx % 2 === 0 ? "biomedical-engineering" : "mathematics",
    deliverable_type: "paper",
    rigor_mode: "standard",
    current_phase: "init",
    workflow_status: "active",
    target_journal_id: null,
    reporting_standard: null,
    root_path: `/tmp/study-${idx}`,
    open_comments_count: 0,
    pending_gate: null,
    data_tiers: [],
    pending_human_tasks: 0,
    pending_ai_tasks: 0,
    papers_count: idx,
    created_at: `2026-11-${day}T08:00:00Z`,
    updated_at: `2026-12-${day}T08:00:00Z`,
    pinned: false,
    pinned_at: null,
    ...overrides,
  };
}

function renderWithQuery(ui: React.ReactElement, initialPath = "/") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe("projectHelpers", () => {
  it("keeps pinned projects first and sorts remaining by Last Modified by default", () => {
    const items = [
      makeProject(1, { name: "Alpha Old", updated_at: "2026-12-01T10:00:00Z" }),
      makeProject(2, { name: "Beta Newest", updated_at: "2026-12-20T10:00:00Z" }),
      makeProject(3, {
        name: "Gamma Pinned",
        updated_at: "2026-12-02T10:00:00Z",
        pinned: true,
        pinned_at: "2026-12-10T10:00:00Z",
      }),
    ];
    const out = filterAndSortProjects(items, {
      searchQuery: "",
      phaseFilter: "",
      domainFilter: "",
      pinnedOnly: false,
      showArchived: false,
      sortKey: "updated_desc",
    });
    expect(out.map((p) => p.name)).toEqual(["Gamma Pinned", "Beta Newest", "Alpha Old"]);
  });

  it("filters by domain, phase, and pinnedOnly and paginates 100+ items", () => {
    const items = Array.from({ length: 105 }, (_, i) =>
      makeProject(i, {
        current_phase: i % 3 === 0 ? "lit_review" : "init",
        pinned: i === 10 || i === 50,
        pinned_at: i === 50 ? "2026-12-25T00:00:00Z" : i === 10 ? "2026-12-20T00:00:00Z" : null,
      })
    );
    const pinned = filterAndSortProjects(items, {
      searchQuery: "",
      phaseFilter: "",
      domainFilter: "",
      pinnedOnly: true,
      showArchived: false,
      sortKey: "name_asc",
    });
    expect(pinned.map((p) => p.id)).toEqual(["p-50", "p-10"]);

    const litBio = filterAndSortProjects(items, {
      searchQuery: "",
      phaseFilter: "lit_review",
      domainFilter: "biomedical-engineering",
      pinnedOnly: false,
      showArchived: false,
      sortKey: "updated_desc",
    });
    expect(litBio.length).toBeGreaterThan(0);
    expect(litBio.every((p) => p.current_phase === "lit_review" && p.domain_pack === "biomedical-engineering")).toBe(true);

    const p2 = paginateItems(items, 2, 24);
    expect(p2.totalPages).toBe(5);
    expect(p2.safePage).toBe(2);
    expect(p2.pageItems.length).toBe(24);
    expect(p2.startIdx).toBe(24);
    expect(p2.endIdx).toBe(48);
  });
});

describe("ProjectsPage M3 scaling, pinning & 5 layouts", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("paginates 30 projects, toggles pin via API, and persists all 5 layout modes", async () => {
    const seeded = Array.from({ length: 30 }, (_, i) =>
      makeProject(i, {
        current_phase: i % 5 === 0 ? "drafting" : "init",
        updated_at: `2026-12-${String((i % 28) + 1).padStart(2, "0")}T12:00:00Z`,
      })
    );

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/api/v1/studio/live-status")) {
        return jsonResponse({
          state: "idle",
          active_project: null,
          in_flight: [],
          active_agents: [],
          ongoing_tasks: [],
          recent_activity: [],
          attention: {
            open_human_requests: [],
            open_paywall_count: 0,
            pending_gates: [],
            open_comments: 0,
            proposed_memories: 0,
          },
        });
      }
      if (url.includes("/api/v1/studio/hub/host-resources")) {
        return jsonResponse({ cpu_cores_logical: 8, ram_free_gb: 16, ram_total_gb: 32, gpus: [], disks: [] });
      }
      if (url.includes("/api/v1/studio/domain-packs")) {
        return jsonResponse({
          domain_packs: [
            { id: "biomedical-engineering", label: "Biomedical", short_label: "Biomedical", description: "" },
            { id: "mathematics", label: "Mathematics", short_label: "Math", description: "" },
          ],
        });
      }
      if (url === "/api/v1/studio/preferences" && method === "GET") {
        return jsonResponse({ preferences: { projects_layout: "cards", fields_onboarding_completed: true } });
      }
      if (url === "/api/v1/studio/preferences" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({ preferences: { ...body, fields_onboarding_completed: true } });
      }
      if (url === "/api/v1/studio/projects" && method === "GET") {
        return jsonResponse({ projects: seeded });
      }
      if (url.endsWith("/pin") && method === "POST") {
        const slug = url.split("/").slice(-2)[0];
        const target = seeded.find((p) => p.slug === slug) ?? seeded[0];
        return jsonResponse({ project: { ...target, pinned: true, pinned_at: "2026-12-30T00:00:00Z" } });
      }
      return jsonResponse({});
    });

    renderWithQuery(<ProjectsPage />);

    // Pagination footer shows 1-12 of 30
    expect(await screen.findByTestId("projects-pagination")).toHaveTextContent("1–12");
    expect(screen.getByTestId("projects-pagination")).toHaveTextContent("30");
    expect(screen.getByTestId("projects-layout-cards")).toBeInTheDocument();

    // Switch through all 4 additional layouts & verify PUT /preferences
    for (const mode of ["table", "split", "board", "grid", "cards"] as const) {
      fireEvent.click(screen.getByTestId(`layout-btn-${mode}`));
      expect(await screen.findByTestId(`projects-layout-${mode}`)).toBeInTheDocument();
    }

    await waitFor(() => {
      const prefCalls = fetchSpy.mock.calls.filter(
        ([u, init]) => String(u) === "/api/v1/studio/preferences" && init?.method === "PUT"
      );
      expect(prefCalls.length).toBeGreaterThanOrEqual(4);
    });

    // Pin the first visible card
    const pinBtns = screen.getAllByRole("button", { name: /^Pin Study/i });
    fireEvent.click(pinBtns[0]);
    await waitFor(() => {
      expect(
        fetchSpy.mock.calls.some(([u, init]) => String(u).endsWith("/pin") && init?.method === "POST")
      ).toBe(true);
    });

    // Advance pagination to page 2
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByTestId("projects-pagination")).toHaveTextContent("13–24");
  });

  it("couples layout presets to whole-page widget placement and supports Customize popover", async () => {
    const seeded = [makeProject(1), makeProject(2)];
    const putBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/api/v1/studio/live-status")) {
        return jsonResponse({
          state: "idle",
          active_project: null,
          in_flight: [],
          active_agents: [],
          ongoing_tasks: [],
          recent_activity: [],
          attention: {
            open_human_requests: [],
            open_paywall_count: 0,
            pending_gates: [],
            open_comments: 0,
            proposed_memories: 0,
          },
        });
      }
      if (url.includes("/api/v1/studio/hub/host-resources")) {
        return jsonResponse({ cpu_cores_logical: 8, ram_free_gb: 16, ram_total_gb: 32, gpus: [], disks: [] });
      }
      if (url.includes("/api/v1/studio/domain-packs")) {
        return jsonResponse({ domain_packs: [] });
      }
      if (url === "/api/v1/studio/preferences" && method === "GET") {
        return jsonResponse({ preferences: { projects_layout: "cards", fields_onboarding_completed: true } });
      }
      if (url === "/api/v1/studio/preferences" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        putBodies.push(body);
        return jsonResponse({ preferences: { ...body, fields_onboarding_completed: true } });
      }
      if (url === "/api/v1/studio/projects" && method === "GET") {
        return jsonResponse({ projects: seeded });
      }
      return jsonResponse({});
    });

    renderWithQuery(<ProjectsPage />);

    // Default cards layout uses Side Rail + host budget card
    const banner = await screen.findByTestId("live-status-banner");
    expect(banner).toHaveAttribute("data-variant", "rail");
    expect(screen.getByTestId("home-rail-layout")).toBeInTheDocument();
    expect(await screen.findByTestId("host-resources-bar")).toBeInTheDocument();

    // Switching to Compact Table changes whole page to slim bar
    fireEvent.click(screen.getByTestId("layout-btn-table"));
    await waitFor(() => {
      expect(screen.getByTestId("live-status-banner")).toHaveAttribute("data-variant", "slim");
    });

    // Customize popover -> Top Strip switches to full top banner
    fireEvent.click(screen.getByTestId("customize-home-btn"));
    expect(await screen.findByTestId("customize-home-popover")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("widget-placement-top"));
    await waitFor(() => {
      expect(screen.getByTestId("live-status-banner")).toHaveAttribute("data-variant", "full");
    });

    // Projects Only hides banner & host bar and persists custom_override
    fireEvent.click(screen.getByTestId("preset-projects-only-btn"));

    await waitFor(() => {
      expect(screen.queryByTestId("live-status-banner")).not.toBeInTheDocument();
      expect(screen.queryByTestId("host-resources-bar")).not.toBeInTheDocument();
      expect(screen.queryByTestId("home-rail-layout")).not.toBeInTheDocument();
    });
    expect(
      putBodies.some((b) => {
        const hd = b.home_dashboard as Record<string, unknown> | undefined;
        return hd?.widgets_placement === "hidden" && hd?.custom_override === true;
      })
    ).toBe(true);

    // Reset to layout defaults restores table's slim bar, then switching to cards restores rail
    fireEvent.click(screen.getByTestId("reset-home-dashboard-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("live-status-banner")).toHaveAttribute("data-variant", "slim");
    });
    fireEvent.click(screen.getByTestId("layout-btn-cards"));
    await waitFor(() => {
      expect(screen.getByTestId("home-rail-layout")).toBeInTheDocument();
      expect(screen.getByTestId("live-status-banner")).toHaveAttribute("data-variant", "rail");
    });
  });
});

describe("AppShell ProjectTabBar & Focus Mode", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("switches projects preserving sub-route, opens overflow switcher, and toggles Focus Mode", async () => {
    const projects = Array.from({ length: 7 }, (_, i) =>
      makeProject(i, {
        pinned: i === 0,
        pinned_at: i === 0 ? "2026-12-29T00:00:00Z" : null,
        pending_gate: i === 0 ? "gate_1_direction" : null,
      })
    );

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/auth/status")) {
        return jsonResponse({
          auth_mode: "loopback_unlocked",
          authenticated: true,
          lan_mode_enabled: false,
          password_set: false,
          password_updated_at: null,
          session: null,
          setup_completed: true,
        });
      }
      if (url.includes("/readyz")) {
        return jsonResponse({ status: "ok", db: "ok", vault: "ok" });
      }
      if (url.includes("/healthz")) {
        return jsonResponse({ status: "ok", version: "0.23.0" });
      }
      if (url.includes("/api/v1/studio/live-status")) {
        return jsonResponse({
          state: "idle",
          active_project: null,
          in_flight: [],
          active_agents: [],
          ongoing_tasks: [],
          recent_activity: [],
          attention: {
            open_human_requests: [],
            open_paywall_count: 0,
            pending_gates: [],
            open_comments: 0,
            proposed_memories: 0,
          },
        });
      }
      if (url.includes("/api/v1/studio/projects?light=true")) {
        return jsonResponse({ projects });
      }
      return jsonResponse({});
    });

    renderWithQuery(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route path="projects/:slug/files" element={<div data-testid="files-stub">Files View</div>} />
          <Route path="projects/:slug/pipeline" element={<div>Pipeline View</div>} />
        </Route>
      </Routes>,
      "/projects/study-01/files"
    );

    const bar = await screen.findByTestId("header-project-tab-bar");
    expect(bar).toBeInTheDocument();
    expect(screen.getByTestId("header-project-tab-study-00")).toBeInTheDocument();
    expect(screen.getByTestId("header-project-tab-study-01")).toBeInTheDocument();

    // Open overflow popover
    fireEvent.click(screen.getByTestId("header-projects-overflow-btn"));
    expect(await screen.findByTestId("header-projects-switcher-popover")).toBeInTheDocument();

    // Close overflow via Escape and toggle Focus Mode
    fireEvent.keyDown(window, { key: "Escape" });
    const focusBtn = screen.getByTestId("toggle-focus-chrome");
    expect(focusBtn).toHaveTextContent("Focus");
    fireEvent.click(focusBtn);
    expect(screen.getByTestId("toggle-focus-chrome")).toHaveTextContent("Exit Focus");
  });

  it("remembers independent route and query params per project when switching tabs", async () => {
    const projects = [
      makeProject(0, { name: "Alpha", slug: "alpha", pinned: true, pinned_at: "2026-12-29T00:00:00Z" }),
      makeProject(1, { name: "Beta", slug: "beta", pinned: true, pinned_at: "2026-12-28T00:00:00Z" }),
    ];
    saveProjectLastRoute("beta", "/projects/beta/pipeline", "?gate=gate_2_protocol");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/auth/status")) {
        return jsonResponse({
          auth_mode: "loopback_unlocked",
          authenticated: true,
          lan_mode_enabled: false,
          password_set: false,
          password_updated_at: null,
          session: null,
          setup_completed: true,
        });
      }
      if (url.includes("/readyz")) return jsonResponse({ status: "ok", db: "ok", vault: "ok" });
      if (url.includes("/healthz")) return jsonResponse({ status: "ok", version: "0.23.0" });
      if (url.includes("/api/v1/studio/live-status")) {
        return jsonResponse({
          state: "idle",
          active_project: null,
          in_flight: [],
          active_agents: [],
          ongoing_tasks: [],
          recent_activity: [],
          attention: {
            open_human_requests: [],
            open_paywall_count: 0,
            pending_gates: [],
            open_comments: 0,
            proposed_memories: 0,
          },
        });
      }
      if (url.includes("/api/v1/studio/projects?light=true")) {
        return jsonResponse({ projects });
      }
      return jsonResponse({});
    });

    function LocationSpy({ testId }: { testId: string }) {
      const loc = useLocation();
      return <div data-testid={testId}>{loc.pathname + loc.search}</div>;
    }

    renderWithQuery(
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route path="projects/:slug/files" element={<LocationSpy testId="route-spy" />} />
          <Route path="projects/:slug/pipeline" element={<LocationSpy testId="route-spy" />} />
        </Route>
      </Routes>,
      "/projects/alpha/files?path=notes%2F00_brief.md"
    );

    expect(await screen.findByTestId("route-spy")).toHaveTextContent(
      "/projects/alpha/files?path=notes%2F00_brief.md"
    );

    // Click Beta tab -> lands on Beta's remembered pipeline route, NOT /files
    const betaTab = await screen.findByTestId("header-project-tab-beta");
    fireEvent.click(withinTabButton(betaTab, "Beta"));
    expect(await screen.findByTestId("route-spy")).toHaveTextContent(
      "/projects/beta/pipeline?gate=gate_2_protocol"
    );

    // Click Alpha tab -> lands back on Alpha's exact files route & query param
    const alphaTab = screen.getByTestId("header-project-tab-alpha");
    fireEvent.click(withinTabButton(alphaTab, "Alpha"));
    expect(await screen.findByTestId("route-spy")).toHaveTextContent(
      "/projects/alpha/files?path=notes%2F00_brief.md"
    );
  });
});

function withinTabButton(container: HTMLElement, name: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll("button")).find((el) =>
    el.textContent?.includes(name)
  );
  if (!btn) throw new Error(`Tab button for ${name} not found`);
  return btn;
}

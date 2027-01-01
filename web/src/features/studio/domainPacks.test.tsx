import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import PipelineGatesPage from "./PipelineGatesPage";
import ProjectsPage from "./ProjectsPage";
import type { ProjectSummary } from "./studioApi";

const DOMAIN_PACKS = [
  {
    id: "biomedical-engineering",
    label: "Biomedical Engineering & Clinical AI",
    short_label: "Biomedical",
    description: "Clinical studies and biosignals.",
    order: 10,
  },
  {
    id: "mathematics",
    label: "Mathematics & Computational Theory",
    short_label: "Mathematics",
    description: "Proofs, combinatorics, symbolic math.",
    order: 20,
  },
  {
    id: "computer-science-ai",
    label: "Computer Science & AI/ML",
    short_label: "CS & AI/ML",
    description: "ML benchmarks and systems.",
    order: 30,
  },
  {
    id: "physics-and-engineering",
    label: "Physics & Applied Engineering",
    short_label: "Physics & Eng",
    description: "PDE V&V, scaling, metrology.",
    order: 40,
  },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: "p-1",
    slug: "combinatorics-demo",
    name: "Combinatorics Demo",
    description: "Extremal permutation constructions.",
    domain_pack: "biomedical-engineering",
    deliverable_type: "paper",
    rigor_mode: "standard",
    current_phase: "init",
    workflow_status: "active",
    target_journal_id: null,
    reporting_standard: null,
    root_path: "/tmp/combinatorics-demo",
    open_comments_count: 0,
    pending_gate: null,
    data_tiers: [],
    pending_human_tasks: 0,
    pending_ai_tasks: 0,
    papers_count: 10,
    updated_at: "2026-12-30T08:00:00Z",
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

describe("Multi-domain Pack UI Selectors", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("lets users choose a subject pack when creating a project and shows subject badges", async () => {
    const mathProject = makeProject({
      slug: "graph-spectrum",
      name: "Graph Spectrum",
      domain_pack: "mathematics",
      secondary_domain_packs: ["computer-science-ai"],
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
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
        return jsonResponse({
          cpu_cores_logical: 8,
          ram_total_gb: 32,
          ram_free_gb: 16,
          gpus: [],
          disks: [],
        });
      }
      if (url.includes("/api/v1/studio/domain-packs")) {
        return jsonResponse({ domain_packs: DOMAIN_PACKS });
      }
      if (url.includes("/api/v1/studio/preferences")) {
        return jsonResponse({ preferences: { default_domain_pack: "mathematics" } });
      }
      if (url === "/api/v1/studio/projects" && method === "GET") {
        return jsonResponse({ projects: [mathProject] });
      }
      if (url === "/api/v1/studio/projects" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({
          project: makeProject({ ...body, id: "p-new", slug: "new-cs-study" }),
        }, 201);
      }
      return jsonResponse({});
    });

    renderWithQuery(<ProjectsPage />);

    const badge = await screen.findByTestId("project-domain-badge-graph-spectrum");
    expect(badge.textContent).toBe("Mathematics");
    expect(
      screen.getByTestId("project-secondary-badge-graph-spectrum-computer-science-ai").textContent
    ).toBe("+ CS & AI/ML");

    fireEvent.click(screen.getByTestId("new-project-btn"));
    const packSelect = await screen.findByTestId("domain-pack-select");
    expect((packSelect as HTMLSelectElement).value).toBe("auto");

    fireEvent.change(packSelect, { target: { value: "computer-science-ai" } });
    fireEvent.click(screen.getByRole("button", { name: /More options/i }));
    fireEvent.click(screen.getByTestId("create-secondary-pack-mathematics"));
    fireEvent.change(screen.getByTestId("project-name-input"), {
      target: { value: "Eval Hygiene Benchmark" },
    });
    fireEvent.click(screen.getByTestId("create-project-submit"));

    await waitFor(() => {
      const postCall = fetchSpy.mock.calls.find(
        ([u, init]) => String(u) === "/api/v1/studio/projects" && init?.method === "POST"
      );
      expect(postCall).toBeTruthy();
      expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
        name: "Eval Hygiene Benchmark",
        domain_pack: "computer-science-ai",
        secondary_domain_packs: ["mathematics"],
      });
    });
  });

  it("lets users switch an existing project subject on PipelineGatesPage", async () => {
    const proj = makeProject();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/api/v1/studio/domain-packs")) {
        return jsonResponse({ domain_packs: DOMAIN_PACKS });
      }
      if (url === "/api/v1/studio/projects/combinatorics-demo" && method === "GET") {
        return jsonResponse({
          project: proj,
          gates: [
            {
              gate_key: "gate_1_direction",
              title: "Gate 1",
              status: "locked",
              unlocks_stage: "study_and_protocol_design",
              summary: "",
              reviewer_note: "",
              decided_by: null,
              attestation_id: null,
            },
          ],
          commits: [],
          batches: [],
          revisions: [],
        });
      }
      if (url === "/api/v1/studio/projects/combinatorics-demo" && method === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({ project: { ...proj, ...body } });
      }
      if (url.includes("/tasks")) return jsonResponse({ tasks: [] });
      if (url.includes("/provenance")) return jsonResponse({ snapshots: [] });
      if (url.includes("/human-requests")) return jsonResponse({ requests: [] });
      if (url.includes("/runs")) return jsonResponse({ runs: [] });
      if (url.includes("/figures")) return jsonResponse({ figures: [] });
      if (url.includes("/gate-packet/")) {
        return jsonResponse({
          gate: { gate_key: "gate_1_direction", title: "Gate 1", status: "locked", summary: "" },
          brief_candidates: [],
          artifacts: [],
          figures: [],
          snapshot: {},
        });
      }
      return jsonResponse({});
    });

    renderWithQuery(
      <Routes>
        <Route path="/projects/:slug/pipeline" element={<PipelineGatesPage />} />
      </Routes>,
      "/projects/combinatorics-demo/pipeline"
    );

    const toggleBtn = await screen.findByTestId("toggle-pipeline-settings");
    fireEvent.click(toggleBtn);
    const select = await screen.findByTestId("pipeline-domain-pack-select");
    fireEvent.change(select, { target: { value: "mathematics" } });

    await waitFor(() => {
      const patchCall = fetchSpy.mock.calls.find(
        ([u, init]) =>
          String(u) === "/api/v1/studio/projects/combinatorics-demo" &&
          init?.method === "PATCH"
      );
      expect(patchCall).toBeTruthy();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
        domain_pack: "mathematics",
      });
    });

    fireEvent.click(screen.getByTestId("pipeline-secondary-pack-computer-science-ai"));
    await waitFor(() => {
      const patchCalls = fetchSpy.mock.calls.filter(
        ([u, init]) =>
          String(u) === "/api/v1/studio/projects/combinatorics-demo" &&
          init?.method === "PATCH"
      );
      expect(patchCalls.length).toBeGreaterThanOrEqual(2);
      expect(JSON.parse(String(patchCalls[1]?.[1]?.body))).toEqual({
        secondary_domain_packs: ["computer-science-ai"],
      });
    });
  });

  it("shows first-run Research Fields onboarding on ProjectsPage and saves selected packs", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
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
        return jsonResponse({
          cpu_cores_logical: 8,
          ram_total_gb: 32,
          ram_free_gb: 16,
          gpus: [],
          disks: [],
        });
      }
      if (url.includes("/api/v1/studio/domain-packs")) {
        return jsonResponse({
          domain_packs: DOMAIN_PACKS.map((p) => ({
            ...p,
            group:
              p.id === "biomedical-engineering"
                ? "health_life"
                : p.id === "physics-and-engineering"
                  ? "physical_earth"
                  : "math_computing",
            enabled: p.id !== "physics-and-engineering",
          })),
          enabled_domain_packs: ["biomedical-engineering", "mathematics", "computer-science-ai"],
          fields_onboarding_completed: false,
        });
      }
      if (url === "/api/v1/studio/preferences" && method === "GET") {
        return jsonResponse({
          preferences: {
            enabled_domain_packs: ["biomedical-engineering", "mathematics", "computer-science-ai"],
            fields_onboarding_completed: false,
          },
        });
      }
      if (url === "/api/v1/studio/preferences" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({ preferences: body });
      }
      if (url === "/api/v1/studio/projects") {
        return jsonResponse({ projects: [] });
      }
      return jsonResponse({});
    });

    renderWithQuery(<ProjectsPage />);

    expect(await screen.findByTestId("fields-onboarding-card")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("toggle-field-pack-physics-and-engineering"));
    fireEvent.click(screen.getByTestId("save-onboarding-fields-btn"));

    await waitFor(() => {
      const putCall = fetchSpy.mock.calls.find(
        ([u, init]) => String(u) === "/api/v1/studio/preferences" && init?.method === "PUT"
      );
      expect(putCall).toBeTruthy();
      expect(JSON.parse(String(putCall?.[1]?.body))).toEqual({
        enabled_domain_packs: [
          "biomedical-engineering",
          "mathematics",
          "computer-science-ai",
          "physics-and-engineering",
        ],
        fields_onboarding_completed: true,
      });
    });
  });
});

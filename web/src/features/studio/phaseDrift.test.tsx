import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import PipelineGatesPage from "./PipelineGatesPage";
import ProjectsPage from "./ProjectsPage";
import type { ProjectSummary } from "./studioApi";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: "p-1",
    slug: "clinical-video-demo",
    name: "Clinical Video Demo",
    description: "Clinical video de-identification.",
    domain_pack: "biomedical-engineering",
    deliverable_type: "paper",
    rigor_mode: "standard",
    current_phase: "init",
    workflow_status: "active",
    target_journal_id: null,
    reporting_standard: null,
    root_path: "/tmp/clinical-video-demo",
    open_comments_count: 0,
    pending_gate: "gate_1_direction",
    data_tiers: [],
    pending_human_tasks: 0,
    pending_ai_tasks: 0,
    papers_count: 47,
    phase_drift: {
      out_of_sync: true,
      recorded_phase: "init",
      detected_stage: "gap_hypothesis",
      evidence: ["47 saved papers", "protocol/hypotheses.md"],
      bypassed_gates: [],
      summary:
        "Workspace activity (47 saved papers, protocol/hypotheses.md) is at 'gap_hypothesis', ahead of recorded phase 'init'.",
    },
    updated_at: "2026-12-30T07:00:00Z",
    ...overrides,
  };
}

function renderWithQuery(ui: React.ReactElement, initialPath = "/") {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe("Phase Drift Indicators & Sync Actions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders amber drift badges on ProjectsPage for lagging and bypassed projects", async () => {
    const pLagging = makeProject();
    const pBypassed = makeProject({
      id: "p-2",
      slug: "combinatorics-demo",
      name: "Combinatorics Demo",
      pending_gate: null,
      phase_drift: {
        out_of_sync: true,
        recorded_phase: "init",
        detected_stage: "full_analysis",
        evidence: ["45 saved papers", "results/ artifacts"],
        bypassed_gates: ["gate_1_direction", "gate_2_data_prereg"],
        summary:
          "Workspace artifacts (45 saved papers, results/ artifacts) are ahead of recorded phase 'init' while gate_1_direction, gate_2_data_prereg remain locked.",
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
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
      if (url.includes("/api/v1/studio/projects")) {
        return jsonResponse({ projects: [pLagging, pBypassed] });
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
      return jsonResponse({});
    });

    renderWithQuery(<ProjectsPage />);

    expect(await screen.findByText("Phase behind work")).toBeInTheDocument();
    expect(screen.getByText("Gates bypassed")).toBeInTheDocument();
  });

  it("shows 1-click Sync Phase button on PipelineGatesPage when no gates are bypassed", async () => {
    const proj = makeProject();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = init?.method ?? "GET";
        if (url === "/api/v1/studio/projects/clinical-video-demo" && method === "GET") {
          return jsonResponse({
            project: proj,
            phase_drift: proj.phase_drift,
            gates: [
              {
                gate_key: "gate_1_direction",
                title: "Gate 1 — Research Direction & Hypotheses",
                status: "pending",
                unlocks_stage: "study_and_protocol_design",
                summary: "Ready",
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
        if (url === "/api/v1/studio/projects/clinical-video-demo" && method === "PATCH") {
          const body = JSON.parse(String(init?.body ?? "{}"));
          return jsonResponse({ project: { ...proj, ...body } });
        }
        if (url.includes("/tasks")) return jsonResponse({ tasks: [] });
        if (url.includes("/provenance")) return jsonResponse({ snapshots: [] });
        if (url.includes("/human-requests")) return jsonResponse({ requests: [] });
        if (url.includes("/gate-packet/"))
          return jsonResponse({
            gate: {
              gate_key: "gate_1_direction",
              title: "Gate 1",
              status: "pending",
              summary: "",
            },
            brief_candidates: [],
            artifacts: [],
            figures: [],
            snapshot: {},
          });
        return jsonResponse({});
      });

    renderWithQuery(
      <Routes>
        <Route
          path="/projects/:slug/pipeline"
          element={<PipelineGatesPage />}
        />
      </Routes>,
      "/projects/clinical-video-demo/pipeline"
    );

    const banner = await screen.findByTestId("phase-drift-banner");
    expect(banner.textContent).toContain("Gap & Hypotheses");
    expect(banner.textContent).not.toContain("gap_hypothesis");
    const syncBtn = screen.getByRole("button", {
      name: "Move the project to Gap & Hypotheses",
    });
    fireEvent.click(syncBtn);

    await waitFor(() => {
      const patchCall = fetchSpy.mock.calls.find(
        ([u, init]) =>
          String(u) === "/api/v1/studio/projects/clinical-video-demo" &&
          init?.method === "PATCH"
      );
      expect(patchCall).toBeTruthy();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
        current_phase: "gap_hypothesis",
      });
    });
  });

  it("shows Copy Sync & Gate Catch-Up Prompt when gates are bypassed", async () => {
    const proj = makeProject({
      slug: "combinatorics-demo",
      name: "Combinatorics Demo",
      pending_gate: null,
      phase_drift: {
        out_of_sync: true,
        recorded_phase: "init",
        detected_stage: "full_analysis",
        evidence: ["45 saved papers", "results/ artifacts"],
        bypassed_gates: ["gate_1_direction", "gate_2_data_prereg"],
        summary:
          "Workspace artifacts (45 saved papers, results/ artifacts) are ahead of recorded phase 'init' while gate_1_direction, gate_2_data_prereg remain locked.",
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/studio/projects/combinatorics-demo") {
        return jsonResponse({
          project: proj,
          phase_drift: proj.phase_drift,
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
      if (url.includes("/tasks")) return jsonResponse({ tasks: [] });
      if (url.includes("/provenance")) return jsonResponse({ snapshots: [] });
      if (url.includes("/human-requests")) return jsonResponse({ requests: [] });
      if (url.includes("/gate-packet/"))
        return jsonResponse({
          gate: {
            gate_key: "gate_1_direction",
            title: "Gate 1",
            status: "locked",
            summary: "",
          },
          brief_candidates: [],
          artifacts: [],
          figures: [],
          snapshot: {},
        });
      return jsonResponse({});
    });

    renderWithQuery(
      <Routes>
        <Route
          path="/projects/:slug/pipeline"
          element={<PipelineGatesPage />}
        />
      </Routes>,
      "/projects/combinatorics-demo/pipeline"
    );

    const banner = await screen.findByTestId("phase-drift-banner");
    expect(banner.textContent).toContain("Gate 1 and Gate 2 are not signed off");
    expect(screen.getByTestId("copy-sync-gates-prompt")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Move the project/ })
    ).not.toBeInTheDocument();
  });
});

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { formatShortcut, isPrimaryModEvent } from "@/lib/shortcuts";
import ActionInboxPage from "./ActionInboxPage";
import PipelineGatesPage from "./PipelineGatesPage";
import ProjectsPage from "./ProjectsPage";

function wrap(ui: React.ReactElement, initialEntries: string[] = ["/"]) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("shortcuts.ts cross-platform helpers", () => {
  it("formats Ctrl+ on Linux/Windows and command symbol on macOS", () => {
    expect(formatShortcut("k", { mac: false })).toBe("Ctrl+K");
    expect(formatShortcut("p", { mac: false })).toBe("Ctrl+P");
    expect(formatShortcut("k", { mac: true })).toBe("⌘K");
    expect(formatShortcut("s", { shift: true, mac: false })).toBe("Ctrl+Shift+S");
  });

  it("requires exact primary modifier without Shift or Alt", () => {
    expect(
      isPrimaryModEvent({ metaKey: false, ctrlKey: true, shiftKey: false, altKey: false }, false),
    ).toBe(true);
    expect(
      isPrimaryModEvent({ metaKey: false, ctrlKey: true, shiftKey: true, altKey: false }, false),
    ).toBe(false);
    expect(
      isPrimaryModEvent({ metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, true),
    ).toBe(true);
    expect(
      isPrimaryModEvent({ metaKey: true, ctrlKey: false, shiftKey: false, altKey: true }, true),
    ).toBe(false);
  });
});

describe("BrandLogo Tetrahedral Hub Core", () => {
  it("renders unique gradient IDs across multiple instances and has zero 4-point star polygons", () => {
    const { container } = render(
      <div>
        <BrandLogo variant="verified" size={32} />
        <BrandLogo variant="thinking" size={24} />
      </div>,
    );
    const svgs = container.querySelectorAll("svg");
    expect(svgs.length).toBe(2);
    expect(svgs[0].querySelector('[data-layer="tetra-spokes"]')).toBeTruthy();
    expect(svgs[0].querySelector('[data-layer="hub-ring"]')).toBeTruthy();
    expect(svgs[0].querySelector('[data-layer="gate-latch"]')).toBeTruthy();
    expect(svgs[0].querySelector('[data-layer="gate-latch"]')?.getAttribute("opacity")).toBeNull();
    expect(svgs[0].querySelector('[data-layer="gate-latch"] line')?.getAttribute("opacity")).toBe("0.25");
    expect(svgs[0].querySelectorAll("polygon").length).toBe(0);
    const gradIds = Array.from(container.querySelectorAll("linearGradient, radialGradient")).map(
      (g) => g.getAttribute("id"),
    );
    expect(new Set(gradIds).size).toBe(gradIds.length);
  });
});

describe("ActionInboxPage unified state", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("does not call the inbox empty when open requests is 0 but pending gates and pivots exist", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/projects")) {
          return new Response(JSON.stringify({ projects: [] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            requests: [],
            counts: { open: 0, fulfilled: 0, dismissed: 0, blocking: 0, open_pivots: 1, pending_gates: 1, total_actionable: 2 },
            pending_gates: [
              {
                gate_key: "gate_4_journal",
                status: "pending",
                title: "Gate 4 — Target Venue",
                summary: "Author block needed",
                project_slug: "math-paper",
                project_name: "Math Paper",
              },
            ],
            open_pivots: [
              {
                id: "pv-1",
                project_id: "p1",
                project_slug: "sleep-study",
                project_name: "Sleep Study",
                revision_type: "pivot",
                impact_class: "Class B",
                title: "Add extra baseline",
                rationale: "Reviewer requested",
                options: [{ label: "Option A" }],
                created_at: new Date().toISOString(),
              },
            ],
            open_human_tasks: [],
            open_paywall_items: [],
            open_template_items: [],
            blocker_comments: [],
            unreviewed_phi_datasets: [],
            failed_batches: [],
            phase_drift_items: [],
            total_actionable: 2,
          }),
          { status: 200 },
        );
      }),
    );

    wrap(
      <Routes>
        <Route path="/inbox" element={<ActionInboxPage />} />
      </Routes>,
      ["/inbox"],
    );

    await waitFor(() => {
      expect(screen.getByRole("link", { name: /Add extra baseline/i })).toBeTruthy();
      expect(screen.getByRole("link", { name: /Gate 4/i })).toBeTruthy();
    });
    expect(screen.queryByText("Nothing is waiting for you")).toBeNull();
  });

  it("renders alert acknowledge/dismiss/resolve controls, keeps PHI non-dismissible, and restores dismissed alerts", async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/projects")) {
        return new Response(JSON.stringify({ projects: [] }), { status: 200 });
      }
      if (url.includes("/alerts/acknowledge") && init?.method === "POST") {
        return new Response(JSON.stringify({ acknowledged: { alert_kind: "phase_drift" } }), { status: 200 });
      }
      if (url.includes("/alerts/acknowledge/") && init?.method === "DELETE") {
        return new Response(JSON.stringify({ restored: true }), { status: 200 });
      }
      if (url.includes("/comments/") && init?.method === "PATCH") {
        return new Response(JSON.stringify({ id: "cm-1", status: "resolved" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          requests: [],
          counts: {
            open: 0,
            fulfilled: 0,
            dismissed: 0,
            blocking: 0,
            pending_gates: 0,
            open_pivots: 0,
            open_human_tasks: 0,
            open_paywall: 0,
            open_templates: 0,
            blocker_comments: 1,
            unreviewed_phi: 1,
            failed_batches: 1,
            phase_drift: 1,
            dismissed_alerts: 1,
            total_actionable: 4,
          },
          pending_gates: [],
          open_pivots: [],
          open_human_tasks: [],
          open_paywall_items: [],
          open_template_items: [],
          blocker_comments: [
            {
              id: "cm-1",
              artifact_path: "protocol/hypotheses.md",
              body: "Clarify endpoint",
              severity: "blocker",
              author_role: "reviewer",
              project_slug: "study-a",
              project_name: "Study A",
              fingerprint: "fp-cm-1",
            },
          ],
          unreviewed_phi_datasets: [
            {
              id: "ds-1",
              name: "Clinical Cohort",
              privacy_tier: "restricted-phi",
              unreviewed_high_phi_count: 2,
              project_slug: "study-a",
              project_name: "Study A",
            },
          ],
          failed_batches: [
            {
              id: "bq-1",
              batch_label: "Batch 01",
              record_count: 5,
              anomalies: ["missing_id"],
              project_slug: "study-a",
              project_name: "Study A",
              fingerprint: "fp-bq-1",
            },
          ],
          phase_drift_items: [
            {
              project_id: "proj-1",
              project_slug: "study-a",
              project_name: "Study A",
              recorded_phase: "drafting",
              detected_stage: "submission_bundle",
              bypassed_gates: ["gate_5_presubmission"],
              summary: "Workspace ahead of drafting",
              fingerprint: '{"bypassed_gates":["gate_5_presubmission"],"detected_stage":"submission_bundle"}',
            },
          ],
          dismissed_alerts: [
            {
              alert_kind: "failed_batch",
              entity_id: "bq-old",
              title: "Old Batch",
              summary: "1 anomaly(ies)",
              project_slug: "study-a",
              project_name: "Study A",
              acknowledged_at: new Date().toISOString(),
              note: "",
            },
          ],
          total_actionable: 4,
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchSpy);

    wrap(
      <Routes>
        <Route path="/inbox" element={<ActionInboxPage />} />
      </Routes>,
      ["/inbox"],
    );

    // PHI findings can only be reviewed, never dismissed.
    fireEvent.click(await screen.findByRole("link", { name: /^Clinical Cohort/ }));
    expect(screen.getByRole("link", { name: "Check the findings" })).toHaveAttribute(
      "href",
      "/projects/study-a/data?dataset=ds-1"
    );
    expect(screen.queryByRole("button", { name: /Hide|Dismiss|Acknowledge/ })).toBeNull();

    fireEvent.click(screen.getByRole("link", { name: /^Clarify endpoint/ }));
    expect(screen.getByRole("button", { name: "Mark as resolved" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide this warning" })).toBeTruthy();

    fireEvent.click(screen.getByRole("link", { name: /^The files are further along/ }));
    const ackDrift = screen.getByTestId("ack-drift-study-a");
    fireEvent.click(ackDrift);
    await waitFor(() => {
      const ackCall = fetchSpy.mock.calls.find(
        ([u, init]) => String(u).includes("/alerts/acknowledge") && init?.method === "POST",
      );
      expect(ackCall).toBeTruthy();
      expect(JSON.parse(String(ackCall?.[1]?.body))).toMatchObject({
        alert_kind: "phase_drift",
        entity_id: "proj-1",
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Done (1)" }));
    const restoreBtn = await screen.findByRole("button", { name: "Bring back" });
    fireEvent.click(restoreBtn);
    await waitFor(() => {
      const delCall = fetchSpy.mock.calls.find(
        ([u, init]) => String(u).includes("/alerts/acknowledge/failed_batch/bq-old") && init?.method === "DELETE",
      );
      expect(delCall).toBeTruthy();
    });
  });

  it("PipelineGatesPage shows Acknowledge button when unacknowledged and muted bar when acknowledged", async () => {
    const baseProj = {
      id: "p-1",
      slug: "opt-design",
      name: "Opt Design",
      description: "Desc",
      domain_pack: "mathematics",
      deliverable_type: "paper",
      rigor_mode: "standard",
      current_phase: "drafting",
      workflow_status: "active",
      target_journal_id: null,
      reporting_standard: null,
      root_path: "/tmp/opt-design",
      open_comments_count: 0,
      pending_gate: null,
      data_tiers: [],
      pending_human_tasks: 0,
      pending_ai_tasks: 0,
      updated_at: "2026-12-30T07:00:00Z",
    };
    let acked = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/v1/studio/projects/opt-design") {
          return new Response(
            JSON.stringify({
              project: baseProj,
              phase_drift: {
                out_of_sync: true,
                recorded_phase: "drafting",
                detected_stage: "submission_bundle",
                evidence: ["submission bundle artifacts"],
                bypassed_gates: ["gate_5_presubmission"],
                summary: "Ahead of drafting",
                acknowledged: acked,
                fingerprint: '{"bypassed_gates":["gate_5_presubmission"],"detected_stage":"submission_bundle"}',
              },
              gates: [],
              commits: [],
              batches: [],
              revisions: [],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/tasks")) return new Response(JSON.stringify({ tasks: [] }), { status: 200 });
        if (url.includes("/provenance")) return new Response(JSON.stringify({ snapshots: [] }), { status: 200 });
        if (url.includes("/human-requests")) return new Response(JSON.stringify({ requests: [] }), { status: 200 });
        if (url.includes("/runs")) return new Response(JSON.stringify({ runs: [] }), { status: 200 });
        if (url.includes("/figures")) return new Response(JSON.stringify({ figures: [] }), { status: 200 });
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const { unmount } = wrap(
      <Routes>
        <Route path="/projects/:slug/pipeline" element={<PipelineGatesPage />} />
      </Routes>,
      ["/projects/opt-design/pipeline"],
    );
    expect(await screen.findByTestId("ack-phase-drift-btn")).toBeTruthy();
    unmount();

    acked = true;
    wrap(
      <Routes>
        <Route path="/projects/:slug/pipeline" element={<PipelineGatesPage />} />
      </Routes>,
      ["/projects/opt-design/pipeline"],
    );
    expect(await screen.findByTestId("phase-drift-acknowledged-bar")).toBeTruthy();
    expect(screen.queryByTestId("phase-drift-banner")).toBeNull();
  });

  it("ProjectsPage does not show contradictory empty-state beside Gates bypassed badge", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/live-status")) {
          return new Response(
            JSON.stringify({
              state: "idle",
              updated_at: new Date().toISOString(),
              in_flight: [],
              active_agents: [],
              active_project: null,
              ongoing_tasks: [],
              recent_activity: [],
              attention: { pending_gates: [], open_comments: 0, proposed_memories: 0 },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/host-resources")) {
          return new Response(JSON.stringify({ cpu_cores_logical: 8, ram_total_gb: 32, ram_free_gb: 16, gpus: [], disks: [] }), { status: 200 });
        }
        if (url.includes("/projects")) {
          return new Response(
            JSON.stringify({
              projects: [
                {
                  id: "p-1",
                  slug: "opt-design",
                  name: "Opt Design",
                  description: "Combinatorics",
                  domain_pack: "mathematics",
                  deliverable_type: "paper",
                  rigor_mode: "standard",
                  current_phase: "drafting",
                  workflow_status: "active",
                  target_journal_id: null,
                  reporting_standard: null,
                  root_path: "/tmp/opt-design",
                  open_comments_count: 0,
                  pending_gate: null,
                  data_tiers: [],
                  pending_human_tasks: 0,
                  pending_ai_tasks: 0,
                  phase_drift: {
                    out_of_sync: true,
                    recorded_phase: "drafting",
                    detected_stage: "submission_bundle",
                    evidence: ["submission bundle artifacts"],
                    bypassed_gates: ["gate_5_presubmission"],
                    summary: "Ahead",
                    acknowledged: false,
                  },
                  updated_at: "2026-12-30T07:00:00Z",
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    wrap(<ProjectsPage />);
    expect(await screen.findByText("Gates bypassed")).toBeTruthy();
    expect(screen.queryByText(/No datasets linked or pending gates yet/i)).toBeNull();
  });
});

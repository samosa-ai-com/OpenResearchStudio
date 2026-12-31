import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import PipelineGatesPage from "./PipelineGatesPage";
import type { GateRow } from "./pipeline/types";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function makeGate(gate_key: string, overrides: Partial<GateRow> = {}): GateRow {
  return {
    gate_key,
    title: gate_key,
    status: "locked",
    unlocks_stage: "journal_match",
    summary: "",
    reviewer_note: "",
    decided_by: null,
    decided_at: null,
    attestation_id: null,
    ...overrides,
  };
}

const PROJECT = {
  id: "p-1",
  slug: "demo",
  name: "Demo",
  description: "Does it hold up?",
  domain_pack: "mathematics",
  rigor_mode: "standard",
  current_phase: "full_analysis",
  workflow_status: "active",
  autonomy_mode: "supervised",
  root_path: "/tmp/demo",
};

function renderOverview(gates: GateRow[], search = "") {
  const sent: Array<{ url: string; method: string; body: unknown }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input).replace("/api/v1/studio", "");
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sent.push({ url, method, body });
      const decided = gates.find((g) => url.endsWith(`/gates/${g.gate_key}/decide`));
      if (decided) {
        Object.assign(decided, {
          status: body.decision,
          decided_by: "human",
          decided_at: "2026-12-31T10:00:00Z",
          reviewer_note: body.note,
          attestation_id: "abcdef1234567890",
        });
      }
      return jsonResponse({});
    }
    if (url === "/projects/demo")
      return jsonResponse({
        project: PROJECT,
        gates: gates.map((g) => ({ ...g })),
        commits: [],
        batches: [],
        revisions: [],
      });
    if (url.includes("/tasks")) return jsonResponse({ tasks: [] });
    if (url.includes("/human-requests")) return jsonResponse({ requests: [] });
    if (url.includes("/provenance")) return jsonResponse({ snapshots: [] });
    if (url.includes("/gate-packet/"))
      return jsonResponse({ gate: {}, brief_candidates: [], artifacts: [], figures: [], snapshot: {} });
    return jsonResponse({});
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[`/projects/demo/pipeline${search}`]}>
        <Routes>
          <Route path="/projects/:slug/pipeline" element={<PipelineGatesPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return sent;
}

const GATES = () => [
  makeGate("gate_1_direction", {
    status: "approved",
    unlocks_stage: "study_and_protocol_design",
    decided_by: "human",
    decided_at: "2026-12-01T10:00:00Z",
  }),
  makeGate("gate_3_analysis_lock", {
    status: "pending",
    summary: "The model is fitted.",
    missing_checks: ["Figure 1 axis unit"],
  }),
  makeGate("gate_5_submission", { unlocks_stage: "submission_bundle" }),
];

describe("Gate review", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("opens the gate that waits for a decision and names what is missing", async () => {
    renderOverview(GATES());
    const review = await screen.findByTestId("gate-review-gate_3_analysis_lock");
    expect(within(review).getByText("The model is fitted.")).toBeInTheDocument();
    expect(within(review).getByText("Figure 1 axis unit")).toBeInTheDocument();
    expect(within(review).getByTestId("approve-gate_3_analysis_lock")).toBeEnabled();
  });

  it("sends the note and the choice to stay in this phase, then shows who signed", async () => {
    const sent = renderOverview(GATES());
    const review = await screen.findByTestId("gate-review-gate_3_analysis_lock");
    fireEvent.change(within(review).getByLabelText(/^Note/), { target: { value: "Looks right" } });
    fireEvent.click(within(review).getByRole("checkbox", { name: /moves the project on/ }));
    fireEvent.click(within(review).getByTestId("approve-gate_3_analysis_lock"));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].url).toBe("/projects/demo/gates/gate_3_analysis_lock/decide");
    expect(sent[0].body).toEqual({
      decision: "approved",
      reviewer: "human",
      note: "Looks right",
      advance_to_stage: false,
    });
    expect(await within(review).findByText(/^Approved by you on/)).toBeInTheDocument();
    expect(within(review).getByText("Note: Looks right")).toBeInTheDocument();
    expect(within(review).getByRole("heading", { name: /^Gate 3/ })).toHaveFocus();
    expect(within(review).queryByTestId("approve-gate_3_analysis_lock")).not.toBeInTheDocument();
  });

  it("never moves the project on when work is sent back", async () => {
    const sent = renderOverview(GATES());
    const review = await screen.findByTestId("gate-review-gate_3_analysis_lock");
    fireEvent.click(within(review).getByRole("button", { name: "Ask for changes" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({
      decision: "revision_requested",
      advance_to_stage: false,
    });
  });

  it("asks before a locked gate can be signed", async () => {
    renderOverview(GATES(), "?gate=gate_5_submission");
    const review = await screen.findByTestId("gate-review-gate_5_submission");
    expect(within(review).getByText("No agent has asked for this review yet.")).toBeInTheDocument();
    expect(within(review).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    fireEvent.click(within(review).getByRole("button", { name: "Decide anyway" }));
    expect(within(review).getByRole("button", { name: "Approve" })).toBeInTheDocument();
  });

  it("does not offer to approve a signed gate again", async () => {
    renderOverview(GATES(), "?gate=gate_1_direction");
    const review = await screen.findByTestId("gate-review-gate_1_direction");
    fireEvent.click(within(review).getByRole("button", { name: "Change decision" }));
    expect(within(review).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    fireEvent.click(within(review).getByRole("button", { name: "More decisions" }));
    expect(within(review).getByRole("menuitem", { name: "Reject" })).toBeInTheDocument();
    expect(within(review).queryByRole("menuitem", { name: "Waive" })).not.toBeInTheDocument();
    fireEvent.click(within(review).getByRole("button", { name: "Cancel" }));
    expect(within(review).getByRole("button", { name: "Change decision" })).toHaveFocus();
  });

  it("waives a gate from the list of rare decisions", async () => {
    const sent = renderOverview(GATES());
    const review = await screen.findByTestId("gate-review-gate_3_analysis_lock");
    expect(within(review).queryByText("Waive")).not.toBeInTheDocument();
    fireEvent.click(within(review).getByRole("button", { name: "More decisions" }));
    fireEvent.click(within(review).getByRole("menuitem", { name: "Waive" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ decision: "waived", advance_to_stage: true });
  });

  it("closes a gate that was only looked at", async () => {
    renderOverview(GATES(), "?gate=gate_1_direction");
    const review = await screen.findByTestId("gate-review-gate_1_direction");
    fireEvent.click(within(review).getByRole("button", { name: "Close" }));
    // The gate that waits for a decision comes back, and that one cannot be closed.
    const waiting = await screen.findByTestId("gate-review-gate_3_analysis_lock");
    expect(within(waiting).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    expect(within(waiting).getByRole("heading", { name: /^Gate 3/ })).toHaveFocus();
  });

  it("saves who signs the gates only once something changed", async () => {
    const sent = renderOverview(GATES());
    fireEvent.click(await screen.findByRole("button", { name: "Project settings" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "Save who signs" })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("radio", { name: /only the gates I choose/ }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /^Gate 1/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save who signs" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      url: "/projects/demo/autonomy",
      method: "PUT",
      body: { autonomy_mode: "delegated_gates", delegated_gates: ["gate_1_direction"] },
    });
    await waitFor(() => expect(dialog).toHaveFocus());
  });
});

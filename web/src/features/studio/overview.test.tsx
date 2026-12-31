import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskViewport } from "@/components/ui/ask";
import PipelineGatesPage from "./PipelineGatesPage";
import type { GateRow, ProjectDetail, RevisionRow, TaskRow } from "./pipeline/types";
import type { PhaseDriftSummary } from "./studioApi";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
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

const gate = (gate_key: string, overrides: Partial<GateRow> = {}): GateRow => ({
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
});

const GATES = [
  gate("gate_1_direction", {
    status: "approved",
    decided_by: "human",
    decided_at: "2026-12-01T10:00:00Z",
  }),
  gate("gate_4_journal"),
];

const task = (id: string, title: string, overrides: Partial<TaskRow> = {}): TaskRow => ({
  id,
  title,
  owner: "human",
  phase: "full_analysis",
  category: "general",
  status: "pending",
  ...overrides,
});

const change = (id: string, title: string, overrides: Partial<RevisionRow> = {}): RevisionRow => ({
  id,
  title,
  impact_class: "Class B",
  status: "proposed",
  rationale: "The old measure drifts.",
  ...overrides,
});

interface Setup {
  detail?: Partial<ProjectDetail>;
  tasks?: TaskRow[];
  requests?: Array<{ id: string; title: string }>;
  runs?: unknown[] | "broken";
  figures?: unknown[];
  snapshots?: unknown[];
}

function renderOverview({ detail, tasks = [], requests = [], runs = [], figures = [], snapshots = [] }: Setup = {}) {
  const sent: Array<{ url: string; method: string; body: unknown }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input).replace("/api/v1/studio", "");
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      sent.push({ url, method, body });
      const id = url.match(/^\/tasks\/(.+)$/)?.[1];
      const changed = tasks.find((t) => t.id === id);
      if (changed && method === "PATCH") Object.assign(changed, body);
      if (changed && method === "DELETE") tasks.splice(tasks.indexOf(changed), 1);
      return jsonResponse({});
    }
    if (url === "/projects/demo")
      return jsonResponse({
        project: PROJECT,
        gates: GATES,
        commits: [],
        batches: [],
        revisions: [],
        ...detail,
      });
    if (url.includes("/tasks")) return jsonResponse({ tasks: tasks.map((t) => ({ ...t })) });
    if (url.includes("/human-requests")) return jsonResponse({ requests });
    if (url.includes("/provenance")) return jsonResponse({ snapshots });
    if (url.includes("/runs"))
      return runs === "broken"
        ? jsonResponse({ error: { code: "BROKEN", message: "No runs today" } }, 500)
        : jsonResponse({ runs });
    if (url.includes("/figures")) return jsonResponse({ figures });
    if (url.includes("/gate-packet/"))
      return jsonResponse({ gate: {}, brief_candidates: [], artifacts: [], figures: [], snapshot: {} });
    return jsonResponse({});
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/projects/demo/pipeline"]}>
        <Routes>
          <Route path="/projects/:slug/pipeline" element={<PipelineGatesPage />} />
          <Route path="*" element={<p>Another page</p>} />
        </Routes>
      </MemoryRouter>
      <AskViewport />
    </QueryClientProvider>
  );
  return sent;
}

const DRIFT: PhaseDriftSummary = {
  out_of_sync: true,
  recorded_phase: "full_analysis",
  detected_stage: "drafting",
  evidence: ["6 saved papers", "manuscript/ draft"],
  bypassed_gates: [],
  summary: "Ahead",
  acknowledged: false,
  fingerprint: "f",
};

const rows = (name: string) =>
  within(screen.getByRole("list", { name })).getAllByRole("listitem");

describe("Project overview", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("says where the study is, and nothing about what is not there", async () => {
    renderOverview();
    expect(await screen.findByText("Stage 6 of 9: Analysis")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    expect(await screen.findByText("No tasks yet.")).toBeInTheDocument();
    expect(screen.getByText("No changes so far.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Waiting for you" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Project record" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Search tasks")).not.toBeInTheDocument();
  });

  it("shows each gate once, with who signed it", async () => {
    renderOverview();
    await screen.findByText("Stage 6 of 9: Analysis");
    expect(screen.getAllByRole("link", { name: /^Gate \d/ })).toHaveLength(2);
    const [signed, locked] = rows("Approval gates");
    expect(signed).toHaveTextContent(/^Gate 1 · Direction & Hypotheses\s*Approved by you on .*2026$/);
    expect(locked).toHaveTextContent(/^Gate 4 · Target Venue & Guidelines\s*Locked$/);
  });

  it("puts what waits for you in one list that leads to the Inbox", async () => {
    renderOverview({
      requests: [1, 2, 3, 4].map((n) => ({ id: `r${n}`, title: `Request ${n}` })),
      detail: { revisions: [change("c1", "New outcome"), change("c2", "Old idea", { status: "rejected" })] },
    });
    const list = await screen.findByRole("list", { name: "Waiting for you" });
    await waitFor(() =>
      expect(within(list).getByRole("link", { name: "Request 1" })).toHaveAttribute("href", "/inbox?id=r1")
    );
    expect(within(list).getByRole("link", { name: "New outcome" })).toHaveAttribute(
      "href",
      "/inbox?id=pivot%3Ac1"
    );
    expect(within(list).getByRole("link", { name: "Request 3" })).toBeInTheDocument();
    expect(within(list).queryByRole("link", { name: "Request 4" })).not.toBeInTheDocument();
    expect(within(list).getByRole("link", { name: "1 more in the Inbox" })).toHaveAttribute(
      "href",
      "/inbox?project=demo"
    );
    expect(within(list).queryByText("Old idea")).not.toBeInTheDocument();
  });

  it("lets a hidden warning about the phase be shown again", async () => {
    const sent = renderOverview({ detail: { phase_drift: { ...DRIFT, acknowledged: true } } });
    const bar = await screen.findByTestId("phase-drift-acknowledged-bar");
    expect(bar).toHaveTextContent("The files are further along than the project.");
    fireEvent.click(within(bar).getByRole("button", { name: "Show the warning again" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "DELETE", url: "/alerts/acknowledge/phase_drift/p-1" });
  });

  it("keeps what the phase warning is based on one press away", async () => {
    const sent = renderOverview({ detail: { phase_drift: DRIFT } });
    const banner = await screen.findByTestId("phase-drift-banner");
    expect(within(banner).getByText("Why").closest("details")).not.toHaveAttribute("open");
    expect(within(banner).getByText("6 saved papers, manuscript/ draft")).toBeInTheDocument();
    fireEvent.click(within(banner).getByRole("button", { name: "Hide this warning" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ alert_kind: "phase_drift", entity_id: "p-1", fingerprint: "f" });
  });
});

describe("Plan", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("lists open tasks, yours first, and folds the finished ones away", async () => {
    renderOverview({
      tasks: [
        task("t1", "Draft captions", { owner: "ai", status: "in_progress" }),
        task("t2", "Confirm exclusions", { phase: "data_discovery", category: "ethics" }),
        task("t3", "Check approval", { status: "done" }),
      ],
    });
    await screen.findByText("Confirm exclusions");
    const [mine, agents, ...more] = rows("Open tasks");
    expect(more).toHaveLength(0);
    expect(mine).toHaveTextContent(/Confirm exclusions.*You.*Data Discovery & Pilot.*ethics/i);
    expect(mine).not.toHaveTextContent("Pending");
    expect(agents).toHaveTextContent(/Draft captions.*In progress.*Your agent/);
    // The phase the project is in goes without saying.
    expect(agents).not.toHaveTextContent("Full Analysis");
    expect(screen.getByText("Done").closest("details")).not.toHaveAttribute("open");
    expect(rows("Finished tasks")).toHaveLength(1);
  });

  it("finishes a task with its checkbox and brings it back the same way", async () => {
    const sent = renderOverview({ tasks: [task("t1", "Confirm exclusions")] });
    fireEvent.click(await screen.findByRole("checkbox", { name: "Done: Confirm exclusions" }));
    await waitFor(() => expect(rows("Finished tasks")).toHaveLength(1));
    expect(sent[0]).toEqual({ url: "/tasks/t1", method: "PATCH", body: { status: "done" } });
    expect(screen.getByText("Everything is done.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Done: Confirm exclusions" }));
    await waitFor(() => expect(rows("Open tasks")).toHaveLength(1));
    expect(sent[1].body).toEqual({ status: "pending" });
  });

  it("changes the state of a task from its menu", async () => {
    const sent = renderOverview({ tasks: [task("t1", "Confirm exclusions")] });
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Confirm exclusions" }));
    expect(screen.queryByRole("menuitem", { name: "Mark as not started" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Mark as blocked" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ status: "blocked" });
    expect(await screen.findByText("Blocked")).toBeInTheDocument();
  });

  it("asks before it deletes a task", async () => {
    const sent = renderOverview({ tasks: [task("t1", "Confirm exclusions")] });
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Confirm exclusions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Confirm exclusions");
    expect(sent).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: "/tasks/t1", method: "DELETE" });
  });

  it("makes only tasks with something to show pressable", async () => {
    renderOverview({
      tasks: [task("t1", "Plain task"), task("t2", "Detailed task", { description: "Twenty sessions" })],
    });
    fireEvent.click(await screen.findByRole("button", { name: "Detailed task" }));
    expect(screen.getByText("Twenty sessions")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Plain task" })).not.toBeInTheDocument();
  });

  it("offers a search only when the list is long", async () => {
    renderOverview({
      tasks: [1, 2, 3, 4, 5, 6, 7].map((n) =>
        task(`t${n}`, `Task ${n}`, { owner: n === 7 ? "ai" : "human" })
      ),
    });
    fireEvent.change(await screen.findByLabelText("Search tasks"), { target: { value: "task 3" } });
    expect(rows("Open tasks")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Search tasks"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Whose tasks"), { target: { value: "ai" } });
    expect(rows("Open tasks")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Search tasks"), { target: { value: "nothing" } });
    expect(screen.getByText("No tasks match.")).toBeInTheDocument();
  });

  it("adds a task with two answers", async () => {
    const sent = renderOverview();
    fireEvent.click(await screen.findByRole("button", { name: "Add task" }));
    const form = screen.getByRole("form", { name: "Add a task" });
    expect(within(form).getByLabelText("Phase").closest("details")).not.toHaveAttribute("open");
    fireEvent.change(within(form).getByLabelText("What needs doing"), { target: { value: "Call the lab" } });
    fireEvent.change(within(form).getByLabelText("Who does it"), { target: { value: "joint" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      url: "/projects/demo/tasks",
      method: "POST",
      body: { title: "Call the lab", description: "", owner: "joint", phase: "full_analysis", category: "general" },
    });
    await waitFor(() => expect(within(form).getByLabelText("What needs doing")).toHaveValue(""));
    expect(within(form).getByLabelText("What needs doing")).toHaveFocus();
  });
});

describe("Changes to the study", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("lists them in plain words and leaves the decision to the Inbox", async () => {
    renderOverview({
      detail: {
        revisions: [change("c1", "New outcome"), change("c2", "Shorter title", { status: "approved", impact_class: "Class C" })],
      },
    });
    await screen.findByText("Shorter title");
    const [open, settled] = rows("Changes to the study");
    expect(within(open).getByRole("link", { name: "Decide in the Inbox" })).toHaveAttribute(
      "href",
      "/inbox?id=pivot%3Ac1"
    );
    expect(open).toHaveTextContent(/New outcome.*Medium change/);
    expect(within(open).queryByRole("radio")).not.toBeInTheDocument();
    expect(settled).toHaveTextContent(/Shorter title.*Approved.*Small change/);
  });

  it("writes one down", async () => {
    const sent = renderOverview();
    fireEvent.click(await screen.findByRole("button", { name: "Write one down" }));
    const form = screen.getByRole("form", { name: "Write down a change" });
    fireEvent.change(within(form).getByLabelText("What changes"), { target: { value: "Drop site 3" } });
    fireEvent.change(within(form).getByLabelText("What it affects"), { target: { value: "Class A" } });
    fireEvent.change(within(form).getByLabelText("Why"), { target: { value: "No data" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      url: "/projects/demo/pivots",
      body: { title: "Drop site 3", rationale: "No data", impact_class: "Class A" },
    });
    await waitFor(() => expect(form).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Write one down" })).toHaveFocus();
  });
});

describe("Project record", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows only the parts that hold something, and says when a part did not load", async () => {
    renderOverview({
      runs: "broken",
      figures: [{ id: "f1", figure_label: "Figure 1", rel_path: "figures/f1.svg" }],
    });
    const record = await screen.findByRole("region", { name: "Project record" });
    expect(await within(record).findByText("Figures")).toBeInTheDocument();
    expect(await within(record).findByRole("alert")).toHaveTextContent("the analysis runs");
    expect(within(record).queryByText("Snapshots")).not.toBeInTheDocument();
    expect(within(record).queryByText("File history")).not.toBeInTheDocument();
  });

  it("asks before it undoes a saved change", async () => {
    const sent = renderOverview({
      detail: {
        commits: [
          {
            sha: "abcdef123456",
            short_sha: "abcdef1",
            subject: "Add the model",
            date: "2026-12-30T10:00:00Z",
            agent_role: "analyst",
            phase: "full_analysis",
          },
        ],
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Add the model" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Undo this change" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(sent).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: "/projects/demo/commits/abcdef123456/revert", method: "POST" });
  });
});

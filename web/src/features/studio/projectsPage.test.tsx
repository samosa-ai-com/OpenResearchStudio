import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProjectsPage from "./ProjectsPage";
import type { ProjectSummary } from "./studioApi";

function makeProject(slug: string, overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: slug,
    slug,
    name: slug,
    description: "",
    domain_pack: "mathematics",
    deliverable_type: "paper",
    current_phase: "full_analysis",
    workflow_status: "active",
    target_journal_id: null,
    reporting_standard: null,
    root_path: `/tmp/${slug}`,
    open_comments_count: 0,
    pending_gate: null,
    data_tiers: [],
    pending_human_tasks: 0,
    pending_ai_tasks: 0,
    updated_at: "2026-12-30T07:00:00Z",
    ...overrides,
  };
}

const request = (id: string, slug: string | null, overrides = {}) => ({
  id,
  title: id,
  kind: "decision_or_input",
  priority: "normal",
  status: "open",
  requested_by: "agent",
  created_at: "2026-12-30T07:00:00Z",
  project_slug: slug,
  project_name: slug,
  ...overrides,
});

const nothingWaits = {
  requests: [] as unknown[],
  counts: {},
  pending_gates: [] as unknown[],
  open_human_tasks: [] as unknown[],
  open_paywall_items: [],
  open_template_items: [],
};

function renderProjects(
  projects: ProjectSummary[],
  { inbox = {}, live = {} }: { inbox?: Partial<typeof nothingWaits> | null; live?: object } = {}
) {
  const sent: Array<{ url: string; method: string; body: unknown }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input).replace("/api/v1/studio", "");
    const method = init?.method ?? "GET";
    let body: unknown = {};
    if (method !== "GET") {
      sent.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
      body = method === "DELETE" ? { deleted: "x", files_deleted: false } : { project: projects[0] };
    } else if (url === "/projects") body = { projects };
    else if (url.startsWith("/human-requests")) {
      if (inbox === null) return new Response("{}", { status: 500 });
      body = { ...nothingWaits, ...inbox };
    }
    else if (url.includes("/live-status"))
      body = {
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
        ...live,
      };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ProjectsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return sent;
}

const rowOf = async (name: string) =>
  (await screen.findByRole("link", { name })).closest("li") as HTMLElement;

function choose(row: HTMLElement, action: string) {
  fireEvent.click(within(row).getByRole("button", { name: /^Actions for/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: action }));
}

describe("Projects page", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("leads to the overview, and to what waits first", async () => {
    renderProjects([makeProject("quiet"), makeProject("gait"), makeProject("sleep")], {
      inbox: {
        requests: [request("Pick a threshold", "gait"), request("Pick a device", "sleep")],
        pending_gates: [
          { gate_key: "gate_3_analysis_lock", project_slug: "sleep", project_name: "sleep" },
        ],
      },
    });
    const gate = await screen.findByRole("link", { name: /Gate 3/ });
    expect(gate).toHaveAttribute("href", "/inbox?id=gate%3Asleep%3Agate_3_analysis_lock");
    const row = await rowOf("sleep");
    expect(row).toContainElement(gate);
    expect(within(row).getByRole("link", { name: "sleep" })).toHaveAttribute(
      "href",
      "/projects/sleep/pipeline"
    );
    expect(within(row).getByText("Holding up work")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "1 more" })).toHaveAttribute(
      "href",
      "/inbox?project=sleep"
    );
    // What holds up work comes first, and what needs nobody comes last.
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([
      "Projects",
      "Waiting for you",
      "sleep",
      "gait",
      "Other projects",
      "quiet",
    ]);
  });

  it("shows a request that belongs to no project", async () => {
    renderProjects([makeProject("quiet")], { inbox: { requests: [request("Add a key", null)] } });
    expect(await screen.findByRole("link", { name: "Add a key" })).toHaveAttribute(
      "href",
      "/inbox?id=Add%20a%20key"
    );
  });

  it("does not claim that nothing waits when it could not check", async () => {
    renderProjects([makeProject("quiet")], { inbox: null });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not check");
    expect(await rowOf("quiet")).toBeInTheDocument();
  });

  it("shows agent activity only where and when there is some", async () => {
    renderProjects([makeProject("sleep"), makeProject("quiet")], {
      live: {
        in_flight: [
          { project_slug: "sleep", agent_display_name: "Claude Code", action_label: "Reading files" },
        ],
      },
    });
    expect(
      within(await rowOf("sleep")).getByText("Claude Code: Reading files")
    ).toBeInTheDocument();
    expect(within(await rowOf("quiet")).queryByText(/Claude Code/)).not.toBeInTheDocument();
    expect(screen.queryByText("Recent agent activity")).not.toBeInTheDocument();
  });

  it("keeps the folder unless its deletion was asked for", async () => {
    const sent = renderProjects([makeProject("sleep")]);
    const row = await rowOf("sleep");
    choose(row, "Delete…");
    expect(within(row).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(sent).toHaveLength(0);
    fireEvent.click(within(row).getByRole("button", { name: "Remove project" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "DELETE", url: "/projects/sleep?delete_files=false" });
  });

  it("says so on the button when the folder goes too", async () => {
    const sent = renderProjects([makeProject("sleep")]);
    const row = await rowOf("sleep");
    choose(row, "Delete…");
    fireEvent.click(within(row).getByRole("checkbox"));
    fireEvent.click(within(row).getByRole("button", { name: "Delete project and folder" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].url).toBe("/projects/sleep?delete_files=true");
  });

  it("edits and archives from the menu", async () => {
    const sent = renderProjects([makeProject("sleep")]);
    choose(await rowOf("sleep"), "Archive");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ workflow_status: "archived" });

    choose(await rowOf("sleep"), "Edit");
    const form = screen.getByRole("form", { name: "Edit sleep" });
    expect(within(form).getByLabelText("Project Name")).toHaveFocus();
    fireEvent.change(within(form).getByLabelText("Brief"), { target: { value: "New brief" } });
    fireEvent.submit(form);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toEqual({ name: "sleep", description: "New brief" });
  });

  it("gives focus back to the menu button on Escape", async () => {
    renderProjects([makeProject("sleep")]);
    const opener = within(await rowOf("sleep")).getByRole("button", { name: "Actions for sleep" });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole("menuitem", { name: "Edit" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("hides archived projects until asked, and counts only while filtering", async () => {
    renderProjects([
      makeProject("sleep"),
      makeProject("gait"),
      ...["a", "b", "c", "d"].map((slug) => makeProject(slug)),
      makeProject("old", { workflow_status: "archived" }),
    ]);
    await rowOf("sleep");
    expect(screen.queryByRole("link", { name: "old" })).not.toBeInTheDocument();
    expect(screen.queryByText(/ shown$/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search projects"), { target: { value: "gait" } });
    expect(screen.getByText("1 of 6 shown")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search projects"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Show archived (1)" }));
    expect(screen.getByRole("link", { name: "old" })).toBeInTheDocument();
  });

  it("offers no search for a handful of projects", async () => {
    renderProjects([makeProject("sleep"), makeProject("gait")]);
    await rowOf("sleep");
    expect(screen.queryByLabelText("Search projects")).not.toBeInTheDocument();
  });
});

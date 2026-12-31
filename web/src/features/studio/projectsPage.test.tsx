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

function renderProjects(projects: ProjectSummary[]) {
  const sent: Array<{ url: string; method: string; body: unknown }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input).replace("/api/v1/studio", "");
    const method = init?.method ?? "GET";
    let body: unknown = {};
    if (method !== "GET") {
      sent.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
      body = method === "DELETE" ? { deleted: "x", files_deleted: false } : { project: projects[0] };
    } else if (url === "/projects") body = { projects };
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

  it("leads to the overview, and to the gate that waits", async () => {
    renderProjects([
      makeProject("sleep", {
        pending_gate: "gate_3_analysis_lock",
        pending_human_tasks: 1,
        pending_ai_tasks: 2,
      }),
      makeProject("quiet"),
    ]);
    const row = await rowOf("sleep");
    expect(within(row).getByRole("link", { name: "sleep" })).toHaveAttribute(
      "href",
      "/projects/sleep/pipeline"
    );
    expect(within(row).getByRole("link", { name: "Gate 3 needs your review" })).toHaveAttribute(
      "href",
      "/projects/sleep/pipeline?gate=gate_3_analysis_lock"
    );
    expect(within(row).getByText("1 task for you, 2 for agents")).toBeInTheDocument();
    expect(within(await rowOf("quiet")).getByText("Nothing is waiting for you")).toBeInTheDocument();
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
      makeProject("old", { workflow_status: "archived" }),
    ]);
    await rowOf("sleep");
    expect(screen.queryByRole("link", { name: "old" })).not.toBeInTheDocument();
    expect(screen.queryByText(/ shown$/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search projects"), { target: { value: "gait" } });
    expect(screen.getByText("1 of 2 shown")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search projects"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Show archived (1)" }));
    expect(screen.getByRole("link", { name: "old" })).toBeInTheDocument();
  });
});

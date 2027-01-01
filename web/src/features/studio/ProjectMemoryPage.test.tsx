import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProjectMemoryPage from "./ProjectMemoryPage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const PROJ_A = {
  id: "proj-a",
  slug: "alpha-study",
  name: "Alpha Study",
};
const PROJ_B = {
  id: "proj-b",
  slug: "beta-study",
  name: "Beta Study",
};

const ENTRIES = [
  {
    id: "mem-proj-1",
    scope: "project",
    project_id: "proj-a",
    project_slug: "alpha-study",
    project_name: "Alpha Study",
    category: "lessons_learned",
    title: "Alpha Cohort Caveat",
    lesson: "Use subject-grouped CV on Alpha.",
    applies_when: "Training Alpha models",
    tags: ["cv"],
    status: "active",
    created_by: "human",
    created_at: "2027-01-01T00:00:00Z",
    updated_at: "2027-01-01T00:00:00Z",
  },
  {
    id: "mem-lab-1",
    scope: "lab",
    project_id: null,
    project_slug: null,
    project_name: null,
    category: "preferences",
    title: "General Reporting Rule",
    lesson: "State exact N before percentages.",
    applies_when: "Drafting any manuscript",
    tags: ["style"],
    status: "active",
    created_by: "human",
    created_at: "2027-01-01T00:00:00Z",
    updated_at: "2027-01-01T00:00:00Z",
  },
];

describe("ProjectMemoryPage", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("defaults to This Project, toggles General scopes, saves without asking for a project picker, and reassigns in drawer", async () => {
    const requestedUrls: string[] = [];
    let lastPostBody: Record<string, unknown> | null = null;
    let lastPatchBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      requestedUrls.push(`${method} ${url}`);

      if (url === "/api/v1/studio/projects/alpha-study") {
        return jsonResponse({ project: PROJ_A });
      }
      if (url === "/api/v1/studio/projects?status=all") {
        return jsonResponse({ projects: [PROJ_A, PROJ_B] });
      }
      if (url.startsWith("/api/v1/studio/memory?") && method === "GET") {
        const parsed = new URL(url, "http://localhost");
        const scope = parsed.searchParams.get("scope");
        const filtered =
          scope === "project"
            ? ENTRIES.filter((e) => e.scope === "project")
            : scope === "lab"
              ? ENTRIES.filter((e) => e.scope === "lab")
              : ENTRIES;
        return jsonResponse({
          entries: filtered,
          total: filtered.length,
          limit: 8,
          offset: 0,
          counts: {
            total: 2,
            active: 2,
            proposed: 0,
            archived: 0,
            agent_authored: 0,
            human_authored: 2,
            lab_count: 1,
            project_count: 1,
            scoped_total: 2,
            scoped_project_total: 1,
            scoped_project_active: 1,
            scoped_project_proposed: 0,
            scoped_lab_active: 1,
            by_project: [
              {
                project_id: "proj-a",
                project_slug: "alpha-study",
                project_name: "Alpha Study",
                total: 1,
                active: 1,
                proposed: 0,
              },
            ],
          },
        });
      }
      if (url === "/api/v1/studio/memory" && method === "POST") {
        lastPostBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({ entry: { ...ENTRIES[0], id: "mem-new", ...lastPostBody } }, 201);
      }
      if (url === "/api/v1/studio/memory/mem-proj-1" && method === "PATCH") {
        lastPatchBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({
          entry: { ...ENTRIES[0], scope: "project", project_id: "proj-b", project_slug: "beta-study", project_name: "Beta Study" },
          id: "mem-proj-1",
          status: "active",
        });
      }
      return jsonResponse({}, 404);
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    render(
      <MemoryRouter initialEntries={["/projects/alpha-study/memory"]}>
        <QueryClientProvider client={client}>
          <Routes>
            <Route path="/projects/:slug/memory" element={<ProjectMemoryPage />} />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    );

    expect(await screen.findByText("Alpha Cohort Caveat")).toBeTruthy();
    expect(screen.queryByText("General Reporting Rule")).toBeNull();
    expect(requestedUrls.some((u) => u.includes("scope=project") && u.includes("project_id=proj-a"))).toBe(true);

    // Toggle + General shows both
    fireEvent.click(screen.getByTestId("project-memory-scope-all"));
    expect(await screen.findByText("General Reporting Rule")).toBeTruthy();
    expect(screen.getByText("Alpha Cohort Caveat")).toBeTruthy();

    // Add Memory form pre-binds to current project without a project dropdown
    fireEvent.click(screen.getByRole("button", { name: "Add Memory" }));
    expect(screen.queryByLabelText("Target Project *")).toBeNull();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "New Alpha Rule" } });
    fireEvent.change(screen.getByLabelText("Lesson / Guidance"), { target: { value: "Check split integrity." } });
    fireEvent.click(screen.getByRole("button", { name: "Save Memory" }));

    await waitFor(() => expect(lastPostBody).not.toBeNull());
    expect(lastPostBody).toMatchObject({
      scope: "project",
      project_id: "proj-a",
      title: "New Alpha Rule",
    });

    // Open drawer and move memory to Beta Study
    fireEvent.click(screen.getByText("Alpha Cohort Caveat"));
    const drawer = await screen.findByRole("dialog");
    fireEvent.change(within(drawer).getByLabelText("Reassign target project"), {
      target: { value: "proj-b" },
    });
    fireEvent.click(within(drawer).getByRole("button", { name: "Move" }));

    await waitFor(() => expect(lastPatchBody).not.toBeNull());
    expect(lastPatchBody).toEqual({ scope: "project", project_id: "proj-b" });
  });
});

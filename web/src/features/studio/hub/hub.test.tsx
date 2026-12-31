import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskViewport } from "@/components/ui/ask";
import HubPage from "../HubPage";
import type { MemoryRow, SkillRow } from "./types";

const skill = (name: string, overrides: Partial<SkillRow> = {}): SkillRow => ({
  id: `ors:${name}`,
  name,
  description: `About ${name}`,
  domain: "mathematics",
  phase: "any",
  category: "domain",
  rigidity: "flexible",
  origin: "builtin",
  source_repo: "ors",
  license: "MIT",
  audit_status: "verified",
  precedence: 10,
  enabled: true,
  language: "en",
  ...overrides,
});

const memory = (title: string, overrides: Partial<MemoryRow> = {}): MemoryRow => ({
  id: title,
  scope: "lab",
  project_id: null,
  category: "lessons_learned",
  title,
  lesson: "Use UTC.",
  applies_when: "",
  tags: [],
  status: "active",
  created_by: "human",
  created_at: "2026-12-30T07:00:00Z",
  updated_at: "2026-12-30T07:00:00Z",
  ...overrides,
});

function renderHub(
  path: string,
  { skills = [], entries = [] }: { skills?: SkillRow[]; entries?: MemoryRow[] }
) {
  const sent: Array<{ url: string; method: string; body: unknown }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input).replace("/api/v1/studio", "");
    const method = init?.method ?? "GET";
    const count = (status: string) => entries.filter((m) => m.status === status).length;
    let body: unknown = {};
    if (method !== "GET") {
      sent.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
      body = { id: "x", enabled: false, updated_count: 2, counts: { enabled: 1 } };
    } else if (url.startsWith("/skills?")) {
      body = {
        skills,
        total: skills.length,
        counts: { enabled: skills.filter((s) => s.enabled).length },
        facets: { domains: [], categories: [], source_repos: [], languages: [] },
      };
    } else if (url.startsWith("/memory")) {
      body = {
        entries,
        counts: { total: entries.length, proposed: count("proposed"), active: count("active") },
      };
    } else if (url === "/projects") body = { projects: [] };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <HubPage />
        <AskViewport />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return sent;
}

describe("Skills & Memory", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("lists skills with only what sets them apart", async () => {
    renderHub("/hub", {
      skills: [
        skill("proofs"),
        skill("grants", { enabled: false, language: "zh", audit_status: "patched" }),
      ],
    });
    const plain = (await screen.findByText("proofs")).closest("li") as HTMLElement;
    expect(plain).toHaveTextContent(/^proofsAbout proofsMathematics$/);
    const odd = screen.getByText("grants").closest("li") as HTMLElement;
    for (const word of ["Off", "Chinese", "Audit warning"]) {
      expect(within(odd).getByText(word)).toBeInTheDocument();
    }
  });

  it("turns one skill off, and several at once", async () => {
    const sent = renderHub("/hub", { skills: [skill("proofs"), skill("bounds")] });
    fireEvent.click(await screen.findByRole("checkbox", { name: "Use proofs" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "PATCH", body: { enabled: false } });

    fireEvent.click(screen.getByRole("button", { name: "Select several" }));
    expect(screen.getByRole("button", { name: "Turn off" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "All on this page" }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toEqual({ skill_ids: ["ors:proofs", "ors:bounds"], enabled: false });
  });

  it("asks before a setup replaces the person's own choices", async () => {
    const sent = renderHub("/hub", { skills: [skill("proofs")] });
    await screen.findByText("proofs");
    const pick = () => {
      fireEvent.click(screen.getByRole("button", { name: "Quick setup" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Only mathematics" }));
    };
    pick();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Only mathematics?")).not.toBeInTheDocument());
    expect(sent).toHaveLength(0);
    pick();
    fireEvent.click(await screen.findByRole("button", { name: "Change skills" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ preset: "mathematics_core" });
  });

  it("puts memory that needs approval first", async () => {
    const sent = renderHub("/hub?tab=memory", {
      entries: [
        memory("Portal time"),
        memory("Speed", { status: "proposed", created_by: "claude-code" }),
      ],
    });
    await screen.findByText("Portal time");
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([
      "Skills & Memory",
      "Waiting for your approval",
      "Speed",
      "In use",
      "Portal time",
    ]);
    expect(screen.queryByLabelText("Search memory")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: "/memory/Speed", body: { status: "active" } });
  });

  it("deletes memory only after asking", async () => {
    const sent = renderHub("/hub?tab=memory", { entries: [memory("Portal time")] });
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Portal time" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    expect(await screen.findByText('Delete "Portal time"?')).toBeInTheDocument();
    expect(sent).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "DELETE", url: "/memory/Portal%20time" });
  });

  it("lists the lab's own skills apart, with the form on demand", async () => {
    renderHub("/hub?tab=custom", {
      skills: [skill("eeg-protocol", { origin: "lab_overlay", domain: "lab" }), skill("proofs")],
    });
    expect(await screen.findByText("eeg-protocol")).toBeInTheDocument();
    expect(screen.queryByText("proofs")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New skill" }));
    expect(screen.getByLabelText("Name")).toHaveFocus();
  });
});
